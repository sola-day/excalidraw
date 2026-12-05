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
  owner: "所有者",
  admin: "管理员",
  editor: "可编辑",
  viewer: "仅查看",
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
      .catch((error) => setError(error.message || "此邀请链接无效。"));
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
      <Dialog onCloseRequest={close} title="加入团队" size="small">
        <div className="CloudDrawings">
          <p>使用 Sola 登录以接受此团队邀请。</p>
          {/* signIn() keeps the invite link and brings you back to it */}
          <FilledButton size="large" label="使用 Sola 登录" onClick={signIn} />
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog onCloseRequest={close} title="加入团队" size="small">
      <div className="CloudDrawings">
        {error ? (
          <div className="CloudDrawings__error">{error}</div>
        ) : !invite ? (
          <div className="CloudDrawings__empty">正在验证邀请…</div>
        ) : (
          <>
            <p>
              加入 <strong>{invite.workspaceName}</strong>，权限为“
              {ROLE_LABEL[invite.role]}”？
            </p>
            <div className="CloudDrawings__actions">
              <FilledButton
                label="加入团队"
                status={busy ? "loading" : null}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const { workspaceId } = await acceptInvite(token);
                    close();
                    setWorkspaceId(workspaceId);
                    setDialogOpen(true);
                  } catch (error: any) {
                    setError(error.message || "无法加入团队。");
                  } finally {
                    setBusy(false);
                  }
                }}
              />
              <FilledButton
                variant="outlined"
                color="muted"
                label="暂不加入"
                onClick={close}
              />
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
};
