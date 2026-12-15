import {
  dataURLToFile,
  generateIdFromFile,
} from "@excalidraw/excalidraw/data/blob";
import { isInitializedImageElement, newElementWith } from "@excalidraw/element";
import { createStore, getMany } from "idb-keyval";

import type {
  ExcalidrawElement,
  OrderedExcalidrawElement as Element,
} from "@excalidraw/element/types";
import type { BinaryFileData } from "@excalidraw/excalidraw/types";

import { DELETED_ELEMENT_TIMEOUT } from "../app_constants";

// Only a decrypted packet from the same room proves that these edits belong
// on this board. The generic localStorage canvas can be a private drawing.
export const legacyChanges = (
  incoming: readonly Element[],
  current: readonly Element[],
) => {
  const versions = new Map(current.map((e) => [e.id, e]));
  return incoming.filter((e) => {
    const local = versions.get(e.id);
    if (local) {
      return e.version > local.version && (!local.isDeleted || e.isDeleted);
    }
    return !e.isDeleted && e.updated > Date.now() - DELETED_ELEMENT_TIMEOUT;
  });
};

// Old collaboration sessions stored the scene in the room and may still
// have a copy of a referenced image in the browser's file cache.
export const legacyImages = async (scene: readonly ExcalidrawElement[]) => {
  const images = scene
    .filter(isInitializedImageElement)
    .filter((e) => !e.isDeleted && e.status !== "saved");
  if (!images.length) {
    return [];
  }
  const ids = [...new Set(images.map((e) => e.fileId))];
  const candidates = await getMany<BinaryFileData>(
    ids,
    createStore("files-db", "files-store"),
  );
  const restored: BinaryFileData[] = [];
  for (const [i, file] of candidates.entries()) {
    if (
      !file ||
      file.id !== ids[i] ||
      !file.dataURL?.startsWith("data:image/")
    ) {
      continue;
    }
    try {
      if ((await generateIdFromFile(dataURLToFile(file.dataURL))) === ids[i]) {
        restored.push(file);
      }
    } catch {
      // A corrupt cache entry must not prevent the rest of the board loading.
    }
  }
  return restored;
};

export const markRecoveredImages = (
  scene: readonly Element[],
  files: BinaryFileData[],
) => {
  const ids = new Set(files.map((f) => f.id));
  return scene
    .filter(isInitializedImageElement)
    .filter((e) => !e.isDeleted && ids.has(e.fileId) && e.status !== "saved")
    .map((e) => newElementWith(e, { status: "pending" }));
};
