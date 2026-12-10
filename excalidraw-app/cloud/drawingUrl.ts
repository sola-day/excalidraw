// Each cloud drawing has its own URL, /d/<id>, and a tab showing one is
// independent of other tabs: its canvas comes from the server and is saved
// there, never to this browser's local canvas (which all tabs share, and
// which stays the signed-out / not-yet-saved canvas on "/").
import { STORAGE_KEYS } from "../app_constants";
import { LocalData } from "../data/LocalData";
import { updateBrowserStateVersion } from "../data/tabSync";

const DRAWING_PATH = /^\/d\/([A-Za-z0-9-]+)\/?$/;

export const drawingIdFromPath = (pathname = window.location.pathname) =>
  pathname.match(DRAWING_PATH)?.[1] ?? null;

export const drawingPath = (id: string) => `/d/${id}`;

let initialDrawingId: string | null | undefined;

/**
 * The drawing this tab was opened on, if it was opened on /d/<id>. Read once,
 * on first use: after index.tsx put back the URL a sign-in started from.
 */
export const getInitialDrawingId = () => {
  if (initialDrawingId === undefined) {
    initialDrawingId = drawingIdFromPath();
    if (initialDrawingId) {
      // the canvas starts empty until the drawing loads: keep the local canvas
      LocalData.pauseSave("cloudDrawing");
    }
  }
  return initialDrawingId;
};

/** whether this tab shows a cloud drawing (vs. the local canvas) */
export const isDrawingTab = () => LocalData.isSaveLocked("cloudDrawing");

/** The local canvas's content now lives in the cloud: empty it. */
const clearLocalCanvas = () => {
  try {
    localStorage.setItem(STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS, "[]");
    updateBrowserStateVersion(STORAGE_KEYS.VERSION_DATA_STATE);
  } catch {}
};

/**
 * Point this tab's URL at the open drawing (or "/" when none is open) and
 * switch between saving to the cloud only and saving the local canvas.
 */
export const syncDrawingUrl = (id: string | null) => {
  if (id) {
    if (!isDrawingTab()) {
      // the local canvas became (or was replaced by) a cloud drawing
      LocalData.flushSave();
      LocalData.pauseSave("cloudDrawing");
      clearLocalCanvas();
    }
    const path = drawingPath(id);
    if (window.location.pathname !== path || window.location.hash) {
      window.history.replaceState(
        window.history.state,
        "",
        path + window.location.search,
      );
    }
  } else {
    LocalData.resumeSave("cloudDrawing");
    if (drawingIdFromPath()) {
      window.history.replaceState(
        window.history.state,
        "",
        `/${window.location.search}${window.location.hash}`,
      );
    }
  }
};

// -----------------------------------------------------------------------------
// a drawing open in several tabs: tell the others when it was saved
// -----------------------------------------------------------------------------

const TAB_ID = Math.random().toString(36).slice(2);
const channel =
  typeof BroadcastChannel !== "undefined"
    ? new BroadcastChannel("excalidraw-cloud-drawings")
    : null;

export const announceDrawingSaved = (id: string) => {
  channel?.postMessage({ type: "saved", id, tab: TAB_ID });
};

export const onDrawingSavedElsewhere = (listener: (id: string) => void) => {
  if (!channel) {
    return () => {};
  }
  const handler = (event: MessageEvent) => {
    if (event.data?.type === "saved" && event.data.tab !== TAB_ID) {
      listener(String(event.data.id));
    }
  };
  channel.addEventListener("message", handler);
  return () => channel.removeEventListener("message", handler);
};

// before drawings had URLs (12-2026), "/" showed the open drawing from the
// local canvas: the first load merges that copy into the drawing once
const URL_MIGRATION_KEY = "excalidraw-cloud-url-v1";

export const needsUrlMigration = () => {
  try {
    return !localStorage.getItem(URL_MIGRATION_KEY);
  } catch {
    return false;
  }
};

export const markUrlMigrated = () => {
  try {
    localStorage.setItem(URL_MIGRATION_KEY, "1");
  } catch {}
};

// -----------------------------------------------------------------------------
// a /d/<id> link that couldn't be opened: say why on the page we go to
// -----------------------------------------------------------------------------

const OPEN_ERROR_KEY = "excalidraw-cloud-open-error";

export const leaveWithOpenError = (message: string) => {
  try {
    sessionStorage.setItem(OPEN_ERROR_KEY, message);
  } catch {}
  window.location.replace("/");
};

export const takeOpenError = () => {
  try {
    const message = sessionStorage.getItem(OPEN_ERROR_KEY);
    sessionStorage.removeItem(OPEN_ERROR_KEY);
    return message;
  } catch {
    return null;
  }
};
