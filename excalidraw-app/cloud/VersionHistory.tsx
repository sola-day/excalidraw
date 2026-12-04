// Version history of the open cloud drawing: list, preview, restore, and
// "Save version now".
import { exportScene } from "@excalidraw/excalidraw";
import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { loadFromBlob } from "@excalidraw/excalidraw/data/blob";
import { MIME_TYPES } from "@excalidraw/common";
import { useCallback, useEffect, useRef, useState } from "react";

import type { NonDeletedExcalidrawElement } from "@excalidraw/element/types";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import {
  atLeast,
  getVersionData,
  listVersions,
  restoreVersion,
  saveVersionNow,
} from "./cloudApi";
import { applyRestoredData, saveCurrentCloudDrawing } from "./cloudState";

import type { Version } from "./cloudApi";
import type { CurrentCloudDrawing } from "./cloudState";

const formatSize = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
    ? `${(bytes / 1024).toFixed(1)} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

const Preview = ({
  drawingId,
  version,
}: {
  drawingId: string;
  version: Version;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    let cancelled = false;
    setState("loading");
    (async () => {
      const data = await getVersionData(drawingId, version.id);
      const scene = await loadFromBlob(
        new Blob([data], { type: MIME_TYPES.excalidraw }),
        null,
        null,
      );
      const elements = scene.elements.filter(
        (el) => !el.isDeleted,
      ) as NonDeletedExcalidrawElement[];
      const svg = await exportScene({
        type: "svg",
        data: { elements, appState: scene.appState, files: scene.files },
        config: { padding: 16 },
      });
      if (cancelled || !ref.current) {
        return;
      }
      svg.removeAttribute("width");
      svg.removeAttribute("height");
      svg.style.width = "100%";
      svg.style.height = "100%";
      ref.current.replaceChildren(svg);
      setState("ready");
    })().catch((error) => {
      console.error(error);
      if (!cancelled) {
        setState("error");
      }
    });
    return () => {
      cancelled = true;
    };
  }, [drawingId, version.id]);

  return (
    <div className="VersionHistory__preview">
      {state === "loading" && (
        <div className="CloudDrawings__empty">Rendering preview…</div>
      )}
      {state === "error" && (
        <div className="CloudDrawings__error">
          Could not render this version.
        </div>
      )}
      <div ref={ref} className="VersionHistory__canvas" />
    </div>
  );
};

export const VersionHistoryDialog = ({
  excalidrawAPI,
  drawing,
  onClose,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
  drawing: CurrentCloudDrawing;
  onClose: () => void;
}) => {
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [selected, setSelected] = useState<Version | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const canEdit = atLeast(drawing.role, "editor");

  const refresh = useCallback(async () => {
    try {
      const list = await listVersions(drawing.id);
      setVersions(list);
      setSelected((s) => list.find((v) => v.id === s?.id) || list[0] || null);
    } catch (error: any) {
      setError(error.message || "Could not load the version history");
    }
  }, [drawing.id]);

  useEffect(() => {
    refresh();
  }, [refresh]);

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

  return (
    <Dialog
      onCloseRequest={onClose}
      title={`Version history · ${drawing.name}`}
      size="wide"
    >
      <div className="CloudDrawings VersionHistory">
        <p className="CloudDrawings__hint">
          A version is kept automatically at most every 10 minutes while the
          drawing is being edited. Restoring keeps the current content as a
          version too, so it can be undone.
        </p>
        {canEdit && (
          <div className="CloudDrawings__actions">
            <FilledButton
              variant="outlined"
              label="Save version now"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  // make sure the latest edits are what gets kept
                  await saveCurrentCloudDrawing(excalidrawAPI);
                  await saveVersionNow(drawing.id);
                  await refresh();
                })
              }
            />
          </div>
        )}
        {error && <div className="CloudDrawings__error">{error}</div>}
        {versions === null ? (
          !error && <div className="CloudDrawings__empty">Loading…</div>
        ) : versions.length === 0 ? (
          <div className="CloudDrawings__empty">
            No earlier versions yet. They appear after the drawing has been
            edited for a while.
          </div>
        ) : (
          <div className="CloudDrawings__columns">
            <ul className="CloudDrawings__list VersionHistory__list">
              {versions.map((v) => (
                <li
                  key={v.id}
                  className={
                    v.id === selected?.id
                      ? "CloudDrawings__item CloudDrawings__item--current"
                      : "CloudDrawings__item"
                  }
                >
                  <button
                    type="button"
                    className="CloudDrawings__open"
                    onClick={() => setSelected(v)}
                  >
                    <span className="CloudDrawings__name">
                      {new Date(v.createdAt).toLocaleString()}
                    </span>
                    <span className="CloudDrawings__date">
                      {v.createdByName || "Unknown"} · {formatSize(v.size)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="CloudDrawings__main">
              {selected && (
                <>
                  <Preview drawingId={drawing.id} version={selected} />
                  {canEdit && (
                    <div className="CloudDrawings__actions">
                      <FilledButton
                        label="Restore this version"
                        disabled={busy}
                        onClick={() => {
                          if (
                            !window.confirm(
                              `Restore the version from ${new Date(
                                selected.createdAt,
                              ).toLocaleString()}? The current content is kept as a version.`,
                            )
                          ) {
                            return;
                          }
                          run(async () => {
                            await saveCurrentCloudDrawing(excalidrawAPI);
                            const { data } = await restoreVersion(
                              drawing.id,
                              selected.id,
                            );
                            await applyRestoredData(excalidrawAPI, data);
                            onClose();
                          });
                        }}
                      />
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
};
