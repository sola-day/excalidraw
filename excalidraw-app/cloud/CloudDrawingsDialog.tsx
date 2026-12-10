// "My drawings": workspaces (personal + teams), folders, search and the
// drawings in the selected folder.
import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { TextField } from "@excalidraw/excalidraw/components/TextField";
import { KEYS } from "@excalidraw/common";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { useAtom, useAtomValue, useSetAtom } from "../app-jotai";
import { authStateAtom, signIn } from "../auth/auth";

import { drawingPath } from "./drawingUrl";
import {
  atLeast,
  createCollection,
  createTeam,
  deleteCloudDrawing,
  deleteCollection,
  listCloudDrawings,
  listCollections,
  listWorkspaces,
  updateCloudDrawing,
  updateCollection,
} from "./cloudApi";
import {
  closeCloudDrawing,
  cloudCollabActiveAtom,
  cloudSaveStatusAtom,
  currentCloudDrawingAtom,
  defaultName,
  openCloudDrawing,
  rememberWorkspaceKinds,
  saveCurrentCloudDrawing,
  saveSceneAsNewCloudDrawing,
  selectedWorkspaceIdAtom,
  setCurrentDrawing,
  versionHistoryOpenAtom,
} from "./cloudState";
import { TeamSettings } from "./TeamSettings";

import type { CloudDrawingMeta, Collection, Workspace } from "./cloudApi";
import type { CloudSaveStatus } from "./cloudState";

/** "all" = every drawing of the workspace, "root" = not in a folder */
type FolderSelection = "all" | "root" | string;

const formatDate = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
};

const statusLabel: Record<CloudSaveStatus, string> = {
  idle: "",
  saving: "保存中…",
  saved: "已保存",
  error: "未保存",
};

type FolderNode = Collection & { children: FolderNode[]; depth: number };

/** flat list -> depth-first ordered tree rows */
const buildFolderRows = (collections: Collection[]) => {
  const byParent = new Map<string | null, Collection[]>();
  const ids = new Set(collections.map((c) => c.id));
  for (const c of collections) {
    const parent = c.parentId && ids.has(c.parentId) ? c.parentId : null;
    byParent.set(parent, [...(byParent.get(parent) || []), c]);
  }
  const rows: FolderNode[] = [];
  const walk = (parent: string | null, depth: number) => {
    const children = (byParent.get(parent) || []).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true }),
    );
    for (const c of children) {
      rows.push({ ...c, children: [], depth });
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
};

/** ids of a folder and everything below it (can't move a folder there) */
const descendantsOf = (collections: Collection[], id: string) => {
  const result = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of collections) {
      if (c.parentId && result.has(c.parentId) && !result.has(c.id)) {
        result.add(c.id);
        grew = true;
      }
    }
  }
  return result;
};

