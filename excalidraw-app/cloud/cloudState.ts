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

import { LocalData } from "../data/LocalData";

import {
  atLeast,
  createCloudDrawing,
  getCloudDrawing,
  getDrawingCollabRoom,
  listWorkspaces,
  updateCloudDrawing,
} from "./cloudApi";

import { announceDrawingSaved, syncDrawingUrl } from "./drawingUrl";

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

/** the drawing opened last in this browser (reopened on "/") */
export const readLastDrawing = (): CurrentCloudDrawing | null => {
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
/** the drawing open in this tab (its URL is /d/<id>, see drawingUrl.ts) */
export const currentCloudDrawingAtom = atom<CurrentCloudDrawing | null>(null);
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
  if (drawing) {
    try {
      localStorage.setItem(CURRENT_DRAWING_KEY, JSON.stringify(drawing));
    } catch {}
  }
  syncDrawingUrl(drawing?.id ?? null);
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

/** the editor names every scene "<Untitled>-YYYY-MM-DD-HHMM" by default */
const isGeneratedName = (name: string) =>
  /-\d{4}-\d{2}-\d{2}-\d{4}$/.test(name);

export const defaultName = (api: ExcalidrawImperativeAPI) => {
  const name = api.getAppState().name?.trim();
  return name && !isGeneratedName(name) ? name : newDrawingName();
};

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
    announceDrawingSaved(current.id);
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
  const current = appJotaiStore.get(currentCloudDrawingAtom);
  autosaveState.cancel();
  leaveCloudCollab();
  setViewMode(api, false);
  setCurrentDrawing(null);
  if (current) {
    // the canvas still shows the drawing: don't autosave it again as a copy
    setDetached({ id: current.id, key: sceneKey(api) });
    // ...and it becomes the local canvas
    LocalData.save(
      api.getSceneElementsIncludingDeleted(),
      api.getAppState(),
      api.getFiles(),
      () => {},
    );
  }
};

export const forgetLastDrawing = () => {
  try {
    localStorage.removeItem(CURRENT_DRAWING_KEY);
  } catch {}
};

/** Save a drawing you can only view as a new drawing of your own. */
export const copyDrawingAsMine = async (api: ExcalidrawImperativeAPI) => {
  const current = appJotaiStore.get(currentCloudDrawingAtom);
  await saveSceneAsNewCloudDrawing(
    api,
    current ? `${current.name} 副本` : defaultName(api),
  );
  setViewMode(api, false);
};

// -----------------------------------------------------------------------------
// signed-in canvases always live in the cloud: a canvas that isn't a cloud
// drawing yet is saved as a new one, and "New canvas" starts a fresh one
// -----------------------------------------------------------------------------

const DETACHED_KEY = "excalidraw-cloud-detached";

/** a cloud drawing that was closed while its content stayed on the canvas */
export type DetachedScene = { id: string; key: string };

export const getDetached = (): DetachedScene | null => {
  try {
    const value = JSON.parse(localStorage.getItem(DETACHED_KEY) || "");
    return value?.id && value?.key ? value : null;
  } catch {
    return null;
  }
};

const setDetached = (value: DetachedScene | null) => {
  try {
    if (value) {
      localStorage.setItem(DETACHED_KEY, JSON.stringify(value));
    } else {
      localStorage.removeItem(DETACHED_KEY);
    }
  } catch {}
};

export const clearDetached = () => setDetached(null);

const pad = (n: number) => String(n).padStart(2, "0");
export const newDrawingName = (date = new Date()) =>
  `画布 ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate(),
  )} ${pad(date.getHours())}:${pad(date.getMinutes())}`;

let autoCreating: Promise<unknown> | null = null;

/** Save the canvas as a new personal drawing if it isn't a cloud drawing. */
export const autoSaveAsNewDrawing = async (api: ExcalidrawImperativeAPI) => {
  if (autoCreating) {
    return autoCreating;
  }
  if (
    appJotaiStore.get(authStateAtom).status !== "signedIn" ||
    appJotaiStore.get(currentCloudDrawingAtom) ||
    !api.getSceneElements().length
  ) {
    return;
  }
  appJotaiStore.set(cloudSaveStatusAtom, "saving");
  autoCreating = saveSceneAsNewCloudDrawing(api, defaultName(api))
    .then(() => clearDetached())
    .catch((error) => {
      console.error("Saving the canvas to the cloud failed", error);
      appJotaiStore.set(cloudSaveStatusAtom, "error");
    })
    .finally(() => {
      autoCreating = null;
    });
  return autoCreating;
};

/**
 * Start an empty canvas. The open drawing is saved first and stays in
 * "My drawings"; the new canvas becomes a cloud drawing on its first edit.
 */
export const startNewDrawing = async (api: ExcalidrawImperativeAPI) => {
  const current = appJotaiStore.get(currentCloudDrawingAtom);
  if (current) {
    if (
      atLeast(current.role, "editor") &&
      sceneKey(api) !== autosaveState.key
    ) {
      await saveCurrentCloudDrawing(api);
    }
  } else {
    await autoSaveAsNewDrawing(api);
  }
  if (appJotaiStore.get(cloudSaveStatusAtom) === "error") {
    throw new Error("当前画布还没保存成功，请稍后再试");
  }
  autosaveState.cancel();
  autosaveState.suspended = true;
  try {
    await leaveCloudCollab();
    setCurrentDrawing(null);
    clearDetached();
    api.updateScene({
      elements: [],
      appState: {
        name: null,
        scrollX: 0,
        scrollY: 0,
        zoom: { value: 1 as any },
        selectedElementIds: {},
        viewModeEnabled: false,
        openDialog: null,
      },
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    api.history.clear();
  } finally {
    autosaveState.suspended = false;
  }
};

/**
 * Merge other elements into the open drawing, element by element (the newer
 * version of each wins), e.g. the drawing as another tab just saved it.
 * Saves the result when it has changes the server copy lacks.
 */
export const mergeIntoOpenDrawing = async (
  api: ExcalidrawImperativeAPI,
  other: readonly ExcalidrawElement[],
  opts: { otherIsSaved: boolean },
) => {
  const merged = reconcileElements(
    api.getSceneElementsIncludingDeleted() as OrderedExcalidrawElement[],
    other as RemoteExcalidrawElement[],
    api.getAppState(),
  );
  autosaveState.suspended = true;
  try {
    api.updateScene({
      elements: merged,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  } finally {
    autosaveState.suspended = false;
  }
  const otherSet = new Set(other);
  const sameAsOther =
    merged.length === other.length && merged.every((el) => otherSet.has(el));
  if (opts.otherIsSaved && sameAsOther) {
    // nothing newer here: what's on the canvas is what the server has
    autosaveState.key = sceneKey(api);
    autosaveState.pending = false;
  } else {
    await saveCurrentCloudDrawing(api);
  }
};

/** Pull the open drawing from the server and merge it (see above). */
export const refreshOpenDrawing = async (api: ExcalidrawImperativeAPI) => {
  const current = appJotaiStore.get(currentCloudDrawingAtom);
  if (!current) {
    return;
  }
  const drawing = await getCloudDrawing(current.id);
  if (appJotaiStore.get(currentCloudDrawingAtom)?.id !== current.id) {
    return;
  }
  const scene = await loadFromBlob(
    new Blob([drawing.data], { type: MIME_TYPES.excalidraw }),
    null,
    null,
  );
  if (scene.files) {
    api.addFiles(Object.values(scene.files) as BinaryFileData[]);
  }
  await mergeIntoOpenDrawing(api, scene.elements, { otherIsSaved: true });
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
