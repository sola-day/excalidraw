// Client for the cloud features of the self-hosted excalidraw-server
// (contract: excalidraw-server/API.md): drawings, workspaces & teams, folders,
// search, version history, persistent collab rooms and comments.
import { apiFetch } from "../data/api";

export type Role = "owner" | "admin" | "editor" | "viewer";

const RANK: Record<Role, number> = { viewer: 1, editor: 2, admin: 3, owner: 4 };
export const atLeast = (role: Role | null | undefined, min: Role) =>
  !!role && RANK[role] >= RANK[min];

export type CloudDrawingMeta = {
  id: string;
  name: string;
  workspaceId: string;
  collectionId: string | null;
  createdAt: string;
  updatedAt: string;
  updatedByName: string | null;
  size: number;
};

export type CloudDrawing = CloudDrawingMeta & { data: string; role: Role };

export type Workspace = {
  id: string;
  name: string;
  kind: "personal" | "team";
  role: Role;
  memberCount: number;
};

export type Member = {
  userId: string;
  name: string;
  avatarUrl: string | null;
  role: Role;
  joinedAt: string;
};

export type Collection = {
  id: string;
  name: string;
  parentId: string | null;
  drawingCount: number;
};

export type Version = {
  id: string;
  size: number;
  createdAt: string;
  createdByName: string | null;
};

export type Comment = {
  id: string;
  parentId: string | null;
  userId: string | null;
  userName: string | null;
  avatarUrl: string | null;
  x: number | null;
  y: number | null;
  elementId: string | null;
  body: string;
  resolved: boolean;
  createdAt: string;
  updatedAt: string;
};

const enc = encodeURIComponent;

const send = (method: string, body?: unknown): RequestInit =>
  body === undefined
    ? { method }
    : {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      };

const getJSON = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await apiFetch(path, init);
  return response.status === 204 ? (null as T) : response.json();
};

// ---- drawings ---------------------------------------------------------------

export const listCloudDrawings = async (opts: {
  workspaceId?: string | "all";
  collectionId?: string | "root" | null;
  q?: string;
}) => {
  const params = new URLSearchParams();
  if (opts.workspaceId) {
    params.set("workspaceId", opts.workspaceId);
  }
  if (opts.collectionId) {
    params.set("collectionId", opts.collectionId);
  }
  if (opts.q) {
    params.set("q", opts.q);
  }
  return (
    await getJSON<{ drawings: CloudDrawingMeta[] }>(
      `/api/drawings?${params.toString()}`,
    )
  ).drawings;
};

export const createCloudDrawing = async (body: {
  name: string;
  data: string;
  workspaceId?: string;
  collectionId?: string | null;
}) =>
  (
    await getJSON<{ drawing: CloudDrawingMeta }>(
      "/api/drawings",
      send("POST", body),
    )
  ).drawing;

export const getCloudDrawing = async (id: string) =>
  (await getJSON<{ drawing: CloudDrawing }>(`/api/drawings/${enc(id)}`))
    .drawing;

export const updateCloudDrawing = async (
  id: string,
  update: { name?: string; data?: string; collectionId?: string | null },
) =>
  (
    await getJSON<{ drawing: CloudDrawingMeta }>(
      `/api/drawings/${enc(id)}`,
      send("PUT", update),
    )
  ).drawing;

export const deleteCloudDrawing = async (id: string) => {
  await apiFetch(`/api/drawings/${enc(id)}`, { method: "DELETE" });
};

// ---- workspaces ---------------------------------------------------------------

export const listWorkspaces = async () =>
  (await getJSON<{ workspaces: Workspace[] }>("/api/workspaces")).workspaces;

export const createTeam = async (name: string) =>
  (
    await getJSON<{ workspace: Workspace }>(
      "/api/workspaces",
      send("POST", { name }),
    )
  ).workspace;

export const renameTeam = (id: string, name: string) =>
  getJSON(`/api/workspaces/${enc(id)}`, send("PATCH", { name }));

export const deleteTeam = (id: string) =>
  getJSON(`/api/workspaces/${enc(id)}`, send("DELETE"));

export const listMembers = async (workspaceId: string) =>
  (
    await getJSON<{ members: Member[] }>(
      `/api/workspaces/${enc(workspaceId)}/members`,
    )
  ).members;

