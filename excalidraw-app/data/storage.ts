import { reconcileElements } from "@excalidraw/excalidraw";
import { MIME_TYPES, toBrandedType } from "@excalidraw/common";
import { decompressData } from "@excalidraw/excalidraw/data/encode";
import {
  encryptData,
  decryptData,
} from "@excalidraw/excalidraw/data/encryption";
import { restoreElements } from "@excalidraw/excalidraw/data/restore";
import { getSceneVersion } from "@excalidraw/element";

import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type {
  ExcalidrawElement,
  FileId,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";
import type {
  AppState,
  BinaryFileData,
  BinaryFileMetadata,
  DataURL,
} from "@excalidraw/excalidraw/types";

import { roomKeyHeaders } from "../collab/roomAccess";

import { decodeScene } from "./sceneParts";
import { ApiError, apiFetch } from "./api";
import { getSyncableElements } from "./syncable";

import type { FrameSaves } from "../collab/frameSaves";
import type Portal from "../collab/Portal";
import type { Socket } from "socket.io-client";
import type { SyncableExcalidrawElement } from "./syncable";

// Collab room scenes and image files are stored on the self-hosted
// excalidraw-server (see excalidraw-server/API.md). Everything is encrypted
// client-side before it is uploaded.
// -----------------------------------------------------------------------------

/** `/files/shareLinks/<id>` | `files/rooms/<roomId>` -> `shareLinks/<id>` | `rooms/<roomId>` */
const toFilesPrefix = (prefix: string) =>
  prefix
    .replace(/^\/+/, "")
    .replace(/^files\//, "")
    .replace(/\/+$/, "");

const filesPath = (prefix: string, id: string) =>
  `/api/files/${toFilesPrefix(prefix)
    .split("/")
    .map(encodeURIComponent)
    .join("/")}/${encodeURIComponent(id)}`;

const roomScenePath = (roomId: string) =>
  `/api/rooms/${encodeURIComponent(roomId)}/scene`;

const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
};

const base64ToBytes = (base64: string) => {
  const binary = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
};

// -----------------------------------------------------------------------------

/** a room scene as stored on the server (`iv` and `ciphertext` in base64) */
type StoredScene = {
  frameBase?: number;
  parts?: Record<string, { iv: string; ciphertext: string; rev: number }>;
  sceneVersion: number;
  iv: string;
  ciphertext: string;
  rev: number;
};

const SAVE_SCENE_MAX_ATTEMPTS = 5;

const encryptElements = async (
  key: string,
  elements: readonly ExcalidrawElement[],
): Promise<{ ciphertext: ArrayBuffer; iv: Uint8Array }> => {
  const json = JSON.stringify(elements);
  const encoded = new TextEncoder().encode(json);
  const { encryptedBuffer, iv } = await encryptData(key, encoded);

  return { ciphertext: encryptedBuffer, iv };
};

const decryptElements = async (
  data: Pick<StoredScene, "iv" | "ciphertext">,
  roomKey: string,
): Promise<readonly ExcalidrawElement[]> => {
  const ciphertext = base64ToBytes(data.ciphertext);
  const iv = base64ToBytes(data.iv);

  const decrypted = await decryptData(iv, ciphertext, roomKey);
  const decodedData = new TextDecoder("utf-8").decode(
    new Uint8Array(decrypted),
  );
  return JSON.parse(decodedData);
};

class SceneVersionCache {
  private static cache = new WeakMap<Socket, number>();
  static get = (socket: Socket) => {
    return SceneVersionCache.cache.get(socket);
  };
  static set = (
    socket: Socket,
    elements: readonly SyncableExcalidrawElement[],
  ) => {
    SceneVersionCache.cache.set(socket, getSceneVersion(elements));
  };
}

export const isSavedToStorage = (
  portal: Portal,
  elements: readonly ExcalidrawElement[],
): boolean => {
  if (portal.socket && portal.roomId && portal.roomKey) {
    const sceneVersion = getSceneVersion(elements);

    return SceneVersionCache.get(portal.socket) === sceneVersion;
  }
  // if no room exists, consider the room saved so that we don't unnecessarily
  // prevent unload (there's nothing we could do at that point anyway)
  return true;
};

export const saveFilesToStorage = async ({
  prefix,
  files,
}: {
  prefix: string;
  files: { id: FileId; buffer: Uint8Array }[];
}) => {
  const erroredFiles: FileId[] = [];
  const savedFiles: FileId[] = [];

  await Promise.all(
    files.map(async ({ id, buffer }) => {
      try {
        await apiFetch(filesPath(prefix, id), {
          method: "PUT",
          headers: { "Content-Type": "application/octet-stream" },
          body: new Blob([buffer as Uint8Array<ArrayBuffer>]),
        });
        savedFiles.push(id);
      } catch (error: any) {
        erroredFiles.push(id);
      }
    }),
  );

  return { savedFiles, erroredFiles };
};

export const fetchStoredScene = async (
  roomId: string,
): Promise<StoredScene | null> => {
  try {
    const response = await apiFetch(`${roomScenePath(roomId)}?parts=1`);
    return (await response.json()) as StoredScene;
  } catch (error: any) {
    if (error instanceof ApiError && error.status === 404) {
      return null;
    }
    throw error;
  }
};

const encodeScene = async (
  elements: readonly SyncableExcalidrawElement[],
  roomKey: string,
) => {
  const sceneVersion = getSceneVersion(elements);
  const { ciphertext, iv } = await encryptElements(roomKey, elements);
  return {
    sceneVersion,
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    iv: bytesToBase64(iv),
  };
};

export const saveToStorage = async (
  portal: Portal,
  elements: readonly SyncableExcalidrawElement[],
  appState: AppState,
  { force = false } = {},
) => {
  const { roomId, roomKey, socket } = portal;
  if (
    // bail if no room exists as there's nothing we can do at this point
    !roomId ||
    !roomKey ||
    !socket ||
    (!force && isSavedToStorage(portal, elements))
  ) {
    return null;
  }

  // optimistic concurrency: read the stored scene and its `rev`, reconcile,
  // write back conditioned on that `rev`; on conflict re-read and retry
  for (let attempt = 1; ; attempt++) {
    const prevStoredScene = await fetchStoredScene(roomId);

    let elementsToStore: readonly SyncableExcalidrawElement[] = elements;
    if (prevStoredScene) {
      const prevStoredElements = getSyncableElements(
        restoreElements(await decodeScene(prevStoredScene, roomKey), null),
      );
      elementsToStore = getSyncableElements(
        reconcileElements(
          elements,
          prevStoredElements as OrderedExcalidrawElement[] as RemoteExcalidrawElement[],
          appState,
        ),
      );
    }

    const encoded = await encodeScene(elementsToStore, roomKey);

    try {
      await apiFetch(roomScenePath(roomId), {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...roomKeyHeaders() },
        body: JSON.stringify({ ...encoded, rev: prevStoredScene?.rev ?? 0 }),
      });
    } catch (error: any) {
      // read-only for us (guest on an event board, or editing paused): the
      // UI is in view mode, nothing of ours to keep
      if (error instanceof ApiError && error.status === 423) {
        return null;
      }
      if (
        error instanceof ApiError &&
        error.status === 409 &&
        attempt < SAVE_SCENE_MAX_ATTEMPTS
      ) {
        continue;
      }
      // dropped connection (big scene, busy server) or a transient server
      // error: back off and retry before reporting a failed save
      const transient =
        !(error instanceof ApiError) ||
        error.status === 429 ||
        error.status >= 500;
      if (transient && attempt < SAVE_SCENE_MAX_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
        continue;
      }
      throw error;
    }

    // Return the stored elements as the in memory `elementsToStore` could
    // have mutated in the meantime
    const storedElements = getSyncableElements(
      restoreElements(await decryptElements(encoded, roomKey), null),
    );

    SceneVersionCache.set(socket, storedElements);

    return toBrandedType<RemoteExcalidrawElement[]>(storedElements);
  }
};

