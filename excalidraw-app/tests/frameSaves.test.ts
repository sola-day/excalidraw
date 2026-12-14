import { vi } from "vitest";

import type { OrderedExcalidrawElement } from "@excalidraw/element/types";

import { appJotaiStore } from "../app-jotai";
import { FrameSaves, frameStatus } from "../collab/frameSaves";
import { apiFetch } from "../data/api";

import type Portal from "../collab/Portal";

vi.mock("idb-keyval", async (original) => ({
  ...(await original<typeof import("idb-keyval")>()),
  createStore: () => ({}),
  entries: async () => [],
  set: async () => {},
  del: async () => {},
}));
vi.mock("../data/api", async (original) => ({
  ...(await original<typeof import("../data/api")>()),
  apiFetch: vi.fn(async () => Response.json({ rev: 2 })),
}));
vi.mock("@excalidraw/excalidraw/data/encryption", async (original) => ({
  ...(await original<
    typeof import("@excalidraw/excalidraw/data/encryption")
  >()),
  encryptData: async () => ({
    iv: new Uint8Array(12),
    encryptedBuffer: new ArrayBuffer(24),
  }),
}));

const text = {
  id: "text",
  frameId: "side",
  type: "text",
  version: 1,
} as OrderedExcalidrawElement;
const image = {
  id: "image",
  frameId: "music",
  type: "image",
  fileId: "file",
  status: "pending",
  version: 1,
} as OrderedExcalidrawElement;
const elements = [
  text,
  image,
  {
    type: "frame",
    id: "music",
    name: "人生歌单",
    version: 1,
  } as OrderedExcalidrawElement,
];

const setup = async () => {
  vi.clearAllMocks();
  const portal = {
    collab: {
      excalidrawAPI: {
        getSceneElementsIncludingDeleted: () => elements,
        getAppState: () => ({ viewModeEnabled: false }),
        getFiles: () => ({}),
      },
    },
    isOpen: () => true,
    uploadFiles: vi.fn(async () => {}),
  } as unknown as Portal;
  const saves = new FrameSaves(portal, "test", "test");
  await saves.restore(elements, 1);
  return { saves, portal };
};

it("does not upload or report a peer's pending image when saving local text", async () => {
  const { saves, portal } = await setup();
  try {
    saves.record([text]);
    expect(await saves.flush()).toBe(true);
    expect(portal.uploadFiles).not.toHaveBeenCalled();
    expect(appJotaiStore.get(frameStatus)).toBe("已保存到云端");
    const body = JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body));
    expect(Object.keys(body.parts)).toEqual(["text"]);
  } finally {
    saves.close();
  }
});

it("keeps only the failing frame queued after two local edits", async () => {
  const { saves, portal } = await setup();
  try {
    saves.record([text, image]);
    expect(await saves.flush()).toBe(false);
    expect(appJotaiStore.get(frameStatus)).toBe("人生歌单 待重试");
    expect(portal.uploadFiles).toHaveBeenCalledWith(new Set(["image"]));
    await saves.flush();
    expect(apiFetch).toHaveBeenCalledTimes(1);
  } finally {
    saves.close();
  }
});

it("migrates newer legacy edits without reviving deletions or rolling back the board", async () => {
  const { legacyChanges } = await import("../collab/legacyRoom");
  const deleted = { ...text, id: "gone", isDeleted: true };
  const current = { ...text, version: 3 };
  const next = { ...text, version: 4 };
  const stale = { ...image, updated: 0 };
  expect(
    legacyChanges(
      [text, next, { ...deleted, version: 4, isDeleted: false }, stale],
      [current, deleted],
    ),
  ).toEqual([next]);
});
