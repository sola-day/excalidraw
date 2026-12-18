// Run with an isolated dev API and Vite instance (see FRAME_SAVES.md).
import assert from "node:assert/strict";
import { chromium } from "playwright";

const api = "http://127.0.0.1:39721/api/rooms/aaaaaaaaaaaaaaaaaaaa";
const origin = "http://localhost:5179/";
const key = await crypto.subtle.importKey(
  "raw",
  new Uint8Array(16),
  "AES-GCM",
  false,
  ["encrypt"],
);
const iv = crypto.getRandomValues(new Uint8Array(12));
const scene = ["A", "B"].map((name, i) => ({
  type: "frame",
  name,
  id: name,
  x: 400 * i,
  y: 0,
  width: 360,
  height: 400,
  version: 1,
  versionNonce: 10 + i,
  index: "a" + i,
  updated: Date.now(),
  isDeleted: false,
}));
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const fileId = Buffer.from(
  await crypto.subtle.digest("SHA-1", Buffer.from(png, "base64")),
).toString("hex");
scene.push({
  ...scene[0],
  type: "image",
  id: "oldPicture",
  frameId: "B",
  fileId,
  status: "error",
  index: "a2",
  x: 440,
  width: 40,
  height: 40,
  scale: [1, 1],
});
const ciphertext = Buffer.from(
  await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    Buffer.from(JSON.stringify(scene)),
  ),
).toString("base64");
const seed = await fetch(api + "/scene", {
  method: "PUT",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    sceneVersion: 2,
    iv: Buffer.from(iv).toString("base64"),
    ciphertext,
    rev: 0,
  }),
});
assert.equal(seed.status, 200, "Start with an empty throwaway database");

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  await page.route(origin + "seed", (r) =>
    r.fulfill({ contentType: "text/html", body: "<html></html>" }),
  );
  await page.goto(origin + "seed");
  await page.evaluate(
    ({ png, fileId }) => {
      localStorage.setItem(
        "excalidraw",
        JSON.stringify([
          {
            id: "private",
            type: "rectangle",
            width: 20,
            height: 20,
            version: 50,
          },
        ]),
      );
      return new Promise((resolve, reject) => {
        const req = indexedDB.open("files-db", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("files-store");
        req.onerror = reject;
        req.onsuccess = () => {
          const tx = req.result.transaction("files-store", "readwrite");
          tx.objectStore("files-store").put(
            {
              id: fileId,
              created: Date.now(),
              mimeType: "image/png",
              dataURL: "data:image/png;base64," + png,
            },
            fileId,
          );
          tx.oncomplete = () => {
            req.result.close();
            resolve();
          };
        };
      });
    },
    { png, fileId },
  );
  const open = async (p) => {
    p.on("pageerror", (e) => console.log(e.message.slice(0, 120)));
    p.on("response", (r) => {
      if (r.url().startsWith(api) || r.request().method() === "PUT")
        console.log(
          r.request().method(),
          r.status(),
          r.url().split("/").at(-1),
        );
    });
    await p.goto(origin, { waitUntil: "domcontentloaded", timeout: 90000 });
    await p.waitForFunction(
      () =>
        window.collab?.portal.socketInitialized &&
        window.collab.excalidrawAPI.getSceneElements().length >= 3,
    );
  };
  await open(page);
  await page.waitForFunction(
    () =>
      window.collab.excalidrawAPI
        .getSceneElements()
        .find((e) => e.id === "oldPicture")?.status === "saved",
    null,
    { timeout: 12000 },
  );
  await page.waitForFunction(
    () => !window.collab.frameSaves.hasDraft("oldPicture"),
  );
  assert.equal(
    await page.locator(".save-room-button").first().innerText(),
    "保存到云端",
  );
  assert.equal(
    (
      await fetch(
        "http://127.0.0.1:39721/api/files/rooms/aaaaaaaaaaaaaaaaaaaa/" + fileId,
      )
    ).status,
    200,
  );
  const other = await browser.newPage({ serviceWorkers: "block" });
  await open(other);
  // Simulate an older client broadcasting its still unsaved frame.
  await other.evaluate(async () => {
    const { portal, excalidrawAPI } = window.collab;
    const frame = excalidrawAPI.getSceneElements().find((e) => e.id === "A");
    const payload = {
      type: "SCENE_INIT",
      payload: {
        elements: [
          {
            ...frame,
            x: 77,
            version: frame.version + 1,
            versionNonce: 1122,
            updated: Date.now(),
          },
        ],
      },
    };
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(16),
      "AES-GCM",
      false,
      ["encrypt"],
    );
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(JSON.stringify(payload)),
    );
    portal.socket.emit("server-broadcast", portal.roomId, data, iv);
  });
  await page.waitForFunction(
    () =>
      window.collab.excalidrawAPI.getSceneElements().find((e) => e.id === "A")
        ?.x === 77,
  );
  await page.waitForFunction(() => !window.collab.frameSaves.hasDraft("A"));
  assert.equal(
    await page.locator(".save-room-button").first().innerText(),
    "保存到云端",
  );
  const stored = await (await fetch(api + "/scene?parts=1")).json();
  assert.deepEqual(Object.keys(stored.parts).sort(), ["A", "oldPicture"]);
  await other.close();
  await page.reload({ waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForFunction(
    () =>
      window.collab?.portal.socketInitialized &&
      window.collab.excalidrawAPI
        .getSceneElements()
        .some((e) => e.id === "A" && e.x === 77),
  );
  assert.equal(
    await page.evaluate(() =>
      window.collab.excalidrawAPI
        .getSceneElements()
        .some((e) => e.id === "private"),
    ),
    false,
  );
  console.log(
    "Legacy scene, cached file, peer update and private canvas isolation passed",
  );
} finally {
  await browser.close();
}
