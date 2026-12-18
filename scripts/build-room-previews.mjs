// Generate a single encrypted overview for the event board after Vite builds.
// No file uploads or scene writes. Unknown/new IDs use the original file path.
import { writeFile, rename } from "node:fs/promises";
import { inflateSync } from "node:zlib";
import { chromium } from "playwright";
const [room, secret] = process.env.VITE_APP_EVENT_ROOM.split(",");
const root = process.env.VITE_APP_API_URL;
const output = process.argv[2] || "excalidraw-app/build/room-previews.bin";
const key = await crypto.subtle.importKey(
  "raw",
  Buffer.from(secret, "base64url"),
  "AES-GCM",
  false,
  ["encrypt", "decrypt"],
);
const get = async (path) => {
  const r = await fetch(root + path, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw Error("Read failed: " + r.status);
  return r;
};
const decode = async (b) =>
  JSON.parse(
    Buffer.from(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: Buffer.from(b.iv, "base64") },
        key,
        Buffer.from(b.ciphertext, "base64"),
      ),
    ),
  );
const scene = await (await get("/api/rooms/" + room + "/scene?parts=1")).json();
const elements = new Map((await decode(scene)).map((e) => [e.id, e]));
for (const [id, b] of Object.entries(scene.parts || {}))
  elements.set(id, await decode(b));
const images = [...elements.values()].filter(
  (e) => !e.isDeleted && e.type === "image" && e.fileId,
);
const skip = new Set(
  images.filter((e) => e.crop || e.status !== "saved").map((e) => e.fileId),
);
const ids = [...new Set(images.map((e) => e.fileId))].filter(
  (id) => !skip.has(id),
);
const split = (b) => {
  const result = [];
  if (b.readUInt32BE() !== 1) throw Error("Unsupported file format");
  for (let offset = 4; offset < b.length; ) {
    const n = b.readUInt32BE(offset);
    offset += 4;
    if (offset + n > b.length) throw Error("Truncated image");
    result.push(b.subarray(offset, offset + n));
    offset += n;
  }
  return result;
};
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
});
const previews = Object.create(null);
let bytes = 0,
  failed = 0;
try {
  const page = await browser.newPage();
  async function worker() {
    while (ids.length) {
      const id = ids.pop();
      try {
        const b = Buffer.from(
          await (
            await get("/api/files/rooms/" + room + "/" + encodeURIComponent(id))
          ).arrayBuffer(),
        );
        const [info, iv, cipher] = split(b);
        if (JSON.parse(info).compression !== "pako@1") continue;
        const [, url] = split(
          inflateSync(
            await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher),
          ),
        );
        if (
          !/^data:image\/(png|jpeg|webp);base64,/.test(
            url.toString("utf8", 0, 40),
          )
        )
          continue;
        const preview = await page.evaluate(async (src) => {
          const img = new Image();
          img.src = src;
          await img.decode();
          const scale = Math.min(1, 768 / Math.max(img.width, img.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(img.width * scale));
          canvas.height = Math.max(1, Math.round(img.height * scale));
          canvas
            .getContext("2d")
            .drawImage(img, 0, 0, canvas.width, canvas.height);
          return canvas.toDataURL("image/webp", 0.82);
        }, url.toString());
        if (preview.length < b.length * 0.9) {
          previews[id] = preview;
          bytes += b.length;
        }
      } catch {
        failed++;
      }
    }
  }
  await Promise.all(Array.from({ length: 5 }, worker));
} finally {
  await browser.close();
}
if (!Object.keys(previews).length) throw Error("No previews produced");
const iv = crypto.getRandomValues(new Uint8Array(12));
const ciphertext = await crypto.subtle.encrypt(
  { name: "AES-GCM", iv },
  key,
  Buffer.from(JSON.stringify({ room, previews })),
);
await writeFile(output + ".tmp", Buffer.concat([iv, Buffer.from(ciphertext)]));
await rename(output + ".tmp", output);
console.log({
  rev: scene.rev,
  files: Object.keys(previews).length,
  originalBytes: bytes,
  previewBytes: ciphertext.byteLength + 12,
  failed,
});
