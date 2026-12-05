// Team settings inside My drawings: name, members and roles, invite links,
// leaving and deleting the team.
import { copyTextToSystemClipboard } from "@excalidraw/excalidraw/clipboard";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { TextField } from "@excalidraw/excalidraw/components/TextField";
import { useCallback, useEffect, useState } from "react";

import { useAtomValue } from "../app-jotai";
import { authStateAtom } from "../auth/auth";

import {
  atLeast,
  createInvite,
  deleteTeam,
  listMembers,
  removeMember,
  renameTeam,
  setMemberRole,
} from "./cloudApi";

import type { Member, Role, Workspace } from "./cloudApi";

const ROLE_LABEL: Record<Role, string> = {
  owner: "所有者",
  admin: "管理员",
  editor: "可编辑",
  viewer: "仅查看",
};

export const TeamSettings = ({
  workspace,
  onChanged,
  onLeft,
}: {
  workspace: Workspace;
  onChanged: () => Promise<void>;
  onLeft: () => Promise<void>;
}) => {
  const authState = useAtomValue(authStateAtom);
  const myId = authState.status === "signedIn" ? authState.user.id : null;
  const myRole = workspace.role;
  const isAdmin = atLeast(myRole, "admin");
  const isOwner = myRole === "owner";

  const [members, setMembers] = useState<Member[] | null>(null);
  const [name, setName] = useState(workspace.name);
  const [inviteRole, setInviteRole] = useState<Role>("editor");
  const [invite, setInvite] = useState<{ url: string; role: Role } | null>(
    null,
  );
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setMembers(await listMembers(workspace.id));
    } catch (error: any) {
      setError(error.message || "无法加载成员");
    }
  }, [workspace.id]);

  useEffect(() => {
    setName(workspace.name);
    setInvite(null);
    refresh();
  }, [workspace.id, workspace.name, refresh]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (error: any) {
      setError(error.message || "出错了");
    } finally {
      setBusy(false);
    }
  };

  /** roles I may give to someone else */
  const assignable: Role[] = isOwner
    ? ["admin", "editor", "viewer"]
    : ["editor", "viewer"];
  const canManage = (m: Member) =>
    m.userId !== myId &&
    m.role !== "owner" &&
    isAdmin &&
    (m.role !== "admin" || isOwner);

  return (
    <div className="CloudDrawings__team">
      {error && <div className="CloudDrawings__error">{error}</div>}

      {isAdmin && (
        <div className="CloudDrawings__new">
          <TextField label="团队名称" value={name} onChange={setName} />
          <FilledButton
            label="重命名"
            disabled={busy || !name.trim() || name.trim() === workspace.name}
            onClick={() =>
              run(async () => {
                await renameTeam(workspace.id, name.trim());
                await onChanged();
              })
            }
          />
        </div>
      )}

      {isAdmin && (
        <section>
          <h3>邀请成员</h3>
          <p className="CloudDrawings__hint">
            任何拥有链接的人使用 Sola 登录后即可加入。链接 7 天后失效。
          </p>
          <div className="CloudDrawings__actions">
            <select
              className="CloudDrawings__select"
              aria-label="新成员的角色"
              value={inviteRole}
              onChange={(event) => setInviteRole(event.target.value as Role)}
            >
              {assignable.map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABEL[r]}
                </option>
              ))}
            </select>
            <FilledButton
              label="创建邀请链接"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const created = await createInvite(workspace.id, inviteRole);
                  setInvite(created);
                  setCopied(false);
                })
              }
            />
          </div>
          {invite && (
            <div className="CloudDrawings__new">
              <TextField
                label={`邀请链接（加入后权限：${ROLE_LABEL[invite.role]}）`}
                value={invite.url}
                readonly
                selectOnRender
              />
              <FilledButton
                label={copied ? "已复制" : "复制"}
                status={copied ? "success" : null}
                onClick={async () => {
                  await copyTextToSystemClipboard(invite.url);
                  setCopied(true);
                }}
              />
            </div>
          )}
        </section>
      )}

      <section>
        <h3>成员{members ? `（${members.length}）` : ""}</h3>
        {members === null ? (
          <div className="CloudDrawings__empty">加载中…</div>
        ) : (
          <ul className="CloudDrawings__list">
            {members.map((m) => (
              <li key={m.userId} className="CloudDrawings__item">
                <span className="CloudDrawings__member">
                  {m.avatarUrl && (
                    <img
                      src={m.avatarUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                    />
                  )}
                  <span className="CloudDrawings__name">
                    {m.name}
                    {m.userId === myId ? "（你）" : ""}
                  </span>
                </span>
                <div className="CloudDrawings__actions">
                  {canManage(m) ? (
                    <>
                      <select
                        className="CloudDrawings__select"
                        aria-label={`${m.name} 的角色`}
                        value={m.role}
                        disabled={busy}
                        onChange={(event) =>
                          run(async () => {
                            await setMemberRole(
                              workspace.id,
                              m.userId,
                              event.target.value as Role,
                            );
                            await refresh();
                          })
                        }
                      >
                        {Array.from(new Set([...assignable, m.role])).map(
                          (r) => (
                            <option key={r} value={r}>
                              {ROLE_LABEL[r]}
                            </option>
                          ),
                        )}
                      </select>
                      <FilledButton
                        variant="outlined"
                        color="danger"
                        label="移除"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm(`将 ${m.name} 移出团队？`)) {
                            run(async () => {
                              await removeMember(workspace.id, m.userId);
                              await refresh();
                              await onChanged();
                            });
                          }
                        }}
                      />
                    </>
                  ) : (
                    <span className="CloudDrawings__date">
                      {ROLE_LABEL[m.role]}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="CloudDrawings__actions">
        {!isOwner && myId && (
          <FilledButton
            variant="outlined"
            color="danger"
            label="退出团队"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`退出“${workspace.name}”？`)) {
                run(async () => {
                  await removeMember(workspace.id, myId);
                  await onLeft();
                });
              }
            }}
          />
        )}
        {isOwner && (
          <FilledButton
            variant="outlined"
            color="danger"
            label="删除团队"
            disabled={busy}
            onClick={() => {
              if (
                window.prompt(
                  `这将删除“${workspace.name}”及其所有画布，所有成员都将无法访问。请输入团队名称以确认。`,
                ) === workspace.name
              ) {
                run(async () => {
                  await deleteTeam(workspace.id);
                  await onLeft();
                });
              }
            }}
          />
        )}
      </section>
    </div>
  );
};
