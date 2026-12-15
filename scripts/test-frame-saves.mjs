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
const puts = [];
const open = async () => {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(90000);
  page.on("pageerror", (e) => console.log(e.message.slice(0, 100)));
  page.on("request", (request) => {
    if (request.method() === "PUT") {
      puts.push(request);
    }
  });
  await page.goto(origin, { waitUntil: "domcontentloaded", timeout: 90000 });
  await ready(page);
  return page;
};
const ready = async (page) => {
  await page.waitForFunction(
    () =>
      window.collab?.portal.socketInitialized &&
      window.collab.excalidrawAPI.getSceneElements().length === 2,
  );
  await page.locator(".save-room-button").waitFor();
};
const edit = (page, id, x) =>
  page.evaluate(
    ({ id, x }) => {
      const editor = window.collab.excalidrawAPI;
      editor.updateScene({
        elements: editor.getSceneElementsIncludingDeleted().map((e) =>
          e.id === id
            ? {
                ...e,
                x,
                version: e.version + 1,
                versionNonce: e.versionNonce + 1,
                updated: Date.now(),
              }
            : e,
        ),
        captureUpdate: "IMMEDIATELY",
      });
    },
    { id, x },
  );
const positions = (page) =>
  page.evaluate(() =>
    Object.fromEntries(
      window.collab.excalidrawAPI.getSceneElements().map((e) => [e.id, e.x]),
    ),
  );
try {
  // An unmarked pre-upgrade draft fails on page load. Only that upload
  // is offline. A fresh edit to another element must still be acknowledged.
  const prior = await open();
  await prior.evaluate(async () => {
    const el = window.collab.excalidrawAPI
      .getSceneElements()
      .find((e) => e.id === "B");
    const key = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(16),
      "AES-GCM",
      false,
      ["encrypt"],
    );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encryptedBuffer = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(
        JSON.stringify({
          token: "prior",
          rev: 1,
          element: {
            ...el,
            x: 505,
            version: el.version + 1,
            versionNonce: 501,
          },
        }),
      ),
    );
    await new Promise((resolve, reject) => {
      const open = indexedDB.open("wildmaker-drafts-aaaaaaaaaaaaaaaaaaaa");
      open.onerror = reject;
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction("changes", "readwrite");
        tx.objectStore("changes").put({ iv, encryptedBuffer }, "prior");
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onerror = reject;
      };
    });
  });
  let attempts = 0;
  await prior.route("**/parts", (r) => {
    if (r.request().postDataJSON().parts.B) {
      attempts++;
      return r.fulfill({
        status: 503,
        headers: {
          "access-control-allow-origin": "http://localhost:5179",
          "access-control-allow-credentials": "true",
        },
        json: {},
      });
    }
    return r.continue();
  });
  const failedOld = () =>
    prior.waitForResponse(
      (r) => r.url().endsWith("/parts") && r.status() === 503,
    );
  const firstFailure = failedOld();
  await prior.reload({ waitUntil: "domcontentloaded", timeout: 90000 });
  await ready(prior);
  await firstFailure;
  assert.equal(
    await prior.locator(".save-room-button").innerText(),
    "保存到云端",
  );
  await edit(prior, "A", 64);
  await prior.getByText("已保存到云端", { exact: true }).waitFor();
  await failedOld();
  assert.equal(
    await prior.locator(".save-room-button").innerText(),
    "已保存到云端",
  );
  assert.ok(attempts >= 2);
  assert.deepEqual(await positions(await open()), { A: 64, B: 400 });
  await prior.close();
  const [a, b] = await Promise.all([open(), open()]);
  await a.route("**/parts", (r) => r.abort());
  await edit(a, "A", 98);
  await a.waitForFunction(() => window.collab.frameSaves.hasDraft("A"));
  await Promise.all([edit(a, "A", 142), edit(b, "B", 611)]);
  await Promise.all([
    a.getByText("尚未保存，正在自动重试", { exact: true }).waitFor(),
    b.getByText("已保存到云端", { exact: true }).waitFor(),
  ]);
  const stored = await (await fetch(api + "/scene?parts=1")).json();
  assert.deepEqual(Object.keys(stored.parts).sort(), ["A", "B"]);
  a.on("dialog", (d) => d.accept());
  await a.reload({ timeout: 90000, waitUntil: "domcontentloaded" });
  await ready(a);
  assert.deepEqual(await positions(a), { A: 142, B: 611 });
  await a.unroute("**/parts");
  await a.locator(".save-room-button").click();
  await a.getByText("已保存到云端", { exact: true }).waitFor();
  assert.deepEqual(await positions(await open()), { A: 142, B: 611 });
  // A live edit to the same property wins only after the server accepts it.
  await edit(b, "A", 333);
  await b.getByText("已保存到云端", { exact: true }).waitFor();
  assert.deepEqual(await positions(b), { A: 333, B: 611 });
  assert.deepEqual(await positions(await open()), { A: 333, B: 611 });
  await b.reload({ waitUntil: "domcontentloaded", timeout: 90000 });
  await ready(b);
  assert.equal(await b.locator(".save-room-button").innerText(), "保存到云端");
  await b.getByTestId("main-menu-trigger").click();
  await b.getByText("本机编辑记录", { exact: true }).click();
  await b
    .getByRole("dialog", { name: "本机编辑记录" })
    .getByText(/142/)
    .waitFor();
  await b.getByRole("button", { name: "关闭", exact: true }).last().click();
  await edit(b, "A", 401);
  await b.getByText("已保存到云端", { exact: true }).waitFor();
  assert.deepEqual(await positions(await open()), { A: 401, B: 611 });
  // Another stale tab changes only the name. Preserve the latest position.
  await a.evaluate(() => {
    const api = window.collab.excalidrawAPI;
    api.updateScene({
      elements: api.getSceneElementsIncludingDeleted().map((e) =>
        e.id === "A"
          ? {
              ...e,
              name: "renamed",
              version: e.version + 1,
              versionNonce: 777,
            }
          : e,
      ),
      captureUpdate: "IMMEDIATELY",
    });
  });
  await a.getByText("已保存到云端", { exact: true }).waitFor();
  const fresh = await open();
  assert.deepEqual(await positions(fresh), { A: 401, B: 611 });
  assert.equal(
    await fresh.evaluate(
      () =>
        window.collab.excalidrawAPI.getSceneElements().find((e) => e.id === "A")
          .name,
    ),
    "renamed",
  );
  await edit(b, "B", 650);
  await b.getByText("已保存到云端", { exact: true }).waitFor();
  assert.deepEqual(await positions(await open()), { A: 401, B: 650 });
  for (const req of puts) {
    assert.equal(req.url(), api + "/parts");
    assert.equal(Object.keys(req.postDataJSON().parts).length, 1);
  }
  console.log(
    "Frame saves, isolated failure, recovery and fresh browser passed",
  );
} finally {
  await browser.close();
}
