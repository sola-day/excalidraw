import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { TextField } from "@excalidraw/excalidraw/components/TextField";
import { loadFromBlob } from "@excalidraw/excalidraw/data/blob";
import { serializeAsJSON } from "@excalidraw/excalidraw/data/json";
import { KEYS, MIME_TYPES, debounce } from "@excalidraw/common";
import { hashElementsVersion } from "@excalidraw/element";
import { useCallback, useEffect, useState } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { atom, appJotaiStore, useAtom, useAtomValue } from "../app-jotai";
import { authStateAtom, signIn } from "../auth/auth";
import { ApiError } from "../data/api";

import {
  createCloudDrawing,
  deleteCloudDrawing,
  getCloudDrawing,
  listCloudDrawings,
  updateCloudDrawing,
} from "./cloudApi";

import "./CloudDrawings.scss";

import type { CloudDrawingMeta } from "./cloudApi";

// -----------------------------------------------------------------------------
// state
// -----------------------------------------------------------------------------

type CurrentCloudDrawing = { id: string; name: string };

export type CloudSaveStatus = "idle" | "saving" | "saved" | "error";

const CURRENT_DRAWING_KEY = "excalidraw-cloud-drawing";
const AUTOSAVE_DELAY_MS = 3000;

const readCurrentDrawing = (): CurrentCloudDrawing | null => {
  try {
    const value = JSON.parse(localStorage.getItem(CURRENT_DRAWING_KEY) || "");
    return value?.id
      ? { id: String(value.id), name: String(value.name) }
      : null;
  } catch {
    return null;
  }
};

export const cloudDialogOpenAtom = atom(false);
export const currentCloudDrawingAtom = atom<CurrentCloudDrawing | null>(
  readCurrentDrawing(),
);
export const cloudSaveStatusAtom = atom<CloudSaveStatus>("idle");

const setCurrentDrawing = (drawing: CurrentCloudDrawing | null) => {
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
  baseline.pending = true;
};

/** last saved state of the canvas, to autosave only on document changes */
const baseline = { key: null as string | null, pending: true };

const sceneKey = (api: ExcalidrawImperativeAPI) => {
  const appState = api.getAppState();
  return [
    hashElementsVersion(api.getSceneElementsIncludingDeleted()),
    Object.keys(api.getFiles()).length,
    appState.viewBackgroundColor,
    appState.name,
  ].join(":");
};

const serializeScene = (api: ExcalidrawImperativeAPI) =>
  serializeAsJSON(
    api.getSceneElements(),
    api.getAppState(),
    api.getFiles(),
    "local",
  );

const defaultName = (api: ExcalidrawImperativeAPI) =>
  api.getName() || "Untitled";

// -----------------------------------------------------------------------------
// actions
// -----------------------------------------------------------------------------

export const saveCurrentCloudDrawing = async (api: ExcalidrawImperativeAPI) => {
  const current = appJotaiStore.get(currentCloudDrawingAtom);
  if (!current) {
    return;
  }
  const key = sceneKey(api);
  appJotaiStore.set(cloudSaveStatusAtom, "saving");
  try {
    await updateCloudDrawing(current.id, { data: serializeScene(api) });
    baseline.key = key;
    baseline.pending = false;
    if (appJotaiStore.get(currentCloudDrawingAtom)?.id === current.id) {
      appJotaiStore.set(cloudSaveStatusAtom, "saved");
    }
  } catch (error: any) {
    console.error("Saving the cloud drawing failed", error);
    if (error instanceof ApiError && error.status === 404) {
      // deleted elsewhere: keep working locally
      setCurrentDrawing(null);
      return;
    }
    appJotaiStore.set(cloudSaveStatusAtom, "error");
  }
};

export const saveSceneAsNewCloudDrawing = async (
  api: ExcalidrawImperativeAPI,
  name: string,
) => {
  const key = sceneKey(api);
  const drawing = await createCloudDrawing(
    name.trim() || defaultName(api),
    serializeScene(api),
  );
  setCurrentDrawing({ id: drawing.id, name: drawing.name });
  baseline.key = key;
  baseline.pending = false;
  return drawing;
};

const openCloudDrawing = async (api: ExcalidrawImperativeAPI, id: string) => {
  const drawing = await getCloudDrawing(id);
  const scene = await loadFromBlob(
    new Blob([drawing.data], { type: MIME_TYPES.excalidraw }),
    api.getAppState(),
    api.getSceneElementsIncludingDeleted(),
  );
  api.updateScene({
    elements: scene.elements,
    appState: { ...scene.appState, name: drawing.name, openDialog: null },
    captureUpdate: CaptureUpdateAction.IMMEDIATELY,
  });
  if (scene.files) {
    api.addFiles(Object.values(scene.files));
  }
  api.history.clear();
  setCurrentDrawing({ id: drawing.id, name: drawing.name });
};

