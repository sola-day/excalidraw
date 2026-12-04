// State and actions for the open cloud drawing: which drawing is open, the
// caller's role on it, autosave bookkeeping, and the persistent collaboration
// room team drawings use.
import {
  CaptureUpdateAction,
  bumpVersion,
  reconcileElements,
} from "@excalidraw/excalidraw";
import { loadFromBlob } from "@excalidraw/excalidraw/data/blob";
import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";
import { MIME_TYPES } from "@excalidraw/common";
import { hashElementsVersion } from "@excalidraw/element";

import type {
  ExcalidrawElement,
  OrderedExcalidrawElement,
} from "@excalidraw/element/types";
import type { RemoteExcalidrawElement } from "@excalidraw/excalidraw/data/reconcile";
import type {
  BinaryFileData,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

import { atom, appJotaiStore } from "../app-jotai";
import { authStateAtom } from "../auth/auth";
import { collabAPIAtom } from "../collab/Collab";
import { ApiError } from "../data/api";

import {
  atLeast,
  createCloudDrawing,
  getCloudDrawing,
  getDrawingCollabRoom,
  listWorkspaces,
  updateCloudDrawing,
} from "./cloudApi";

import type { Role } from "./cloudApi";

export type CurrentCloudDrawing = {
  id: string;
  name: string;
  workspaceId: string;
  role: Role;
  /** team drawing edited live with the team (persistent collab room) */
  collab: boolean;
};

export type CloudSaveStatus = "idle" | "saving" | "saved" | "error";

const CURRENT_DRAWING_KEY = "excalidraw-cloud-drawing";
export const AUTOSAVE_DELAY_MS = 3000;

const readCurrentDrawing = (): CurrentCloudDrawing | null => {
  try {
    const value = JSON.parse(localStorage.getItem(CURRENT_DRAWING_KEY) || "");
    if (!value?.id) {
      return null;
    }
    return {
      id: String(value.id),
      name: String(value.name),
      // drawings remembered by the first version were always personal
      workspaceId: String(value.workspaceId || ""),
      role: (value.role as Role) || "owner",
      collab: !!value.collab,
    };
  } catch {
    return null;
  }
};

export const cloudDialogOpenAtom = atom(false);
export const currentCloudDrawingAtom = atom<CurrentCloudDrawing | null>(
  readCurrentDrawing(),
);
export const cloudSaveStatusAtom = atom<CloudSaveStatus>("idle");
/** the live session running now is the open drawing's persistent room */
export const cloudCollabActiveAtom = atom(false);
/** workspace the "My drawings" dialog shows (null: personal) */
export const selectedWorkspaceIdAtom = atom<string | null>(null);
export const versionHistoryOpenAtom = atom(false);

/** last saved state of the canvas, to autosave only on document changes */
export const autosaveState = {
  key: null as string | null,
  /** the next change sets the baseline instead of saving */
  pending: true,
  /** scene is being replaced by us: ignore changes */
  suspended: false,
  /** cancels a scheduled autosave (set by the autosave effect) */
  cancel: () => {},
};

export const setCurrentDrawing = (drawing: CurrentCloudDrawing | null) => {
  try {
    if (drawing) {
      localStorage.setItem(CURRENT_DRAWING_KEY, JSON.stringify(drawing));
    } else {
      localStorage.removeItem(CURRENT_DRAWING_KEY);
    }
  } catch {}
  appJotaiStore.set(currentCloudDrawingAtom, drawing);
  appJotaiStore.set(cloudSaveStatusAtom, drawing ? "saved" : "idle");
  // the scene now on the canvas is what the new drawing holds
  autosaveState.pending = true;
};

export const sceneKey = (api: ExcalidrawImperativeAPI) => {
  const appState = api.getAppState();
  return [
    hashElementsVersion(api.getSceneElementsIncludingDeleted()),
    Object.keys(api.getFiles()).length,
    appState.viewBackgroundColor,
    appState.name,
  ].join(":");
};

export const serializeScene = (api: ExcalidrawImperativeAPI) =>
  serializeAsJSON(
    api.getSceneElements(),
    api.getAppState(),
    api.getFiles(),
    "local",
  );

export const defaultName = (api: ExcalidrawImperativeAPI) =>
  api.getName() || "Untitled";

export const canEditCurrent = () =>
  atLeast(appJotaiStore.get(currentCloudDrawingAtom)?.role, "editor");

// -----------------------------------------------------------------------------
// saving
// -----------------------------------------------------------------------------

export const saveCurrentCloudDrawing = async (api: ExcalidrawImperativeAPI) => {
  const current = appJotaiStore.get(currentCloudDrawingAtom);
  if (!current || !atLeast(current.role, "editor")) {
    return;
  }
  const key = sceneKey(api);
  appJotaiStore.set(cloudSaveStatusAtom, "saving");
  try {
    await updateCloudDrawing(current.id, { data: serializeScene(api) });
    autosaveState.key = key;
    autosaveState.pending = false;
    if (appJotaiStore.get(currentCloudDrawingAtom)?.id === current.id) {
      appJotaiStore.set(cloudSaveStatusAtom, "saved");
    }
  } catch (error: any) {
    console.error("Saving the cloud drawing failed", error);
    if (
      error instanceof ApiError &&
      (error.status === 404 || error.status === 403)
    ) {
      // deleted elsewhere or access lost: keep working locally
      closeCloudDrawing(api);
      return;
    }
    appJotaiStore.set(cloudSaveStatusAtom, "error");
  }
};

export const saveSceneAsNewCloudDrawing = async (
  api: ExcalidrawImperativeAPI,
  name: string,
  target?: { id: string; kind: "personal" | "team"; role: Role },
  collectionId?: string | null,
) => {
  const key = sceneKey(api);
  const drawing = await createCloudDrawing({
    name: name.trim() || defaultName(api),
    data: serializeScene(api),
    workspaceId: target?.id,
    collectionId: collectionId ?? null,
  });
  await leaveCloudCollab();
  setCurrentDrawing({
    id: drawing.id,
    name: drawing.name,
    workspaceId: drawing.workspaceId,
    role: target?.role ?? "owner",
    collab: false,
  });
  autosaveState.key = key;
  autosaveState.pending = false;
  // a new team drawing goes live with the team right away
  if (target?.kind === "team") {
    await openCloudDrawing(api, drawing.id, { team: true });
  }
  return drawing;
};

// -----------------------------------------------------------------------------
// opening / closing
// -----------------------------------------------------------------------------

/** Leave the drawing's persistent room, if we're in it. */
export const leaveCloudCollab = async () => {
  const collabAPI = appJotaiStore.get(collabAPIAtom);
  if (appJotaiStore.get(cloudCollabActiveAtom) && collabAPI) {
    appJotaiStore.set(cloudCollabActiveAtom, false);
    if (collabAPI.isCollaborating()) {
      collabAPI.stopCollaboration(false);
    }
  }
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
 * Replace the canvas with `elements`, as edits: elements that exist now get
 * a newer version and missing ones are deleted, so the change wins when it
 * is reconciled with collaborators (e.g. restoring an older version).
 */
export const replaceSceneAsEdit = (
  api: ExcalidrawImperativeAPI,
  elements: readonly ExcalidrawElement[],
) => {
  const existing = new Map(
    api.getSceneElementsIncludingDeleted().map((el) => [el.id, el]),
  );
  const next: ExcalidrawElement[] = elements.map((el) => {
    const copy = { ...el } as any;
    bumpVersion(
      copy,
      Math.max(existing.get(el.id)?.version ?? 0, el.version ?? 0),
    );
    existing.delete(el.id);
    return copy;
  });
  for (const el of existing.values()) {
    if (!el.isDeleted) {
      next.push(bumpVersion({ ...el, isDeleted: true } as any));
    }
  }
  api.updateScene({ elements: next, captureUpdate: CaptureUpdateAction.NEVER });
};

const parseScene = async (api: ExcalidrawImperativeAPI, data: string) =>
  loadFromBlob(
    new Blob([data], { type: MIME_TYPES.excalidraw }),
    api.getAppState(),
    api.getSceneElementsIncludingDeleted(),
  );

/**
 * Open a cloud drawing. Editors of team drawings join the drawing's
 * persistent room so everyone who has it open edits together.
 */
export const openCloudDrawing = async (
  api: ExcalidrawImperativeAPI,
  id: string,
  opts?: { team?: boolean },
) => {
  const drawing = await getCloudDrawing(id);
  autosaveState.cancel();
  autosaveState.suspended = true;
  try {
    await leaveCloudCollab();
    const scene = await parseScene(api, drawing.data);
    const canEdit = atLeast(drawing.role, "editor");
    const collabAPI = appJotaiStore.get(collabAPIAtom);
    const team =
      opts?.team ??
      (await isTeamWorkspace(drawing.workspaceId).catch(() => false));
    const live = team && canEdit && !!collabAPI;

    let elements: readonly ExcalidrawElement[] = scene.elements;
    if (live && collabAPI) {
      const authState = appJotaiStore.get(authStateAtom);
      if (!collabAPI.getUsername() && authState.status === "signedIn") {
        collabAPI.setUsername(authState.user.name);
      }
      const room = await getDrawingCollabRoom(drawing.id);
      appJotaiStore.set(cloudCollabActiveAtom, true);
      // resets the canvas; resolves with what the room holds (peers' scene
      // or the room's stored copy), which may be newer than our saved copy
      const roomScene = await collabAPI.startCollaboration(room);
      elements = reconcileElements(
        scene.elements as OrderedExcalidrawElement[],
        (roomScene?.elements || []) as RemoteExcalidrawElement[],
        api.getAppState(),
      );
    }

    api.updateScene({
      elements,
      appState: {
        ...scene.appState,
        name: drawing.name,
        openDialog: null,
        viewModeEnabled: !canEdit,
      },
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    if (scene.files) {
      api.addFiles(Object.values(scene.files) as BinaryFileData[]);
    }
    api.history.clear();
    const visible = api.getSceneElements();
    if (visible.length) {
      api.setViewport({ target: visible, fit: "scale-down" });
    }
    setCurrentDrawing({
      id: drawing.id,
      name: drawing.name,
      workspaceId: drawing.workspaceId,
      role: drawing.role,
      collab: live,
    });
  } finally {
    autosaveState.suspended = false;
  }
  return drawing;
};

export const closeCloudDrawing = (api: ExcalidrawImperativeAPI) => {
  autosaveState.cancel();
  leaveCloudCollab();
  setViewMode(api, false);
  setCurrentDrawing(null);
};

/** Apply restored content to the open drawing (see replaceSceneAsEdit). */
export const applyRestoredData = async (
  api: ExcalidrawImperativeAPI,
  data: string,
) => {
  autosaveState.cancel();
  autosaveState.suspended = true;
  try {
    const scene = await parseScene(api, data);
    replaceSceneAsEdit(api, scene.elements);
    if (scene.files) {
      api.addFiles(Object.values(scene.files) as BinaryFileData[]);
    }
    // the server already holds this content
    autosaveState.key = sceneKey(api);
    autosaveState.pending = false;
  } finally {
    autosaveState.suspended = false;
  }
};

// cache of workspace kinds, filled by the dialog's workspace list
const workspaceKinds = new Map<string, "personal" | "team">();
export const rememberWorkspaceKinds = (
  workspaces: { id: string; kind: "personal" | "team" }[],
) => {
  for (const ws of workspaces) {
    workspaceKinds.set(ws.id, ws.kind);
  }
};
const isTeamWorkspace = async (workspaceId: string) => {
  if (!workspaceKinds.has(workspaceId)) {
    rememberWorkspaceKinds(await listWorkspaces());
  }
  return workspaceKinds.get(workspaceId) === "team";
};