export const CloudDrawingsDialog = ({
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
  const cloudCollabActive = useAtomValue(cloudCollabActiveAtom);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useAtom(
    selectedWorkspaceIdAtom,
  );
  const setHistoryOpen = useSetAtom(versionHistoryOpenAtom);

  const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [folder, setFolder] = useState<FolderSelection>("all");
  const [drawings, setDrawings] = useState<CloudDrawingMeta[] | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CloudDrawingMeta[] | null>(null);
  const [view, setView] = useState<"drawings" | "team">("drawings");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState(() => defaultName(excalidrawAPI));
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(
    null,
  );

  const signedIn = authState.status === "signedIn";
  const workspace =
    workspaces?.find((w) => w.id === selectedWorkspaceId) ||
    workspaces?.find((w) => w.kind === "personal") ||
    null;
  const canEdit = atLeast(workspace?.role, "editor");
  const folderRows = useMemo(() => buildFolderRows(collections), [collections]);
  const workspaceName = (id: string) => {
    const ws = workspaces?.find((w) => w.id === id);
    return !ws ? "" : ws.kind === "personal" ? "个人" : ws.name;
  };
  const searching = query.trim().length > 0;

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

  const loadWorkspaces = useCallback(async () => {
    const list = await listWorkspaces();
    rememberWorkspaceKinds(list);
    setWorkspaces(list);
    return list;
  }, []);

  const refresh = useCallback(async () => {
    if (!workspace) {
      return;
    }
    try {
      const [cols, list] = await Promise.all([
        listCollections(workspace.id),
        listCloudDrawings({
          workspaceId: workspace.id,
          collectionId: folder === "all" ? null : folder,
        }),
      ]);
      setCollections(cols);
      setDrawings(list);
      setError("");
    } catch (error: any) {
      setError(error.message || "无法加载你的画布");
    }
  }, [workspace, folder]);

  useEffect(() => {
    if (signedIn) {
      loadWorkspaces().catch((error) =>
        setError(error.message || "无法加载你的空间"),
      );
    }
  }, [signedIn, loadWorkspaces]);

  useEffect(() => {
    setDrawings(null);
    refresh();
  }, [refresh]);

  // search across every workspace
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults(null);
      return;
    }
    const timer = window.setTimeout(() => {
      listCloudDrawings({ workspaceId: "all", q })
        .then(setResults)
        .catch((error) => setError(error.message || "搜索失败"));
    }, 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  if (!signedIn) {
    return (
      <Dialog onCloseRequest={onClose} title="我的画布" size="small">
        <div className="CloudDrawings">
          <p>登录后即可将画布保存到云端，随时随地打开。</p>
          <FilledButton
            size="large"
            label="使用 Sola 登录"
            onClick={signIn}
            status={authState.status === "loading" ? "loading" : null}
          />
        </div>
      </Dialog>
    );
  }

  const selectWorkspace = (id: string) => {
    setSelectedWorkspaceId(id);
    setFolder("all");
    setView("drawings");
  };

  const onOpen = (drawing: CloudDrawingMeta) => {
    if (drawing.id === current?.id) {
      onClose();
      return;
    }
    if (isCollaborating && !cloudCollabActive) {
      setError("请先结束实时协作，再打开画布。");
      return;
    }
    if (
      !current &&
      excalidrawAPI.getSceneElements().length &&
      !window.confirm(
        `用“${drawing.name}”替换当前画布？当前画布尚未保存到我的画布。`,
      )
    ) {
      return;
    }
    run(async () => {
      if (current && saveStatus !== "saved") {
        await saveCurrentCloudDrawing(excalidrawAPI);
      }
      const kind = workspaces?.find((w) => w.id === drawing.workspaceId)?.kind;
      await openCloudDrawing(excalidrawAPI, drawing.id, {
        team: kind ? kind === "team" : undefined,
      });
      onClose();
    });
  };

  const onSaveAsNew = () =>
    run(async () => {
      if (isCollaborating && !cloudCollabActive) {
        throw new Error("请先结束实时协作，再将其保存为画布。");
      }
      if (!workspace) {
        return;
      }
      await saveSceneAsNewCloudDrawing(
        excalidrawAPI,
        newName,
        workspace,
        folder === "all" || folder === "root" ? null : folder,
      );
      await refresh();
    });

  const onRename = (id: string, name: string) =>
    run(async () => {
      const drawing = await updateCloudDrawing(id, { name: name.trim() });
      if (current?.id === id) {
        setCurrentDrawing({ ...current, name: drawing.name });
        excalidrawAPI.updateScene({
          appState: { name: drawing.name },
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      }
      setRenaming(null);
      await refresh();
    });

  const onMove = (drawing: CloudDrawingMeta, collectionId: string | null) =>
    run(async () => {
      await updateCloudDrawing(drawing.id, { collectionId });
      await refresh();
    });

  const onDelete = (drawing: CloudDrawingMeta) => {
    if (!window.confirm(`删除“${drawing.name}”？`)) {
      return;
    }
    run(async () => {
      await deleteCloudDrawing(drawing.id);
      if (current?.id === drawing.id) {
        closeCloudDrawing(excalidrawAPI);
      }
      await refresh();
    });
  };

  const onNewTeam = () => {
    const name = window.prompt("团队名称");
    if (!name?.trim()) {
      return;
    }
    run(async () => {
      const team = await createTeam(name.trim());
      await loadWorkspaces();
      selectWorkspace(team.id);
    });
  };

  const onNewFolder = () => {
    if (!workspace) {
      return;
    }
    const name = window.prompt("文件夹名称");
    if (!name?.trim()) {
      return;
    }
    const parentId = folder === "all" || folder === "root" ? null : folder;
    run(async () => {
      const created = await createCollection(
        workspace.id,
        name.trim(),
        parentId,
      );
      await refresh();
      setFolder(created.id);
    });
  };

  const onRenameFolder = (c: Collection) => {
    const name = window.prompt("重命名文件夹", c.name);
    if (!name?.trim() || name.trim() === c.name) {
      return;
    }
    run(async () => {
      await updateCollection(c.id, { name: name.trim() });
      await refresh();
    });
  };

  const onMoveFolder = (c: Collection, parentId: string | null) =>
    run(async () => {
      await updateCollection(c.id, { parentId });
      await refresh();
    });

  const onDeleteFolder = (c: Collection) => {
    if (
      !window.confirm(
        `删除文件夹“${c.name}”及其子文件夹？其中的画布会保留，并移至“未归档”。`,
      )
    ) {
      return;
    }
    run(async () => {
      await deleteCollection(c.id);
      setFolder("all");
      await refresh();
    });
  };

  const selectedFolder = collections.find((c) => c.id === folder) || null;

  const currentPanel = current && (
    <div className="CloudDrawings__current">
      <div>
        当前打开：<strong>{current.name}</strong>
        {workspaceName(current.workspaceId) && (
          <span className="CloudDrawings__tag">
            {workspaceName(current.workspaceId)}
          </span>
        )}
        <span className="CloudDrawings__status">
          {!atLeast(current.role, "editor")
            ? "仅查看"
            : cloudCollabActive
            ? `正在与团队实时协作 · ${statusLabel[saveStatus]}`
            : isCollaborating
            ? "实时协作期间已暂停自动保存"
            : statusLabel[saveStatus]}
        </span>
      </div>
      <div className="CloudDrawings__actions">
        {atLeast(current.role, "editor") && (
          <FilledButton
            variant="outlined"
            label="立即保存"
            disabled={busy || (isCollaborating && !cloudCollabActive)}
            onClick={() =>
              run(async () => {
                await saveCurrentCloudDrawing(excalidrawAPI);
                await refresh();
              })
            }
          />
        )}
        <FilledButton
          variant="outlined"
          label="版本历史"
          disabled={busy}
          onClick={() => {
            onClose();
            setHistoryOpen(true);
          }}
        />
        <FilledButton
          variant="outlined"
          color="muted"
          label="关闭画布"
          disabled={busy}
          onClick={() => closeCloudDrawing(excalidrawAPI)}
        />
      </div>
    </div>
  );

  const renderDrawing = (drawing: CloudDrawingMeta, inSearch: boolean) => {
    const ws = workspaces?.find((w) => w.id === drawing.workspaceId);
    const editable = atLeast(ws?.role, "editor");
    return (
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
                label="重命名"
                disabled={busy || !renaming.name.trim()}
                onClick={() => onRename(drawing.id, renaming.name)}
              />
              <FilledButton
                variant="outlined"
                color="muted"
                label="取消"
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
              title="打开"
            >
              <span className="CloudDrawings__name">{drawing.name}</span>
              <span className="CloudDrawings__date">
                {inSearch && ws && (
                  <span className="CloudDrawings__tag">
                    {workspaceName(ws.id)}
                  </span>
                )}
                {formatDate(drawing.updatedAt)}
                {drawing.updatedByName && ` · ${drawing.updatedByName}`}
              </span>
            </button>
            <div className="CloudDrawings__actions">
              <a
                className="CloudDrawings__newtab"
                href={drawingPath(drawing.id)}
                target="_blank"
                rel="noopener noreferrer"
                title="在新标签页打开"
              >
                新标签页
              </a>
              {editable && !inSearch && (
                <select
                  className="CloudDrawings__select"
                  aria-label="移动到文件夹"
                  title="移动到文件夹"
                  disabled={busy}
                  value={drawing.collectionId || ""}
                  onChange={(event) =>
                    onMove(drawing, event.target.value || null)
                  }
                >
                  <option value="">未归档</option>
                  {folderRows.map((c) => (
                    <option key={c.id} value={c.id}>
                      {"  ".repeat(c.depth)}
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
              {editable && (
                <FilledButton
                  variant="outlined"
                  color="muted"
                  label="重命名"
                  disabled={busy}
                  onClick={() =>
                    setRenaming({ id: drawing.id, name: drawing.name })
                  }
                />
              )}
              {editable && (
                <FilledButton
                  variant="outlined"
                  color="danger"
                  label="删除"
                  disabled={busy}
                  onClick={() => onDelete(drawing)}
                />
              )}
            </div>
          </>
        )}
      </li>
    );
  };

  return (
    <Dialog onCloseRequest={onClose} title="我的画布" size="wide">
      <div className="CloudDrawings">
        <div className="CloudDrawings__toolbar">
          <select
            className="CloudDrawings__select CloudDrawings__workspace"
            aria-label="空间"
            value={workspace?.id || ""}
            onChange={(event) => selectWorkspace(event.target.value)}
          >
            {workspaces?.map((w) => (
              <option key={w.id} value={w.id}>
                {w.kind === "personal" ? "个人" : `${w.name}（团队）`}
              </option>
            ))}
          </select>
          <FilledButton
            variant="outlined"
            label="新建团队"
            disabled={busy}
            onClick={onNewTeam}
          />
          {workspace?.kind === "team" && (
            <FilledButton
              variant="outlined"
              label={view === "team" ? "返回画布列表" : "团队设置"}
              onClick={() =>
                setView((v) => (v === "team" ? "drawings" : "team"))
              }
            />
          )}
          <div className="CloudDrawings__search">
            <TextField
              type="search"
              placeholder="搜索全部画布"
              value={query}
              onChange={setQuery}
            />
          </div>
        </div>

        {error && <div className="CloudDrawings__error">{error}</div>}

        {view === "team" && workspace?.kind === "team" ? (
          <TeamSettings
            workspace={workspace}
            onChanged={async () => {
              await loadWorkspaces();
            }}
            onLeft={async () => {
              const list = await loadWorkspaces();
              selectWorkspace(list.find((w) => w.kind === "personal")!.id);
            }}
          />
        ) : searching ? (
          <div className="CloudDrawings__main">
            {results === null ? (
              <div className="CloudDrawings__empty">搜索中…</div>
            ) : results.length === 0 ? (
              <div className="CloudDrawings__empty">没有匹配的画布。</div>
            ) : (
              <ul className="CloudDrawings__list">
                {results.map((d) => renderDrawing(d, true))}
              </ul>
            )}
          </div>
        ) : (
          <>
            {currentPanel}
            {canEdit && (
              <div className="CloudDrawings__new">
                <TextField
                  label={`将当前画布另存为新画布，保存到 ${
                    workspace?.kind === "team" ? workspace.name : "个人"
                  }${selectedFolder ? ` / ${selectedFolder.name}` : ""}`}
                  placeholder="名称"
                  value={newName}
                  onChange={setNewName}
                  onKeyDown={(event) => {
                    if (event.key === KEYS.ENTER && !busy) {
                      onSaveAsNew();
                    }
                  }}
                />
                <FilledButton
                  label="保存到云端"
                  disabled={busy}
                  onClick={onSaveAsNew}
                />
              </div>
            )}
            <div className="CloudDrawings__columns">
              <nav className="CloudDrawings__folders" aria-label="文件夹">
                <button
                  type="button"
                  className={folder === "all" ? "is-selected" : ""}
                  onClick={() => setFolder("all")}
                >
                  全部画布
                </button>
                <button
                  type="button"
                  className={folder === "root" ? "is-selected" : ""}
                  onClick={() => setFolder("root")}
                >
                  未归档
                </button>
                {folderRows.map((c) => (
                  <button
                    type="button"
                    key={c.id}
                    className={folder === c.id ? "is-selected" : ""}
                    style={{ paddingLeft: `${0.5 + c.depth}rem` }}
                    onClick={() => setFolder(c.id)}
                    title={c.name}
                  >
                    {c.name}
                    <span className="CloudDrawings__count">
                      {c.drawingCount}
                    </span>
                  </button>
                ))}
                {canEdit && (
                  <div className="CloudDrawings__folderActions">
                    <FilledButton
                      variant="outlined"
                      label="新建文件夹"
                      disabled={busy}
                      onClick={onNewFolder}
                    />
                    {selectedFolder && (
                      <>
                        <FilledButton
                          variant="outlined"
                          color="muted"
                          label="重命名"
                          disabled={busy}
                          onClick={() => onRenameFolder(selectedFolder)}
                        />
                        <select
                          className="CloudDrawings__select"
                          aria-label="将文件夹移动到"
                          title="将文件夹移动到"
                          disabled={busy}
                          value={selectedFolder.parentId || ""}
                          onChange={(event) =>
                            onMoveFolder(
                              selectedFolder,
                              event.target.value || null,
                            )
                          }
                        >
                          <option value="">顶层</option>
                          {folderRows
                            .filter(
                              (c) =>
                                !descendantsOf(
                                  collections,
                                  selectedFolder.id,
                                ).has(c.id),
                            )
                            .map((c) => (
                              <option key={c.id} value={c.id}>
                                {"  ".repeat(c.depth)}
                                {c.name}
                              </option>
                            ))}
                        </select>
                        <FilledButton
                          variant="outlined"
                          color="danger"
                          label="删除文件夹"
                          disabled={busy}
                          onClick={() => onDeleteFolder(selectedFolder)}
                        />
                      </>
                    )}
                  </div>
                )}
              </nav>
              <div className="CloudDrawings__main">
                {drawings === null ? (
                  !error && <div className="CloudDrawings__empty">加载中…</div>
                ) : drawings.length === 0 ? (
                  <div className="CloudDrawings__empty">这里还没有画布。</div>
                ) : (
                  <ul className="CloudDrawings__list">
                    {drawings.map((d) => renderDrawing(d, false))}
                  </ul>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
};