// -----------------------------------------------------------------------------
// autosave
// -----------------------------------------------------------------------------

/** Autosaves the open cloud drawing and renders the "My drawings" dialog */
export const CloudDrawings = ({
  excalidrawAPI,
  isCollaborating,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
  isCollaborating: boolean;
}) => {
  const authState = useAtomValue(authStateAtom);
  const current = useAtomValue(currentCloudDrawingAtom);
  const [isDialogOpen, setDialogOpen] = useAtom(cloudDialogOpenAtom);

  const canAutosave =
    authState.status === "signedIn" && !!current && !isCollaborating;

  // a scene from a share/collab link is not the open drawing
  useEffect(() => {
    const detachOnLink = () => {
      if (/^#(json|room)=/.test(window.location.hash)) {
        setCurrentDrawing(null);
      }
    };
    detachOnLink();
    window.addEventListener("hashchange", detachOnLink);
    return () => window.removeEventListener("hashchange", detachOnLink);
  }, []);

  useEffect(() => {
    if (!canAutosave) {
      return;
    }
    const save = debounce(() => {
      saveCurrentCloudDrawing(excalidrawAPI);
    }, AUTOSAVE_DELAY_MS);

    const unsubscribe = excalidrawAPI.onChange(() => {
      const key = sceneKey(excalidrawAPI);
      if (baseline.pending) {
        baseline.key = key;
        baseline.pending = false;
        return;
      }
      if (key !== baseline.key) {
        appJotaiStore.set(cloudSaveStatusAtom, "saving");
        save();
      }
    });
    const flush = () => save.flush();
    window.addEventListener("beforeunload", flush);
    return () => {
      unsubscribe();
      window.removeEventListener("beforeunload", flush);
      save.flush();
    };
  }, [canAutosave, excalidrawAPI]);

  if (!isDialogOpen) {
    return null;
  }
  return (
    <CloudDrawingsDialog
      excalidrawAPI={excalidrawAPI}
      isCollaborating={isCollaborating}
      onClose={() => setDialogOpen(false)}
    />
  );
};

// -----------------------------------------------------------------------------
// dialog
// -----------------------------------------------------------------------------

const formatDate = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
};

const statusLabel: Record<CloudSaveStatus, string> = {
  idle: "",
  saving: "Saving…",
  saved: "Saved",
  error: "Not saved",
};

