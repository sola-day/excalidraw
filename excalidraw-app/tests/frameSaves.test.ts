import { entries } from "idb-keyval";
import { decryptData } from "@excalidraw/excalidraw/data/encryption";
import { vi } from "vitest";

import type { OrderedExcalidrawElement } from "@excalidraw/element/types";

import { appJotaiStore } from "../app-jotai";
import { FrameSaves, frameStatus } from "../collab/frameSaves";
import { ApiError, apiFetch } from "../data/api";

import type Portal from "../collab/Portal";

vi.mock("idb-keyval", async (original) => ({
  ...(await original<typeof import("idb-keyval")>()),
  createStore: () => async () => {},
  entries: vi.fn(async () => []),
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
  decryptData: vi.fn(),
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

it("requires a real revision acknowledgement before dropping the draft", async () => {
  const { saves } = await setup();
  try {
    saves.record([text]);
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({}));
    expect(await saves.flush()).toBe(false);
    expect(saves.pending).toBe(true);
    expect(await saves.flush()).toBe(true);
  } finally {
    saves.close();
  }
});

it("preserves an edit made while its previous revision is in flight", async () => {
  const { saves } = await setup();
  try {
    saves.record([text]);
    let release!: (response: Response) => void;
    vi.mocked(apiFetch).mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const first = saves.flush();
    await vi.waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1));
    saves.record([{ ...text, version: 2 }]);
    release(Response.json({ rev: 2 }));
    expect(await first).toBe(false);
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ rev: 3 }));
    expect(await saves.flush()).toBe(true);
    const body = JSON.parse(String(vi.mocked(apiFetch).mock.calls[1][1]?.body));
    expect(body.seen.text).toBe(2);
  } finally {
    saves.close();
  }
});

it("recovers unaffected drafts after an unreadable IndexedDB record", async () => {
  const { saves } = await setup();
  try {
    vi.mocked(entries).mockResolvedValueOnce([
      ["bad", {}],
      ["good", {}],
    ]);
    vi.mocked(decryptData)
      .mockRejectedValueOnce(new Error("bad block"))
      .mockResolvedValueOnce(
        new TextEncoder().encode(
          JSON.stringify({ token: "good", rev: 1, element: text }),
        ).buffer,
      );
    const loaded = await saves.restore([], 1);
    expect(loaded).toEqual([text]);
    expect(saves.hasDraft(text.id)).toBe(true);
    expect(await saves.flush()).toBe(false);
    expect(saves.hasDraft(text.id)).toBe(false);
    expect(appJotaiStore.get(frameStatus)).toContain("未恢复");
  } finally {
    saves.close();
  }
});

it("keeps an unrelated change in the same frame retryable after a conflict", async () => {
  const { saves } = await setup();
  try {
    const note = { ...text, id: "other", versionNonce: 42 };
    saves.record([text, note]);
    vi.mocked(apiFetch)
      .mockRejectedValueOnce(new ApiError(409, "conflict", "conflict"))
      .mockResolvedValueOnce(
        Response.json({
          iv: "",
          ciphertext: "",
          rev: 2,
          frameBase: 1,
          parts: { text: { iv: "", ciphertext: "", rev: 2 } },
        }),
      )
      .mockResolvedValueOnce(Response.json({ rev: 3 }));
    vi.mocked(decryptData)
      .mockResolvedValueOnce(new TextEncoder().encode("[]").buffer)
      .mockResolvedValueOnce(
        new TextEncoder().encode(
          JSON.stringify({ ...text, version: 2, versionNonce: 45 }),
        ).buffer,
      );
    expect(await saves.flush()).toBe(false);
    await saves.flush();
    const body = JSON.parse(String(vi.mocked(apiFetch).mock.calls[2][1]?.body));
    expect(Object.keys(body.parts)).toEqual(["other"]);
    expect(saves.hasDraft("text")).toBe(true);
    expect(saves.hasDraft("other")).toBe(false);
  } finally {
    saves.close();
  }
});

it("keeps cloud changes made after the offline draft, even if the draft has a higher version", async () => {
  const { saves } = await setup();
  try {
    vi.mocked(entries).mockResolvedValueOnce([["offline", {}]]);
    vi.mocked(decryptData).mockResolvedValueOnce(
      new TextEncoder().encode(
        JSON.stringify({
          token: "offline",
          rev: 1,
          element: { ...text, version: 9 },
        }),
      ).buffer,
    );
    expect(await saves.restore([text], 2, { text: { rev: 2 } })).toEqual([
      text,
    ]);
    expect(saves.hasDraft("text")).toBe(true);
    await saves.flush();
    expect(apiFetch).not.toHaveBeenCalled();
  } finally {
    saves.close();
  }
});
