// Base URL of the self-hosted excalidraw-server (collab persistence, files,
// share links, auth, cloud drawings). No trailing slash.
export const API_URL = (import.meta.env.VITE_APP_API_URL || "").replace(
  /\/+$/,
  "",
);

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export const apiFetch = async (path: string, init: RequestInit = {}) => {
  const response = await fetch(`${API_URL}${path}`, {
    credentials: "include",
    ...init,
  });
  if (!response.ok) {
    let code = "http_error";
    let message = `HTTP ${response.status}`;
    try {
      const json = await response.clone().json();
      code = json.error || code;
      message = json.message || message;
    } catch {}
    throw new ApiError(response.status, code, message);
  }
  return response;
};
