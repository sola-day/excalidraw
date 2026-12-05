import {
  clearAppStateForLocalStorage,
  getDefaultAppState,
} from "@excalidraw/excalidraw/appState";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { AppState } from "@excalidraw/excalidraw/types";

import { STORAGE_KEYS } from "../app_constants";

export const saveUsernameToLocalStorage = (username: string) => {
  try {
    localStorage.setItem(
      STORAGE_KEYS.LOCAL_STORAGE_COLLAB,
      JSON.stringify({ username }),
    );
  } catch (error: any) {
    // Unable to access window.localStorage
    console.error(error);
  }
};

export const importUsernameFromLocalStorage = (): string | null => {
  try {
    const data = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_COLLAB);
    if (data) {
      return JSON.parse(data).username;
    }
  } catch (error: any) {
    // Unable to access localStorage
    console.error(error);
  }

  return null;
};

/**
 * The default drawing style switched from hand-drawn to clean lines. The
 * current item style is persisted, so returning users would keep the old
 * hand-drawn defaults; drop them once so the new defaults apply. Later picks
 * are respected.
 */
const migrateToCleanStyle = (state: Partial<AppState>) => {
  try {
    if (localStorage.getItem(STORAGE_KEYS.STYLE_MIGRATION)) {
      return;
    }
    if ("currentItemRoughness" in state || "currentItemFontFamily" in state) {
      delete state.currentItemRoughness;
      delete state.currentItemFontFamily;
      // persist, so later reads of the saved state (tab sync) don't bring
      // the old style back
      localStorage.setItem(
        STORAGE_KEYS.LOCAL_STORAGE_APP_STATE,
        JSON.stringify(state),
      );
    }
    localStorage.setItem(STORAGE_KEYS.STYLE_MIGRATION, "1");
  } catch (error: any) {
    console.error(error);
  }
};

/**
 * One-time migration: new rectangles/diamonds default to sharp corners.
 * Drop a previously persisted "round" preference once.
 */
const migrateToSharpCorners = (state: Partial<AppState>) => {
  try {
    if (localStorage.getItem(STORAGE_KEYS.SHARP_MIGRATION)) {
      return;
    }
    if ("currentItemRoundness" in state) {
      delete state.currentItemRoundness;
      localStorage.setItem(
        STORAGE_KEYS.LOCAL_STORAGE_APP_STATE,
        JSON.stringify(state),
      );
    }
    localStorage.setItem(STORAGE_KEYS.SHARP_MIGRATION, "1");
  } catch (error: any) {
    console.error(error);
  }
};

export const importFromLocalStorage = () => {
  let savedElements = null;
  let savedState = null;

  try {
    savedElements = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS);
    savedState = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_APP_STATE);
  } catch (error: any) {
    // Unable to access localStorage
    console.error(error);
  }

  let elements: ExcalidrawElement[] = [];
  if (savedElements) {
    try {
      elements = JSON.parse(savedElements);
    } catch (error: any) {
      console.error(error);
      // Do nothing because elements array is already empty
    }
  }

  let appState = null;
  if (!savedState) {
    // fresh profile: already on the new defaults, nothing to migrate later
    migrateToCleanStyle({});
    migrateToSharpCorners({});
  }
  if (savedState) {
    try {
      const parsedState = JSON.parse(savedState) as Partial<AppState>;
      migrateToCleanStyle(parsedState);
      migrateToSharpCorners(parsedState);
      appState = {
        ...getDefaultAppState(),
        ...clearAppStateForLocalStorage(parsedState),
      };
    } catch (error: any) {
      console.error(error);
      // Do nothing because appState is already null
    }
  }
  return { elements, appState };
};

export const getElementsStorageSize = () => {
  try {
    const elements = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_ELEMENTS);
    const elementsSize = elements?.length || 0;
    return elementsSize;
  } catch (error: any) {
    console.error(error);
    return 0;
  }
};

export const getTotalStorageSize = () => {
  try {
    const appState = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_APP_STATE);
    const collab = localStorage.getItem(STORAGE_KEYS.LOCAL_STORAGE_COLLAB);

    const appStateSize = appState?.length || 0;
    const collabSize = collab?.length || 0;

    return appStateSize + collabSize + getElementsStorageSize();
  } catch (error: any) {
    console.error(error);
    return 0;
  }
};
