// Event boards (see excalidraw-server rooms.js): who may change a collab room.
//   host   — always; pauses/resumes editing, restores backups
//   editor — unless the host paused editing
//   guest  — view only in protected rooms (the event board)
// The key comes from a `?key=` link once and is remembered in this browser.
import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import { decryptData } from "@excalidraw/excalidraw/data/encryption";
import { randomInteger } from "@excalidraw/common";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { appJotaiStore, atom } from "../app-jotai";
import { apiFetch } from "../data/api";

const ROOM_KEY_STORAGE = "excalidraw-room-key";

export type RoomRole = "host" | "editor" | "guest";

export type RoomAccess = {
  role: RoomRole;
  locked: boolean;
  canEdit: boolean;
};

export type RoomBackup = {
  id: number;
  takenAt: string;
  sceneVersion: number;
  size: number;
};

/** access in the current collab room, with the room to act on (host tools) */
export const roomAccessAtom = atom<
  (RoomAccess & { roomId: string; roomKey: string }) | null
>(null);

export const getRoomKey = () => {
  try {
    return localStorage.getItem(ROOM_KEY_STORAGE);
  } catch {
    return null;
  }
};

/** `?key=…` in the url: remember it and drop it from the url */
export const importRoomKeyFromUrl = () => {
  const url = new URL(window.location.href);
  const key = url.searchParams.get("key");
  if (!key) {
    return;
  }
  try {
    localStorage.setItem(ROOM_KEY_STORAGE, key);
  } catch {
    // private mode: the key just isn't remembered
  }
  url.searchParams.delete("key");
  window.history.replaceState(null, "", url.toString());
};

const keyHeaders = (): Record<string, string> => {
  const key = getRoomKey();
  return key ? { "X-Room-Key": key } : {};
};

/** headers for room scene writes */
export const roomKeyHeaders = keyHeaders;

const ACCESS_MESSAGES: Record<string, string> = {
  guest: "访客模式：只能查看。编辑需要编辑者链接。",
  locked: "主持人已暂停编辑，现在只能查看。",
  resumed: "主持人已恢复编辑，可以继续画了。",
};

const setViewMode = (api: ExcalidrawImperativeAPI, enabled: boolean) => {
  if (api.getAppState().viewModeEnabled !== enabled) {
    api.updateScene({
      appState: { viewModeEnabled: enabled },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }
};

/**
 * Keep read-only clients in view mode: scene loading on join (and the view
 * mode shortcut) can switch it off after the access arrived.
 */
let lastNoticeAt = 0;
const showNotice = (api: ExcalidrawImperativeAPI, access: RoomAccess) => {
  lastNoticeAt = Date.now();
  api.setToast({
    message: access.locked ? ACCESS_MESSAGES.locked : ACCESS_MESSAGES.guest,
    closable: true,
    duration: 6000,
  });
};

const enforcedApis = new WeakSet<ExcalidrawImperativeAPI>();
const enforceViewMode = (api: ExcalidrawImperativeAPI) => {
  if (enforcedApis.has(api)) {
    return;
  }
  enforcedApis.add(api);
  api.onChange((_elements, appState) => {
    const access = appJotaiStore.get(roomAccessAtom);
    if (access && !access.canEdit && !appState.viewModeEnabled) {
      // not inside onChange's own update
      setTimeout(() => {
        setViewMode(api, true);
        if (Date.now() - lastNoticeAt > 10_000) {
          showNotice(api, access);
        }
      });
    }
  });
};

/** apply the server's answer about what this client may do in the room */
export const applyRoomAccess = (
  api: ExcalidrawImperativeAPI | null,
  room: { roomId: string; roomKey: string },
  access: RoomAccess,
) => {
  const prev = appJotaiStore.get(roomAccessAtom);
  appJotaiStore.set(roomAccessAtom, { ...access, ...room });
  if (!api) {
    return;
  }
  enforceViewMode(api);
  setViewMode(api, !access.canEdit);
  const message = !access.canEdit
    ? access.locked
      ? ACCESS_MESSAGES.locked
      : ACCESS_MESSAGES.guest
    : prev && !prev.canEdit
    ? ACCESS_MESSAGES.resumed
    : null;
  const changed =
    !prev || prev.canEdit !== access.canEdit || prev.locked !== access.locked;
  if (message && changed && access.role !== "host") {
    lastNoticeAt = Date.now();
    api.setToast({ message, closable: true, duration: 6000 });
  }
};

/** leaving the room: back to normal editing */
export const clearRoomAccess = (api: ExcalidrawImperativeAPI | null) => {
  const prev = appJotaiStore.get(roomAccessAtom);
  appJotaiStore.set(roomAccessAtom, null);
  if (prev && !prev.canEdit && api) {
    setViewMode(api, false);
  }
};

const roomPath = (roomId: string, rest: string) =>
  `/api/rooms/${encodeURIComponent(roomId)}/${rest}`;

/** host: pause (true) or resume (false) editing for everyone else */
export const setRoomLocked = async (roomId: string, locked: boolean) => {
  await apiFetch(roomPath(roomId, "lock"), {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...keyHeaders() },
    body: JSON.stringify({ locked }),
  });
};

/** host: snapshot the room now (skipped if unchanged since the last one) */
export const backupRoomNow = async (roomId: string) => {
  await apiFetch(roomPath(roomId, "backups"), {
    method: "POST",
    headers: keyHeaders(),
  });
};

export const listRoomBackups = async (
  roomId: string,
): Promise<RoomBackup[]> => {
  const res = await apiFetch(roomPath(roomId, "backups"), {
    headers: keyHeaders(),
  });
  return res.json();
};

const base64ToBytes = (base64: string) =>
  Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/**
 * host: put the board back to a backup. Every element gets a version above
 * what anyone has, so the restore wins when collaborators' scenes reconcile
 * (elements added since the backup are deleted the same way).
 */
export const restoreRoomBackup = async (
  api: ExcalidrawImperativeAPI,
  room: { roomId: string; roomKey: string },
  backupId: number,
) => {
  const res = await apiFetch(roomPath(room.roomId, `backups/${backupId}`), {
    headers: keyHeaders(),
  });
  const { iv, ciphertext } = await res.json();
  const decrypted = await decryptData(
    base64ToBytes(iv),
    base64ToBytes(ciphertext),
    room.roomKey,
  );
  const backup: ExcalidrawElement[] = JSON.parse(
    new TextDecoder().decode(new Uint8Array(decrypted)),
  );

  const current = new Map(
    api.getSceneElementsIncludingDeleted().map((el) => [el.id, el]),
  );
  const bump = <T extends ExcalidrawElement>(el: T, version: number): T => ({
    ...el,
    version: version + 1,
    versionNonce: randomInteger(),
    updated: Date.now(),
  });

  const restored = backup.map((el) =>
    bump(el, Math.max(el.version, current.get(el.id)?.version ?? 0)),
  );
  const backupIds = new Set(backup.map((el) => el.id));
  const removed = [...current.values()]
    .filter((el) => !backupIds.has(el.id) && !el.isDeleted)
    .map((el) => ({ ...bump(el, el.version), isDeleted: true }));

  api.updateScene({
    elements: [...restored, ...removed],
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
};
