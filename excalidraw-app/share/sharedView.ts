// A read-only share link (#json=<id>,<key>) opens the snapshot in view mode:
// the visitor can pan and zoom but not edit, and their own canvas (local copy
// and open cloud drawing) is left alone. "Copy to my canvas" turns the
// snapshot into their editable canvas; "Back to my canvas" reloads theirs.
import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import { bumpElementVersions } from "@excalidraw/excalidraw/data/restore";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { atom, appJotaiStore } from "../app-jotai";
import { authStateAtom } from "../auth/auth";
import { drawingIdFromPath } from "../cloud/drawingUrl";
import {
  autoSaveAsNewDrawing,
  autosaveState,
  clearDetached,
  currentCloudDrawingAtom,
  leaveCloudCollab,
  setCurrentDrawing,
} from "../cloud/cloudState";
import { LocalData } from "../data/LocalData";
import { importFromLocalStorage } from "../data/localStorage";

export type SharedLink = { id: string; key: string };

export const parseSharedLink = (hash: string): SharedLink | null => {
  const match = hash.match(/^#json=([a-zA-Z0-9_-]+),([a-zA-Z0-9_-]+)$/);
  return match ? { id: match[1], key: match[2] } : null;
};

const initial = drawingIdFromPath()
  ? null
  : parseSharedLink(window.location.hash);
if (initial) {
  // nothing from the shared view may overwrite the visitor's local canvas
  LocalData.pauseSave("sharedView");
}

/** the share link being viewed, or null when editing your own canvas */
export const sharedViewAtom = atom<SharedLink | null>(initial);

export const isSharedView = () => !!appJotaiStore.get(sharedViewAtom);

const leaveSharedView = () => {
  appJotaiStore.set(sharedViewAtom, null);
  LocalData.resumeSave("sharedView");
  window.history.replaceState({}, "", window.location.origin);
};

/**
 * Whether copying would replace canvas content that exists nowhere else:
 * a local canvas that isn't an open cloud drawing (signed-in canvases are
 * kept in "My drawings" and only need the open drawing closed).
 */
export const copyWouldDiscardLocal = () => {
  const signedIn = appJotaiStore.get(authStateAtom).status === "signedIn";
  if (signedIn && appJotaiStore.get(currentCloudDrawingAtom)) {
    return false;
  }
  return !!importFromLocalStorage().elements?.some((el) => !el.isDeleted);
};

/** Make the viewed snapshot the visitor's own editable canvas. */
export const copySharedToMyCanvas = async (api: ExcalidrawImperativeAPI) => {
  if (appJotaiStore.get(currentCloudDrawingAtom)) {
    autosaveState.cancel();
    await leaveCloudCollab();
    setCurrentDrawing(null);
  }
  clearDetached();
  const elements = bumpElementVersions(
    api.getSceneElementsIncludingDeleted(),
    importFromLocalStorage().elements,
  );
  leaveSharedView();
  api.updateScene({
    elements,
    appState: { viewModeEnabled: false },
    captureUpdate: CaptureUpdateAction.NEVER,
  });
  api.history.clear();
  // signed in: it becomes a new drawing in "My drawings"
  await autoSaveAsNewDrawing(api);
};

/** Stop viewing and return to the visitor's own canvas. */
export const backToMyCanvas = () => {
  window.location.replace(window.location.origin);
};
