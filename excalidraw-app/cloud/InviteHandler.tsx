// Handles team invite links (`<app>/#invite=<token>`): sign in if needed,
// then ask to join and open the team in My drawings.
import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { useEffect, useState } from "react";

import { useAtomValue, useSetAtom } from "../app-jotai";
import { authStateAtom, signIn } from "../auth/auth";

import { acceptInvite, getInvite } from "./cloudApi";
import { cloudDialogOpenAtom, selectedWorkspaceIdAtom } from "./cloudState";

import type { Role } from "./cloudApi";

const readToken = () =>
  window.location.hash.match(/^#invite=([A-Za-z0-9_-]+)$/)?.[1] ?? null;

const stripHash = () =>
  window.history.replaceState(
    null,
    "",
    window.location.pathname + window.location.search,
  );

const ROLE_LABEL: Record<Role, string> = {
  owner: "owner",
  admin: "an admin",
  editor: "an editor",
  viewer: "a viewer",
};

export const InviteHandler = () => {
  const authState = useAtomValue(authStateAtom);
  const setDialogOpen = useSetAtom(cloudDialogOpenAtom);
  const setWorkspaceId = useSetAtom(selectedWorkspaceIdAtom);

  const [token, setToken] = useState(readToken);
  const [invite, setInvite] = useState<{
    workspaceName: string;
    role: Role;
  } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onHashChange = () => setToken(readToken());
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    if (!token || authState.status !== "signedIn") {
      return;
    }
    getInvite(token)
      .then(setInvite)
      .catch((error) =>
        setError(error.message || "This invite link is invalid."),
      );
  }, [token, authState.status]);

  if (!token || authState.status === "loading") {
    return null;
  }

  const close = () => {
    stripHash();
    setToken(null);
    setInvite(null);
    setError("");
  };

  if (authState.status === "signedOut") {
    return (
      <Dialog onCloseRequest={close} title="Join a team" size="small">
        <div className="CloudDrawings">
          <p>Sign in with Sola to accept this team invitation.</p>
          {/* signIn() keeps the invite link and brings you back to it */}
          <FilledButton
            size="large"
            label="Sign in with Sola"
            onClick={signIn}
          />
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog onCloseRequest={close} title="Join a team" size="small">
      <div className="CloudDrawings">
        {error ? (
          <div className="CloudDrawings__error">{error}</div>
        ) : !invite ? (
          <div className="CloudDrawings__empty">Checking the invitation…</div>
        ) : (
          <>
            <p>
              Join <strong>{invite.workspaceName}</strong> as{" "}
              {ROLE_LABEL[invite.role]}?
            </p>
            <div className="CloudDrawings__actions">
              <FilledButton
                label="Join team"
                status={busy ? "loading" : null}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const { workspaceId } = await acceptInvite(token);
                    close();
                    setWorkspaceId(workspaceId);
                    setDialogOpen(true);
                  } catch (error: any) {
                    setError(error.message || "Could not join the team.");
                  } finally {
                    setBusy(false);
                  }
                }}
              />
              <FilledButton
                variant="outlined"
                color="muted"
                label="Not now"
                onClick={close}
              />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
};
