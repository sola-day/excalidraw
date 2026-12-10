// Hosts the cloud features: autosaves the open drawing, resumes team/viewer
// drawings after a reload, and renders the My drawings and version history
// dialogs. State and actions live in ./cloudState.
import { debounce, isRunningInIframe } from "@excalidraw/common";
import { useEffect, useRef, useState } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { appJotaiStore, useAtom, useAtomValue } from "../app-jotai";
import { authStateAtom, signIn } from "../auth/auth";
import { collabAPIAtom } from "../collab/Collab";
import { sharedViewAtom } from "../share/sharedView";

import { ApiError } from "../data/api";

import "../share/SharedViewBanner.scss";

import { atLeast } from "./cloudApi";
import { CloudDrawingsDialog } from "./CloudDrawingsDialog";
import {
  AUTOSAVE_DELAY_MS,
  autoSaveAsNewDrawing,
  autosaveState,
  clearDetached,
  closeCloudDrawing,
  cloudCollabActiveAtom,
  cloudDialogOpenAtom,
  cloudSaveStatusAtom,
  currentCloudDrawingAtom,
  getDetached,
  leaveCloudCollab,
  copyDrawingAsMine,
  forgetLastDrawing,
  mergeIntoOpenDrawing,
  openCloudDrawing,
  readLastDrawing,
  refreshOpenDrawing,
  saveCurrentCloudDrawing,
  sceneKey,
  versionHistoryOpenAtom,
} from "./cloudState";
import {
  drawingIdFromPath,
  getInitialDrawingId,
  leaveWithOpenError,
  markUrlMigrated,
  needsUrlMigration,
  onDrawingSavedElsewhere,
  takeOpenError,
} from "./drawingUrl";
import { InviteHandler } from "./InviteHandler";
import { VersionHistoryDialog } from "./VersionHistory";

import "./CloudDrawings.scss";

export {
  cloudCollabActiveAtom,
  cloudDialogOpenAtom,
  cloudSaveStatusAtom,
  currentCloudDrawingAtom,
  saveSceneAsNewCloudDrawing,
  startNewDrawing,
} from "./cloudState";

