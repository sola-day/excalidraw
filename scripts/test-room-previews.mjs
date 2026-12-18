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
const scene = ["A", "B"].map((name, i) => ({
  type: "frame",
  name,
  id: name,
  x: 8000 * i,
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
  frameId: "A",
  fileId,
  status: "saved",
  index: "a2",
  x: 0,
  width: 300,
  height: 300,
  scale: [1, 1],
});
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
try {
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(90000);
  await page.addInitScript(() => {
    delete window.showSaveFilePicker;
    delete window.showOpenFilePicker;
    delete window.showDirectoryPicker;
  });
  const src = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const c = canvas.getContext("2d");
    c.fillStyle = "#ff0000";
    c.fillRect(0, 0, 64, 64);
    return canvas.toDataURL("image/webp");
  });
  const seal = async (bytes) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    return [
      Buffer.from(iv),
      Buffer.from(
        await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes),
      ),
    ];
  };
  const [nonce, encrypted] = await seal(Buffer.from(JSON.stringify(scene)));
  assert.equal(
    (
      await fetch(api + "/scene", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rev: 0,
          sceneVersion: 3,
          iv: nonce.toString("base64"),
          ciphertext: encrypted.toString("base64"),
        }),
      })
    ).status,
    200,
  );
  const uint = (n) => {
      const b = Buffer.alloc(4);
      b.writeUInt32BE(n);
      return b;
    },
    pack = (...args) =>
      Buffer.concat([uint(1), ...args.flatMap((a) => [uint(a.length), a])]);
  const dataURL = "data:image/png;base64," + png;
  const original = pack(
    Buffer.from(
      JSON.stringify({
        version: 2,
        compression: "pako@1",
        encryption: "AES-GCM",
      }),
    ),
    ...(await seal(
      (
        await import("node:zlib")
      ).deflateSync(
        pack(
          Buffer.from(JSON.stringify({ mimeType: "image/png" })),
          Buffer.from(dataURL),
        ),
      ),
    )),
  );
  const url = api.replace("/rooms/", "/files/rooms/") + "/" + fileId;
  assert.equal(
    (
      await fetch(url, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: original,
      })
    ).status,
    200,
  );
  const previews = Buffer.concat(
    await seal(
      Buffer.from(
        JSON.stringify({
          room: api.split("/").pop(),
          previews: { [fileId]: src },
        }),
      ),
    ),
  );
  let count = 0,
    puts = 0;
  page.on("request", (r) => {
    if (r.url() === url) count++;
    if (r.method() === "PUT") puts++;
  });
  await page.route("**/room-previews.bin", async (r) => {
    await page.waitForFunction(
      () => window.collab?.excalidrawAPI.getSceneElements().length === 3,
    );
    await page.evaluate(() =>
      window.collab.excalidrawAPI.updateScene({
        appState: { zoom: { value: 0.1 }, scrollX: 0, scrollY: 0 },
      }),
    );
    await r.fulfill({ body: previews });
  });
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => window.collab?.previews?.previewIds.size === 1,
  );
  // Verify that the renderer actually painted the preview, not a placeholder.
  await page.waitForFunction(
    () =>
      Array.from(document.querySelectorAll("canvas")).some((canvas) => {
        if (canvas.width < 30 || canvas.height < 30) return false;
        const ctx = canvas.getContext("2d");
        if (!ctx) return false;
        const [r, g, b] = ctx.getImageData(15, 15, 1, 1).data;
        return r > 200 && g < 60 && b < 60;
      }),
    null,
    { timeout: 10000 },
  );
  await page.waitForTimeout(500);
  assert.equal(count, 0);
  assert.equal(
    await page.evaluate(
      () => Object.keys(window.collab.excalidrawAPI.getFiles()).length,
    ),
    0,
  );
  await page.evaluate(() =>
    window.collab.excalidrawAPI.updateScene({
      appState: { zoom: { value: 1 }, scrollX: 0, scrollY: 0 },
    }),
  );
  await page.waitForFunction(
    (id) => !!window.collab.excalidrawAPI.getFiles()[id],
    fileId,
  );
  assert.equal(
    await page.evaluate(
      (id) => window.collab.excalidrawAPI.getFiles()[id].dataURL,
      fileId,
    ),
    dataURL,
  );
  assert.equal(count, 1);
  assert.equal(puts, 0);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => window.collab?.previews?.previewIds.size === 1,
  );
  const download = page.waitForEvent("download", { timeout: 15000 });
  await page.keyboard.press("Control+Shift+s");
  const file = await download;
  const exported = JSON.parse(
    await (
      await import("node:fs/promises")
    ).readFile(await file.path(), "utf8"),
  );
  assert.equal(exported.files[fileId].dataURL, dataURL);
  await page.route("**/room-previews.bin", (r) =>
    r.fulfill({ body: "broken" }),
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    (id) =>
      window.collab?.excalidrawAPI.getFiles()[id]?.mimeType === "image/png",
    fileId,
  );
  assert.equal(puts, 0);
  console.log(
    "preview, zoom, original export and corrupted overview fallback passed",
  );
} finally {
  await browser.close();
}
