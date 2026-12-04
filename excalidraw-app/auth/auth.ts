// Sign-in with sola.day, through the self-hosted excalidraw-server (it runs
// the OAuth flow and keeps the session in an HttpOnly cookie on its host).
import { atom, appJotaiStore } from "../app-jotai";
import { API_URL, ApiError, apiFetch } from "../data/api";

export type AuthUser = {
  id: string;
  name: string;
  avatarUrl: string | null;
};

export type AuthState =
  | { status: "loading" }
  | { status: "signedOut" }
  | { status: "signedIn"; user: AuthUser };

export const authStateAtom = atom<AuthState>({ status: "loading" });

/** where the app was (incl. its hash, e.g. a room key) before signing in */
const RETURN_URL_KEY = "excalidraw-auth-return-url";

export const fetchCurrentUser = async (): Promise<AuthState> => {
  try {
    const response = await apiFetch("/api/me");
    const { user } = (await response.json()) as { user: AuthUser };
    const state: AuthState = { status: "signedIn", user };
    appJotaiStore.set(authStateAtom, state);
    return state;
  } catch (error: any) {
    if (!(error instanceof ApiError && error.status === 401)) {
      console.warn("Failed to fetch the current user", error);
    }
    const state: AuthState = { status: "signedOut" };
    appJotaiStore.set(authStateAtom, state);
    return state;
  }
};

export const signIn = () => {
  try {
    localStorage.setItem(
      RETURN_URL_KEY,
      JSON.stringify({ url: window.location.href, at: Date.now() }),
    );
  } catch {}
  // the hash (room keys...) never goes to the server: we come back to the
  // bare origin and restore the saved url from localStorage
  window.location.href = `${API_URL}/auth/sola/login?return_to=${encodeURIComponent(
    `${window.location.origin}/`,
  )}`;
};

export const signOut = async () => {
  try {
    await apiFetch("/auth/logout", { method: "POST" });
  } catch (error: any) {
    console.warn("Sign-out failed", error);
  }
  appJotaiStore.set(authStateAtom, { status: "signedOut" });
};

const RETURN_URL_MAX_AGE_MS = 15 * 60 * 1000;

/**
 * Call once at startup, before the scene is initialized from the url: puts
 * back the url (incl. its hash) the user signed in from. Uses replaceState,
 * so no navigation and no hashchange event.
 */
export const restoreUrlAfterSignIn = () => {
  let saved: { url?: string; at?: number } | null = null;
  try {
    const raw = localStorage.getItem(RETURN_URL_KEY);
    localStorage.removeItem(RETURN_URL_KEY);
    saved = raw ? JSON.parse(raw) : null;
  } catch {}
  if (
    !saved?.url ||
    !saved.at ||
    Date.now() - saved.at > RETURN_URL_MAX_AGE_MS ||
    // only when we landed on the bare origin, as the sign-in flow does
    window.location.href !== `${window.location.origin}/` ||
    !saved.url.startsWith(`${window.location.origin}/`)
  ) {
    return;
  }
  window.history.replaceState(null, "", saved.url);
};