export const CloudDrawings = ({
  excalidrawAPI,
  isCollaborating,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
  isCollaborating: boolean;
}) => {
  const authState = useAtomValue(authStateAtom);
  const current = useAtomValue(currentCloudDrawingAtom);
  const collabAPI = useAtomValue(collabAPIAtom);
  const [cloudCollabActive, setCloudCollabActive] = useAtom(
    cloudCollabActiveAtom,
  );
  const [isDialogOpen, setDialogOpen] = useAtom(cloudDialogOpenAtom);
  const [isHistoryOpen, setHistoryOpen] = useAtom(versionHistoryOpenAtom);

  // the persistent room ended some other way (e.g. connection dropped and the
  // user stopped the session): the drawing stays open, saved as usual
  useEffect(() => {
    if (!isCollaborating && cloudCollabActive) {
      setCloudCollabActive(false);
    }
  }, [isCollaborating, cloudCollabActive, setCloudCollabActive]);

  // a read-only share link is on the canvas: the open drawing isn't, so
  // nothing is saved until the visitor copies the snapshot (see sharedView)
  const sharedView = useAtomValue(sharedViewAtom);

  const canAutosave =
    !sharedView &&
    authState.status === "signedIn" &&
    !!current &&
    atLeast(current.role, "editor") &&
    (!isCollaborating || cloudCollabActive);

  // a scene from a collab link is not the open drawing
  useEffect(() => {
    const detachOnLink = () => {
      if (/^#room=/.test(window.location.hash)) {
        if (appJotaiStore.get(currentCloudDrawingAtom)) {
          closeCloudDrawing(excalidrawAPI);
        }
      }
    };
    detachOnLink();
    window.addEventListener("hashchange", detachOnLink);
    return () => window.removeEventListener("hashchange", detachOnLink);
  }, [excalidrawAPI]);

  // Open the drawing this tab is for: the one in the URL (/d/<id>), or on
  // "/" with an empty local canvas, the drawing opened last (a canvas with
  // content is saved as a new drawing instead, see below).
  const [resumed, setResumed] = useState(false);
  const resuming = useRef(false);
  useEffect(() => {
    if (resumed || resuming.current || authState.status === "loading") {
      return;
    }
    const pathId = getInitialDrawingId();
    if (!pathId && /^#(json|room|invite)=/.test(window.location.hash)) {
      setResumed(true);
      return;
    }
    if (authState.status === "signedOut") {
      setResumed(true); // a /d/ link asks to sign in (SignInToOpen)
      return;
    }
    const localElements = excalidrawAPI.getSceneElementsIncludingDeleted();
    const hasLocal = localElements.some((el) => !el.isDeleted);
    // before drawings had URLs, the local canvas held the open drawing
    const migrating = !pathId && hasLocal && needsUrlMigration();
    const id =
      pathId ?? (!hasLocal || migrating ? readLastDrawing()?.id : null);
    if (!id) {
      markUrlMigrated();
      setResumed(true);
      return;
    }
    if (!collabAPI && !isRunningInIframe()) {
      return; // wait for the collab layer: team drawings open live
    }
    resuming.current = true;
    openCloudDrawing(excalidrawAPI, id)
      .then(async () => {
        if (migrating) {
          await mergeIntoOpenDrawing(excalidrawAPI, localElements, {
            otherIsSaved: false,
          });
        }
        markUrlMigrated();
      })
      .catch((error) => {
        console.error("Opening the cloud drawing failed", error);
        if (pathId) {
          leaveWithOpenError(
            error instanceof ApiError &&
              (error.status === 403 || error.status === 404)
              ? "这张画布不存在，或者你没有权限打开它。"
              : "打开画布失败，请稍后再试。",
          );
        } else {
          forgetLastDrawing();
        }
      })
      .finally(() => {
        resuming.current = false;
        setResumed(true);
      });
  }, [authState.status, collabAPI, excalidrawAPI, resumed]);

  // a /d/ link that couldn't be opened sent us here: say why
  useEffect(() => {
    const message = takeOpenError();
    if (message) {
      excalidrawAPI.updateScene({ appState: { errorMessage: message } });
    }
  }, [excalidrawAPI]);

  // the same drawing open in another tab was saved: merge its changes
  useEffect(
    () =>
      onDrawingSavedElsewhere((id) => {
        const drawing = appJotaiStore.get(currentCloudDrawingAtom);
        if (drawing?.id === id && !drawing.collab) {
          refreshOpenDrawing(excalidrawAPI).catch((error) =>
            console.error("Refreshing the cloud drawing failed", error),
          );
        }
      }),
    [excalidrawAPI],
  );

  // closing the tab with changes not saved yet: ask first
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      const drawing = appJotaiStore.get(currentCloudDrawingAtom);
      if (
        drawing &&
        atLeast(drawing.role, "editor") &&
        !appJotaiStore.get(cloudCollabActiveAtom) &&
        (appJotaiStore.get(cloudSaveStatusAtom) === "saving" ||
          (!autosaveState.pending &&
            sceneKey(excalidrawAPI) !== autosaveState.key))
      ) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [excalidrawAPI]);

  useEffect(() => {
    if (!canAutosave) {
      return;
    }
    const save = debounce(() => {
      saveCurrentCloudDrawing(excalidrawAPI);
    }, AUTOSAVE_DELAY_MS);
    autosaveState.cancel = () => save.cancel();

    const unsubscribe = excalidrawAPI.onChange(() => {
      if (autosaveState.suspended) {
        return;
      }
      const key = sceneKey(excalidrawAPI);
      if (autosaveState.pending) {
        autosaveState.key = key;
        autosaveState.pending = false;
        return;
      }
      if (key !== autosaveState.key) {
        appJotaiStore.set(cloudSaveStatusAtom, "saving");
        save();
      }
    });
    const flush = () => save.flush();
    window.addEventListener("beforeunload", flush);
    return () => {
      unsubscribe();
      window.removeEventListener("beforeunload", flush);
      autosaveState.cancel = () => {};
      save.flush();
    };
  }, [canAutosave, excalidrawAPI]);

  // Signed in with a canvas that isn't a cloud drawing: save it as a new one
  // (now if it has content, else on the first edit). A scene from a share or
  // collab link, or a drawing closed earlier, is only saved once it's edited;
  // the closed drawing is reopened instead when its content is unchanged.
  const canAutoCreate =
    !sharedView &&
    authState.status === "signedIn" &&
    !current &&
    !isCollaborating;
  useEffect(() => {
    if (!canAutoCreate || !resumed) {
      return;
    }
    let cancelled = false;
    let baseline: string | null = null;
    const detached = getDetached();
    if (/^#(json|room|invite)=/.test(window.location.hash)) {
      baseline = sceneKey(excalidrawAPI);
    } else if (detached) {
      if (detached.key === sceneKey(excalidrawAPI)) {
        baseline = detached.key;
        openCloudDrawing(excalidrawAPI, detached.id)
          .then(() => clearDetached())
          .catch(() => clearDetached());
      } else {
        clearDetached();
      }
    }
    const create = debounce(() => {
      if (!cancelled && sceneKey(excalidrawAPI) !== baseline) {
        autoSaveAsNewDrawing(excalidrawAPI);
      }
    }, AUTOSAVE_DELAY_MS);
    if (baseline === null) {
      create();
    }
    const unsubscribe = excalidrawAPI.onChange(() => {
      if (!autosaveState.suspended && sceneKey(excalidrawAPI) !== baseline) {
        create();
      }
    });
    return () => {
      cancelled = true;
      unsubscribe();
      create.cancel();
    };
  }, [canAutoCreate, excalidrawAPI, resumed]);

  // signing out closes the open drawing (and leaves its room)
  const prevAuthStatus = useRef(authState.status);
  useEffect(() => {
    if (
      prevAuthStatus.current === "signedIn" &&
      authState.status === "signedOut" &&
      appJotaiStore.get(currentCloudDrawingAtom)
    ) {
      closeCloudDrawing(excalidrawAPI);
    }
    prevAuthStatus.current = authState.status;
  }, [authState.status, excalidrawAPI]);

  // leave the team room when the app unmounts
  useEffect(() => () => void leaveCloudCollab(), []);

  const showSignIn =
    !!drawingIdFromPath() && authState.status === "signedOut" && !current;
  const viewOnly = !!current && !atLeast(current.role, "editor");

  return (
    <>
      <InviteHandler />
      {showSignIn && (
        <div className="shared-view-banner" role="status">
          <span>这张画布需要登录后才能打开</span>
          <div className="shared-view-banner__actions">
            <button
              type="button"
              className="shared-view-banner__primary"
              onClick={() => signIn()}
            >
              使用 Sola 登录
            </button>
            <button type="button" onClick={() => window.location.replace("/")}>
              回到首页
            </button>
          </div>
        </div>
      )}
      {viewOnly && (
        <div className="shared-view-banner" role="status">
          <span>只读 · 你只有查看权限</span>
          <div className="shared-view-banner__actions">
            <button
              type="button"
              className="shared-view-banner__primary"
              onClick={() =>
                copyDrawingAsMine(excalidrawAPI).catch((error) =>
                  excalidrawAPI.updateScene({
                    appState: {
                      errorMessage: error?.message || "复制失败，请稍后再试",
                    },
                  }),
                )
              }
            >
              复制到我的画布
            </button>
          </div>
        </div>
      )}
      {isDialogOpen && (
        <CloudDrawingsDialog
          excalidrawAPI={excalidrawAPI}
          isCollaborating={isCollaborating}
          onClose={() => setDialogOpen(false)}
        />
      )}
      {isHistoryOpen && current && (
        <VersionHistoryDialog
          excalidrawAPI={excalidrawAPI}
          drawing={current}
          onClose={() => setHistoryOpen(false)}
        />
      )}
    </>
  );
};
