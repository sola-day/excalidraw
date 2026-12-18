import { isInitializedImageElement } from "@excalidraw/element";
import { decryptData } from "@excalidraw/excalidraw/data/encryption";
import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type { FileManager } from "../data/FileManager";

export async function readPreviews(room: string, key: string) {
  const response = await fetch("/room-previews.bin", {
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw Error("No overview");
  const data = new Uint8Array(await response.arrayBuffer());
  const bytes = await decryptData(data.slice(0, 12), data.slice(12), key);
  const pack = JSON.parse(new TextDecoder().decode(bytes));
  if (pack.room !== room) throw Error("Different room");
  return new Map(
    Object.entries<string>(pack.previews).filter(
      ([, src]) =>
        typeof src === "string" && src.startsWith("data:image/webp;base64,"),
    ),
  );
}

export function needsDetail(e: ExcalidrawElement, state: AppState) {
  const z = state.zoom.value;
  if (state.selectedElementIds[e.id]) return true;
  if (
    z < 0.35 &&
    Math.max(e.width, e.height) * z * window.devicePixelRatio < 700
  )
    return false;
  const x = e.x + state.scrollX,
    y = e.y + state.scrollY;
  return (
    x + e.width >= 0 &&
    y + e.height >= 0 &&
    x * z <= state.width &&
    y * z <= state.height
  );
}

// The file store and FileManager only see originals. In particular, a preview
// cannot satisfy a missing-file check or become an upload on save.
export class RoomPreviews {
  private active = true;
  private previewIds = new Set<FileId>();
  private loading = new Map<FileId, Promise<void>>();
  private timer?: number;
  private readonly ready: Promise<void>;
  constructor(
    private api: ExcalidrawImperativeAPI,
    private manager: FileManager,
    pack: Promise<Map<string, string>>,
    elements: readonly ExcalidrawElement[],
  ) {
    this.ready = this.install(pack, elements).catch(() => {});
  }
  private async install(
    pack: Promise<Map<string, string>>,
    elements: readonly ExcalidrawElement[],
  ) {
    const urls = await pack;
    if (!this.active) return;
    const eligible = new Map<FileId, string>();
    const blocked = new Set<FileId>();
    for (const e of elements) {
      if (e.isDeleted || !isInitializedImageElement(e)) continue;
      const src = urls.get(e.fileId);
      if (e.crop || e.status !== "saved") blocked.add(e.fileId);
      else if (src && !this.api.getFiles()[e.fileId])
        eligible.set(e.fileId, src);
    }
    for (const id of blocked) eligible.delete(id);
    const shown = await this.api.showImagePreviews(eligible, () => this.active);
    if (!this.active) return;
    this.previewIds = new Set(shown);
    this.schedule();
  }
  async originalsOnly(ids: FileId[], elements: readonly ExcalidrawElement[]) {
    await this.ready;
    if (!this.active) return [];
    for (const e of elements)
      if (
        !e.isDeleted &&
        isInitializedImageElement(e) &&
        (e.crop || e.status !== "saved")
      )
        this.previewIds.delete(e.fileId);
    return [...new Set(ids)].filter(
      (id) => !this.previewIds.has(id) && !this.manager.isFileTracked(id),
    );
  }
  schedule = () => {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      if (!this.active) return;
      const state = this.api.getAppState();
      void this.ensure(
        this.api.getSceneElements().filter((e) => needsDetail(e, state)),
      ).catch(() => {
        /* Keep the preview and retry on the next zoom. */
      });
    }, 180);
  };
  ensure = async (
    elements: readonly ExcalidrawElement[],
    exporting = false,
  ) => {
    await this.ready;
    if (!this.active) throw Error("Room closed");
    const ids = new Set<FileId>();
    for (const e of elements)
      if (
        !e.isDeleted &&
        isInitializedImageElement(e) &&
        (this.previewIds.has(e.fileId) ||
          (exporting && e.status === "saved")) &&
        !this.api.getFiles()[e.fileId]
      )
        ids.add(e.fileId);
    const fresh = [...ids].filter((id) => !this.loading.has(id));
    if (fresh.length) {
      const pending = this.manager
        .getFiles(fresh)
        .then(({ loadedFiles }) => {
          if (this.active && loadedFiles.length) this.api.addFiles(loadedFiles);
        })
        .finally(() => fresh.forEach((id) => this.loading.delete(id)));
      fresh.forEach((id) => this.loading.set(id, pending));
    }
    await Promise.all([...ids].map((id) => this.loading.get(id)));
    if (!this.active || [...ids].some((id) => !this.api.getFiles()[id]))
      throw Error("原图加载失败，请重试");
  };
  close() {
    this.active = false;
    window.clearTimeout(this.timer);
  }
}
