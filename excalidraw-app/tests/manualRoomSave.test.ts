import { vi } from "vitest";

import type { AppState } from "@excalidraw/excalidraw/types";

import { saveToStorage } from "../data/storage";

import type Portal from "../collab/Portal";

vi.mock("@excalidraw/excalidraw/data/encryption", async (original) => ({
  ...(await original<
    typeof import("@excalidraw/excalidraw/data/encryption")
  >()),
  encryptData: async (_key: string, bytes: Uint8Array) => ({
    encryptedBuffer: bytes.buffer,
    iv: new Uint8Array(12),
  }),
  decryptData: async (_iv: Uint8Array, bytes: Uint8Array) => bytes.buffer,
}));

it("manual save bypasses the scene cache but respects a locked board", async () => {
  const portal = { roomId: "test", roomKey: "test", socket: {} } as Portal;
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response())
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 423 }));
  vi.stubGlobal("fetch", request);
  try {
    const state = {} as AppState;
    expect(await saveToStorage(portal, [], state)).toEqual([]);
    expect(await saveToStorage(portal, [], state)).toBeNull();
    expect(request).toHaveBeenCalledTimes(2);
    expect(await saveToStorage(portal, [], state, { force: true })).toBeNull();
    expect(request).toHaveBeenCalledTimes(4);
    expect(request.mock.calls[3][1].method).toBe("PUT");
  } finally {
    vi.unstubAllGlobals();
  }
});