export const setMemberRole = (
  workspaceId: string,
  userId: string,
  role: Role,
) =>
  getJSON(
    `/api/workspaces/${enc(workspaceId)}/members/${enc(userId)}`,
    send("PATCH", { role }),
  );

export const removeMember = (workspaceId: string, userId: string) =>
  getJSON(
    `/api/workspaces/${enc(workspaceId)}/members/${enc(userId)}`,
    send("DELETE"),
  );

export const createInvite = (workspaceId: string, role: Role) =>
  getJSON<{ url: string; role: Role; expiresInDays: number }>(
    `/api/workspaces/${enc(workspaceId)}/invites`,
    send("POST", { role }),
  );

export const getInvite = (token: string) =>
  getJSON<{ workspaceName: string; role: Role }>(`/api/invites/${enc(token)}`);

export const acceptInvite = (token: string) =>
  getJSON<{ workspaceId: string }>(
    `/api/invites/${enc(token)}/accept`,
    send("POST"),
  );

// ---- folders ------------------------------------------------------------------

export const listCollections = async (workspaceId: string) =>
  (
    await getJSON<{ collections: Collection[] }>(
      `/api/workspaces/${enc(workspaceId)}/collections`,
    )
  ).collections;

export const createCollection = async (
  workspaceId: string,
  name: string,
  parentId: string | null,
) =>
  (
    await getJSON<{ collection: Collection }>(
      `/api/workspaces/${enc(workspaceId)}/collections`,
      send("POST", { name, parentId }),
    )
  ).collection;

export const updateCollection = (
  id: string,
  update: { name?: string; parentId?: string | null },
) => getJSON(`/api/collections/${enc(id)}`, send("PATCH", update));

export const deleteCollection = (id: string) =>
  getJSON(`/api/collections/${enc(id)}`, send("DELETE"));

// ---- versions -----------------------------------------------------------------

export const listVersions = async (drawingId: string) =>
  (
    await getJSON<{ versions: Version[] }>(
      `/api/drawings/${enc(drawingId)}/versions`,
    )
  ).versions;

export const saveVersionNow = (drawingId: string) =>
  getJSON(`/api/drawings/${enc(drawingId)}/versions`, send("POST"));

export const getVersionData = async (drawingId: string, versionId: string) =>
  (
    await getJSON<{ data: string }>(
      `/api/drawings/${enc(drawingId)}/versions/${enc(versionId)}`,
    )
  ).data;

export const restoreVersion = (drawingId: string, versionId: string) =>
  getJSON<{ drawing: CloudDrawingMeta; data: string }>(
    `/api/drawings/${enc(drawingId)}/versions/${enc(versionId)}/restore`,
    send("POST"),
  );

// ---- persistent collaboration -------------------------------------------------

export const getDrawingCollabRoom = (drawingId: string) =>
  getJSON<{ roomId: string; roomKey: string }>(
    `/api/drawings/${enc(drawingId)}/collab`,
    send("POST"),
  );

// ---- comments -----------------------------------------------------------------

export const listComments = async (drawingId: string) =>
  (
    await getJSON<{ comments: Comment[] }>(
      `/api/drawings/${enc(drawingId)}/comments`,
    )
  ).comments;

export const addComment = async (
  drawingId: string,
  body: {
    body: string;
    x?: number;
    y?: number;
    elementId?: string;
    parentId?: string;
  },
) =>
  (
    await getJSON<{ comment: Comment }>(
      `/api/drawings/${enc(drawingId)}/comments`,
      send("POST", body),
    )
  ).comment;

export const updateComment = (
  id: string,
  update: { body?: string; resolved?: boolean },
) => getJSON(`/api/comments/${enc(id)}`, send("PATCH", update));

export const deleteComment = (id: string) =>
  getJSON(`/api/comments/${enc(id)}`, send("DELETE"));

// ---- API tokens (agents / MCP) ------------------------------------------------

export type ApiToken = {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
};

export const listApiTokens = async () =>
  (await getJSON<{ tokens: ApiToken[] }>("/api/tokens")).tokens;

export const createApiToken = async (name: string) =>
  getJSON<{ token: string; apiToken: ApiToken }>(
    "/api/tokens",
    send("POST", { name }),
  );

export const revokeApiToken = async (id: string) =>
  getJSON<null>(`/api/tokens/${enc(id)}`, send("DELETE"));
