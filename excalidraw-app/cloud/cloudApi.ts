// "My drawings": scenes saved to the self-hosted excalidraw-server for the
// signed-in user (see excalidraw-server/API.md).
import { apiFetch } from "../data/api";

export type CloudDrawingMeta = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  size: number;
};

export type CloudDrawing = CloudDrawingMeta & { data: string };

const json = (body: unknown): RequestInit => ({
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const listCloudDrawings = async () => {
  const response = await apiFetch("/api/drawings");
  return ((await response.json()) as { drawings: CloudDrawingMeta[] }).drawings;
};

export const createCloudDrawing = async (name: string, data: string) => {
  const response = await apiFetch("/api/drawings", {
    method: "POST",
    ...json({ name, data }),
  });
  return ((await response.json()) as { drawing: CloudDrawingMeta }).drawing;
};

export const getCloudDrawing = async (id: string) => {
  const response = await apiFetch(`/api/drawings/${encodeURIComponent(id)}`);
  return ((await response.json()) as { drawing: CloudDrawing }).drawing;
};

export const updateCloudDrawing = async (
  id: string,
  update: { name?: string; data?: string },
) => {
  const response = await apiFetch(`/api/drawings/${encodeURIComponent(id)}`, {
    method: "PUT",
    ...json(update),
  });
  return ((await response.json()) as { drawing: CloudDrawingMeta }).drawing;
};

export const deleteCloudDrawing = async (id: string) => {
  await apiFetch(`/api/drawings/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
};
