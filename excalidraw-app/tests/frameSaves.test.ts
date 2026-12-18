import { entries } from "idb-keyval";
import { decryptData } from "@excalidraw/excalidraw/data/encryption";
import { vi } from "vitest";

import type { OrderedExcalidrawElement } from "@excalidraw/element/types";

import { appJotaiStore } from "../app-jotai";
import { FrameSaves, frameStatus, localHistory } from "../collab/frameSaves";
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
        updateScene: vi.fn(),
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
    expect(appJotaiStore.get(frameStatus)).toBe("尚未保存，正在自动重试");
    expect(portal.uploadFiles).toHaveBeenCalledWith(new Set(["image"]), false);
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
          JSON.stringify({
            token: "good",
            recovery: false,
            rev: 1,
            element: text,
          }),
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

it("acknowledges my edit even when recovery in the same frame stalls", async () => {
  const { saves, portal } = await setup();
  const local = { ...text, frameId: image.frameId };
  let release!: () => void;
  vi.mocked(portal.uploadFiles).mockReturnValueOnce(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  try {
    saves.recover([image]);
    saves.record([local]);
    expect(await saves.flush()).toBe(true);
    expect(saves.pending).toBe(false);
    expect(saves.hasDraft(image.id)).toBe(true);
    expect(appJotaiStore.get(frameStatus)).toBe("已保存到云端");
    expect(
      Object.keys(
        JSON.parse(String(vi.mocked(apiFetch).mock.calls[0][1]?.body)).parts,
      ),
    ).toEqual(["text"]);
  } finally {
    release?.();
    saves.close();
  }
});

it("restores peer conflicts without presenting a personal conflict", async () => {
  const { saves } = await setup();
  try {
    vi.mocked(entries).mockResolvedValueOnce([["peer", {}]]);
    vi.mocked(decryptData).mockResolvedValueOnce(
      new TextEncoder().encode(
        JSON.stringify({
          token: "peer",
          recovery: true,
          rev: 1,
          element: { ...text, version: 2 },
        }),
      ).buffer,
    );
    await saves.restore([text], 2, { text: { rev: 2 } });
    expect(saves.hasDraft(text.id)).toBe(true);
    expect(saves.pending).toBe(false);
    expect(appJotaiStore.get(frameStatus)).toBe("");
  } finally {
    saves.close();
  }
});

it("merges an offline move with cloud text, but keeps conflicting moves in local history", async () => {
  const { saves } = await setup();
  const before = { ...text, x: 1, y: 1, version: 1 };
  const moved = { ...before, x: 30, version: 2, versionNonce: 888 };
  const draft = { element: moved, token: "a", before, rev: 1, recovery: false };
  const restore = async (remote: OrderedExcalidrawElement) => {
    vi.mocked(entries).mockResolvedValueOnce([["a", {}]]);
    vi.mocked(decryptData).mockResolvedValueOnce(
      new TextEncoder().encode(JSON.stringify(draft)).buffer,
    );
    return saves.restore([remote], 2, { text: { rev: 2 } });
  };
  try {
    const competing = { ...before, x: 50, version: 3 };
    expect(await restore(competing)).toEqual([competing]);
    expect(appJotaiStore.get(localHistory)[0]?.element.x).toBe(30);
    expect(saves.pending).toBe(false);
    expect(appJotaiStore.get(frameStatus)).toBe("");
    const cloud = { ...before, text: "new", version: 3 };
    const [result] = await restore(cloud);
    expect(result).toMatchObject({ text: "new", x: 30, version: 4 });
    expect(saves.pending).toBe(true);
  } finally {
    saves.close();
  }
});

it("does not replay missing files from pre-upgrade drafts as my new edits", async () => {
  const { saves } = await setup();
  try {
    vi.mocked(entries).mockResolvedValueOnce([["old", {}]]);
    vi.mocked(decryptData).mockResolvedValueOnce(
      new TextEncoder().encode(
        JSON.stringify({ token: "old", rev: 1, element: image }),
      ).buffer,
    );
    await saves.restore([], 1);
    expect(appJotaiStore.get(localHistory)).toHaveLength(1);
    saves.record([text]);
    expect(await saves.flush()).toBe(true);
    expect(appJotaiStore.get(frameStatus)).toBe("已保存到云端");
  } finally {
    saves.close();
  }
});

it("saves fresh text after reopening an old conflict without reverting a peer's move", async () => {
  const { saves, portal } = await setup();
  try {
    const base = { ...text, x: 10, text: "base", versionNonce: 1 };
    const stale = { ...base, text: "old", versionNonce: 2 };
    vi.mocked(entries).mockResolvedValueOnce([["old", {}]]);
    vi.mocked(decryptData).mockResolvedValueOnce(
      new TextEncoder().encode(
        JSON.stringify({ token: "old", rev: 1, element: stale }),
      ).buffer,
    );
    await saves.restore([base], 2, { text: { rev: 2 } });
    expect(saves.pending).toBe(false);
    const next = { ...base, text: "mine", version: 2, versionNonce: 3 };
    const remote = {
      ...base,
      x: 88,
      text: "theirs",
      version: 3,
      versionNonce: 4,
    };
    saves.record([next], false, {
      text: { inserted: { text: "mine" }, deleted: { text: "base" } },
    });
    vi.mocked(apiFetch)
      .mockRejectedValueOnce(new ApiError(409, "conflict", "conflict"))
      .mockResolvedValueOnce(
        Response.json({
          iv: "",
          ciphertext: "",
          rev: 3,
          frameBase: 1,
          parts: { text: { iv: "", ciphertext: "", rev: 3 } },
        }),
      )
      .mockResolvedValueOnce(Response.json({ rev: 4 }));
    vi.mocked(decryptData)
      .mockResolvedValueOnce(new TextEncoder().encode("[]").buffer)
      .mockResolvedValueOnce(
        new TextEncoder().encode(JSON.stringify(remote)).buffer,
      );
    expect(await saves.flush()).toBe(true);
    expect(portal.collab.excalidrawAPI.updateScene).toHaveBeenCalledWith(
      expect.objectContaining({
        elements: expect.arrayContaining([
          expect.objectContaining({ id: "text", x: 88, text: "mine" }),
        ]),
      }),
    );
    expect(
      JSON.parse(String(vi.mocked(apiFetch).mock.calls[2][1]?.body)).seen.text,
    ).toBe(3);
    expect(appJotaiStore.get(frameStatus)).toBe("已保存到云端");
    expect(appJotaiStore.get(localHistory)).toHaveLength(2);
  } finally {
    saves.close();
  }
});

it("does not let an unmarked pre-upgrade upload failure mask my new edit in the same frame", async () => {
  const { saves } = await setup();
  try {
    const old = { ...text, id: "prior", version: 2 };
    vi.mocked(entries).mockResolvedValueOnce([["legacy", {}]]);
    vi.mocked(decryptData).mockResolvedValueOnce(
      new TextEncoder().encode(
        JSON.stringify({ token: "legacy", element: old, rev: 1 }),
      ).buffer,
    );
    vi.mocked(apiFetch).mockImplementation(async (_url, opts) => {
      const parts = JSON.parse(String(opts?.body)).parts;
      if (parts.prior) throw new ApiError(503, "offline", "offline");
      return Response.json({ rev: 2 });
    });
    await saves.restore(elements, 1);
    await saves.flush(false);
    expect(appJotaiStore.get(frameStatus)).toBe("");
    expect(saves.hasDraft("prior")).toBe(true);
    saves.record([text]);
    expect(await saves.flush()).toBe(true);
    expect(appJotaiStore.get(frameStatus)).toBe("已保存到云端");
    expect(saves.hasDraft("prior")).toBe(true);
    expect(
      appJotaiStore.get(localHistory).some((d) => d.token === "legacy"),
    ).toBe(true);
    expect(saves.hasDraft("text")).toBe(false);
  } finally {
    vi.mocked(apiFetch).mockReset();
    saves.close();
  }
});

it.each([true, false])(
  "checks failed images before saving (available=%s)",
  async (available) => {
    const { saves, portal } = await setup();
    const broken = { ...image, status: "error" } as OrderedExcalidrawElement;
    let scene = [broken];
    const api = portal.collab.excalidrawAPI;
    Object.assign(api, {
      getSceneElementsIncludingDeleted: () => scene,
      addFiles: vi.fn(),
      updateScene: ({ elements }: { elements: typeof scene }) => {
        scene = elements;
      },
    });
    const getFiles = vi.fn(async () => ({
      loadedFiles: available
        ? [{ id: "file", dataURL: "data:image/png;base64,QQ==" }]
        : [],
    }));
    Object.assign(portal.collab, { fileManager: { getFiles } });
    try {
      saves.record([broken]);
      expect(await saves.flush()).toBe(available);
      expect(getFiles).toHaveBeenCalledWith(["file"]);
      expect((scene[0] as typeof broken & { status: string }).status).toBe(
        available ? "saved" : "error",
      );
      expect(apiFetch).toHaveBeenCalledTimes(available ? 1 : 0);
    } finally {
      saves.close();
    }
  },
);
