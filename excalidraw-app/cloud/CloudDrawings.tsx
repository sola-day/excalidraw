// Hosts the cloud features: autosaves the open drawing, resumes team/viewer
// drawings after a reload, and renders the My drawings and version history
// dialogs. State and actions live in ./cloudState.
import { debounce } from "@excalidraw/common";
import { useEffect, useRef } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { appJotaiStore, useAtom, useAtomValue } from "../app-jotai";
import { authStateAtom } from "../auth/auth";
import { collabAPIAtom } from "../collab/Collab";

import { atLeast } from "./cloudApi";
import { CloudDrawingsDialog } from "./CloudDrawingsDialog";
import {
  AUTOSAVE_DELAY_MS,
  autosaveState,
  closeCloudDrawing,
  cloudCollabActiveAtom,
  cloudDialogOpenAtom,
  cloudSaveStatusAtom,
  currentCloudDrawingAtom,
  leaveCloudCollab,
  openCloudDrawing,
  saveCurrentCloudDrawing,
  sceneKey,
  versionHistoryOpenAtom,
} from "./cloudState";
import { InviteHandler } from "./InviteHandler";
import { VersionHistoryDialog } from "./VersionHistory";

import "./CloudDrawings.scss";

export {
  cloudDialogOpenAtom,
  cloudSaveStatusAtom,
  currentCloudDrawingAtom,
  saveSceneAsNewCloudDrawing,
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

  const canAutosave =
    authState.status === "signedIn" &&
    !!current &&
    atLeast(current.role, "editor") &&
    (!isCollaborating || cloudCollabActive);

  // a scene from a share/collab link is not the open drawing
  useEffect(() => {
    const detachOnLink = () => {
      if (/^#(json|room)=/.test(window.location.hash)) {
        if (appJotaiStore.get(currentCloudDrawingAtom)) {
          closeCloudDrawing(excalidrawAPI);
        }
      }
    };
    detachOnLink();
    window.addEventListener("hashchange", detachOnLink);
    return () => window.removeEventListener("hashchange", detachOnLink);
  }, [excalidrawAPI]);

  // After a reload the canvas comes from this browser's local copy, which is
  // not kept during live sessions and is read-only for viewers: reopen those
  // drawings from the server (and rejoin the team room).
  const resumed = useRef(false);
  useEffect(() => {
    if (resumed.current || authState.status === "loading") {
      return;
    }
    const drawing = appJotaiStore.get(currentCloudDrawingAtom);
    if (!drawing || /^#(json|room|invite)=/.test(window.location.hash)) {
      resumed.current = true;
      return;
    }
    if (authState.status === "signedOut") {
      resumed.current = true;
      if (drawing.collab || !atLeast(drawing.role, "editor")) {
        closeCloudDrawing(excalidrawAPI);
      }
      return;
    }
    if (drawing.collab && !collabAPI) {
      return; // wait for the collab layer
    }
    resumed.current = true;
    if (drawing.collab || !atLeast(drawing.role, "editor")) {
      openCloudDrawing(excalidrawAPI, drawing.id).catch((error) => {
        console.error("Reopening the cloud drawing failed", error);
        closeCloudDrawing(excalidrawAPI);
      });
    }
  }, [authState.status, collabAPI, excalidrawAPI]);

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

  return (
    <>
      <InviteHandler />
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