const CloudDrawingsDialog = ({
  excalidrawAPI,
  isCollaborating,
  onClose,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
  isCollaborating: boolean;
  onClose: () => void;
}) => {
  const authState = useAtomValue(authStateAtom);
  const current = useAtomValue(currentCloudDrawingAtom);
  const saveStatus = useAtomValue(cloudSaveStatusAtom);

  const [drawings, setDrawings] = useState<CloudDrawingMeta[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState(() => defaultName(excalidrawAPI));
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(
    null,
  );

  const signedIn = authState.status === "signedIn";

  const refresh = useCallback(async () => {
    try {
      setDrawings(await listCloudDrawings());
      setError("");
    } catch (error: any) {
      setError(error.message || "Could not load your drawings");
    }
  }, []);

  useEffect(() => {
    if (signedIn) {
      refresh();
    }
  }, [signedIn, refresh]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (error: any) {
      setError(error.message || "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  if (!signedIn) {
    return (
      <Dialog onCloseRequest={onClose} title="My drawings" size="small">
        <div className="CloudDrawings">
          <p>Sign in to save drawings to the cloud and open them anywhere.</p>
          <FilledButton
            size="large"
            label="Sign in with Sola"
            onClick={signIn}
            status={authState.status === "loading" ? "loading" : null}
          />
        </div>
      </Dialog>
    );
  }

  const onOpen = (drawing: CloudDrawingMeta) => {
    if (drawing.id === current?.id) {
      onClose();
      return;
    }
    if (isCollaborating) {
      setError("Stop the live collaboration session to open a drawing.");
      return;
    }
    if (
      !current &&
      excalidrawAPI.getSceneElements().length &&
      !window.confirm(
        `Replace the current canvas with "${drawing.name}"? The current canvas isn't saved to My drawings.`,
      )
    ) {
      return;
    }
    run(async () => {
      if (current && saveStatus !== "saved") {
        await saveCurrentCloudDrawing(excalidrawAPI);
      }
      await openCloudDrawing(excalidrawAPI, drawing.id);
      onClose();
    });
  };

  const onSaveAsNew = () =>
    run(async () => {
      await saveSceneAsNewCloudDrawing(excalidrawAPI, newName);
      await refresh();
    });

  const onRename = (id: string, name: string) =>
    run(async () => {
      const drawing = await updateCloudDrawing(id, { name: name.trim() });
      if (current?.id === id) {
        setCurrentDrawing({ id, name: drawing.name });
        excalidrawAPI.updateScene({
          appState: { name: drawing.name },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      }
      setRenaming(null);
      await refresh();
    });

  const onDelete = (drawing: CloudDrawingMeta) => {
    if (!window.confirm(`Delete "${drawing.name}"? This can't be undone.`)) {
      return;
    }
    run(async () => {
      await deleteCloudDrawing(drawing.id);
      if (current?.id === drawing.id) {
        setCurrentDrawing(null);
      }
      await refresh();
    });
  };

  return (
    <Dialog onCloseRequest={onClose} title="My drawings" size="regular">
      <div className="CloudDrawings">
        {current && (
          <div className="CloudDrawings__current">
            <div>
              Open: <strong>{current.name}</strong>
              <span className="CloudDrawings__status">
                {isCollaborating
                  ? "Autosave paused during live collaboration"
                  : statusLabel[saveStatus]}
              </span>
            </div>
            <div className="CloudDrawings__actions">
              <FilledButton
                variant="outlined"
                label="Save now"
                disabled={busy || isCollaborating}
                onClick={() =>
                  run(async () => {
                    await saveCurrentCloudDrawing(excalidrawAPI);
                    await refresh();
                  })
                }
              />
              <FilledButton
                variant="outlined"
                color="muted"
                label="Close drawing"
                disabled={busy}
                onClick={() => setCurrentDrawing(null)}
              />
            </div>
          </div>
        )}

        <div className="CloudDrawings__new">
          <TextField
            label="Save the current canvas as a new drawing"
            placeholder="Name"
            value={newName}
            onChange={setNewName}
            onKeyDown={(event) => {
              if (event.key === KEYS.ENTER && !busy) {
                onSaveAsNew();
              }
            }}
          />
          <FilledButton
            label="Save to cloud"
            disabled={busy}
            onClick={onSaveAsNew}
          />
        </div>

        {error && <div className="CloudDrawings__error">{error}</div>}

        {drawings === null ? (
          !error && <div className="CloudDrawings__empty">Loading…</div>
        ) : drawings.length === 0 ? (
          <div className="CloudDrawings__empty">No saved drawings yet.</div>
        ) : (
          <ul className="CloudDrawings__list">
            {drawings.map((drawing) => (
              <li
                key={drawing.id}
                className={
                  drawing.id === current?.id
                    ? "CloudDrawings__item CloudDrawings__item--current"
                    : "CloudDrawings__item"
                }
              >
                {renaming?.id === drawing.id ? (
                  <>
                    <TextField
                      value={renaming.name}
                      onChange={(name) => setRenaming({ id: drawing.id, name })}
                      onKeyDown={(event) => {
                        if (event.key === KEYS.ENTER && renaming.name.trim()) {
                          onRename(drawing.id, renaming.name);
                        } else if (event.key === KEYS.ESCAPE) {
                          event.stopPropagation();
                          setRenaming(null);
                        }
                      }}
                    />
                    <div className="CloudDrawings__actions">
                      <FilledButton
                        label="Rename"
                        disabled={busy || !renaming.name.trim()}
                        onClick={() => onRename(drawing.id, renaming.name)}
                      />
                      <FilledButton
                        variant="outlined"
                        color="muted"
                        label="Cancel"
                        onClick={() => setRenaming(null)}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="CloudDrawings__open"
                      disabled={busy}
                      onClick={() => onOpen(drawing)}
                      title="Open"
                    >
                      <span className="CloudDrawings__name">
                        {drawing.name}
                      </span>
                      <span className="CloudDrawings__date">
                        {formatDate(drawing.updatedAt)}
                      </span>
                    </button>
                    <div className="CloudDrawings__actions">
                      <FilledButton
                        variant="outlined"
                        color="muted"
                        label="Rename"
                        disabled={busy}
                        onClick={() =>
                          setRenaming({ id: drawing.id, name: drawing.name })
                        }
                      />
                      <FilledButton
                        variant="outlined"
                        color="danger"
                        label="Delete"
                        disabled={busy}
                        onClick={() => onDelete(drawing)}
                      />
                    </div>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
};
