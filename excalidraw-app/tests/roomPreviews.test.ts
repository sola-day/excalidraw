import { expect, it, vi } from "vitest";
import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type { FileManager } from "../data/FileManager";
import { RoomPreviews, needsDetail } from "../collab/roomPreviews";

const id = "photo" as FileId;
const e = {
  type: "image",
  id: "a",
  fileId: id,
  status: "saved",
  width: 300,
  height: 300,
  x: 0,
  y: 0,
} as ExcalidrawElement;
function setup(elements = [e]) {
  const files: Record<string, unknown> = {};
  const addFiles = vi.fn(() => {
    files[id] = { id };
  });
  const getFiles = vi.fn(async () => ({ loadedFiles: [{ id }] }));
  const previews = new RoomPreviews(
    {
      getFiles: () => files,
      addFiles,
      showImagePreviews: async (m: Map<FileId, string>) => [...m.keys()],
      getAppState: () => ({}),
      getSceneElements: () => [],
    } as unknown as ExcalidrawImperativeAPI,
    { isFileTracked: () => false, getFiles } as unknown as FileManager,
    Promise.resolve(new Map([[id, "preview"]])),
    elements,
  );
  return { previews, getFiles, addFiles };
}
it("requires an original for a cropped reuse", async () => {
  const elements = [e, { ...e, crop: {} } as ExcalidrawElement];
  const { previews } = setup(elements);
  expect(await previews.originalsOnly([id, id], elements)).toEqual([id]);
  previews.close();
});
it("coalesces zoom and export and retries missing originals", async () => {
  const { previews, getFiles, addFiles } = setup();
  expect(await previews.originalsOnly([id], [e])).toEqual([]);
  getFiles.mockResolvedValueOnce({ loadedFiles: [] });
  await expect(previews.ensure([e], true)).rejects.toThrow();
  await Promise.all([previews.ensure([e]), previews.ensure([e], true)]);
  expect(getFiles).toHaveBeenCalledTimes(2);
  expect(addFiles).toHaveBeenCalledTimes(1);
  previews.close();
});
it("never installs late originals after leaving", async () => {
  const { previews, getFiles, addFiles } = setup();
  getFiles.mockImplementationOnce(async () => {
    previews.close();
    return { loadedFiles: [{ id }] };
  });
  await expect(previews.ensure([e], true)).rejects.toThrow();
  expect(addFiles).not.toHaveBeenCalled();
});
it("requests visible details on zoom", () => {
  const state = {
    width: 800,
    height: 500,
    zoom: { value: 0.1 },
    scrollX: 0,
    scrollY: 0,
    selectedElementIds: {},
  } as AppState;
  expect(needsDetail(e, state)).toBe(false);
  expect(needsDetail(e, { ...state, zoom: { value: 1 } } as AppState)).toBe(
    true,
  );
  expect(
    needsDetail({ ...e, x: 1000 }, {
      ...state,
      zoom: { value: 1 },
    } as AppState),
  ).toBe(false);
});
