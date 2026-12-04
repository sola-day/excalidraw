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
  owner: "Owner",
  admin: "Admin",
  editor: "Editor",
  viewer: "Viewer",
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
      setError(error.message || "Could not load members");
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
      setError(error.message || "Something went wrong");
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
          <TextField label="Team name" value={name} onChange={setName} />
          <FilledButton
            label="Rename"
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
          <h3>Invite people</h3>
          <p className="CloudDrawings__hint">
            Anyone with the link can join after signing in with Sola. Links
            expire after 7 days.
          </p>
          <div className="CloudDrawings__actions">
            <select
              className="CloudDrawings__select"
              aria-label="Role for new members"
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
              label="Create invite link"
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
                label={`Invite link (joins as ${ROLE_LABEL[invite.role]})`}
                value={invite.url}
                readonly
                selectOnRender
              />
              <FilledButton
                label={copied ? "Copied" : "Copy"}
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
        <h3>Members{members ? ` (${members.length})` : ""}</h3>
        {members === null ? (
          <div className="CloudDrawings__empty">Loading…</div>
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
                    {m.userId === myId ? " (you)" : ""}
                  </span>
                </span>
                <div className="CloudDrawings__actions">
                  {canManage(m) ? (
                    <>
                      <select
                        className="CloudDrawings__select"
                        aria-label={`Role of ${m.name}`}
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
                        label="Remove"
                        disabled={busy}
                        onClick={() => {
                          if (
                            window.confirm(`Remove ${m.name} from the team?`)
                          ) {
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
            label="Leave team"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Leave "${workspace.name}"?`)) {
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
            label="Delete team"
            disabled={busy}
            onClick={() => {
              if (
                window.prompt(
                  `This deletes "${workspace.name}" with all its drawings for every member. Type the team name to confirm.`,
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