export const loadFromStorage = async (
  roomId: string,
  roomKey: string,
  socket: Socket | null,
  frames?: FrameSaves,
): Promise<readonly SyncableExcalidrawElement[] | null> => {
  const storedScene = await fetchStoredScene(roomId);
  if (!storedScene) {
    if (frames) {
      throw new Error("Missing frame snapshot");
    }
    return null;
  }
  const decoded = await decodeScene(storedScene, roomKey);
  const elements = getSyncableElements(
    restoreElements(
      frames
        ? await frames.restore(decoded, storedScene.rev, storedScene.parts)
        : decoded,
      null,
      {
        deleteInvisibleElements: true,
      },
    ),
  );

  if (socket) {
    SceneVersionCache.set(socket, elements);
  }

  return elements;
};

export const loadFilesFromStorage = async (
  prefix: string,
  decryptionKey: string,
  filesIds: readonly FileId[],
) => {
  const loadedFiles: BinaryFileData[] = [];
  const erroredFiles = new Map<FileId, true>();

  await Promise.all(
    [...new Set(filesIds)].map(async (id) => {
      try {
        const response = await apiFetch(filesPath(prefix, id), {
          credentials: "omit",
        });
        const arrayBuffer = await response.arrayBuffer();

        const { data, metadata } = await decompressData<BinaryFileMetadata>(
          new Uint8Array(arrayBuffer),
          {
            decryptionKey,
          },
        );

        const dataURL = new TextDecoder().decode(data) as DataURL;

        loadedFiles.push({
          mimeType: metadata.mimeType || MIME_TYPES.binary,
          id,
          dataURL,
          created: metadata?.created || Date.now(),
          lastRetrieved: metadata?.created || Date.now(),
        });
      } catch (error: any) {
        erroredFiles.set(id, true);
        console.error(error);
      }
    }),
  );

  return { loadedFiles, erroredFiles };
};
