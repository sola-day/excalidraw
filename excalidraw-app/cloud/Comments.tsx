// Comments on the open cloud drawing: a sidebar tab with threads, and pins
// on the canvas for comments placed at a point.
import {
  sceneCoordsToViewportCoords,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { useUIAppState } from "@excalidraw/excalidraw/context/ui-appState";
import { useCallback, useEffect, useReducer, useState } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import { atom, appJotaiStore, useAtom, useAtomValue } from "../app-jotai";
import { authStateAtom, signIn } from "../auth/auth";

import {
  addComment,
  atLeast,
  deleteComment,
  listComments,
  updateComment,
} from "./cloudApi";
import { currentCloudDrawingAtom } from "./cloudState";

import "./Comments.scss";

import type { Comment } from "./cloudApi";

export const COMMENTS_TAB = "comments";
const POLL_MS = 15_000;

const commentsAtom = atom<{ drawingId: string; comments: Comment[] } | null>(
  null,
);
const activeThreadAtom = atom<string | null>(null);
/** waiting for a click on the canvas to place a new comment */
const placingAtom = atom(false);
const pendingPinAtom = atom<{ x: number; y: number } | null>(null);

const useCommentsTabOpen = () => {
  const { openSidebar } = useUIAppState();
  return openSidebar?.name === "default" && openSidebar.tab === COMMENTS_TAB;
};

const formatTime = (iso: string) => {
  const date = new Date(iso);
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) {
    return "just now";
  }
  if (diff < 3_600_000) {
    return `${Math.floor(diff / 60_000)} min ago`;
  }
  if (diff < 86_400_000) {
    return `${Math.floor(diff / 3_600_000)} h ago`;
  }
  return date.toLocaleDateString();
};

const loadComments = async (drawingId: string) => {
  const comments = await listComments(drawingId);
  if (appJotaiStore.get(currentCloudDrawingAtom)?.id === drawingId) {
    appJotaiStore.set(commentsAtom, { drawingId, comments });
  }
};

// -----------------------------------------------------------------------------
// sidebar panel
// -----------------------------------------------------------------------------

export const CommentsPanel = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
}) => {
  const authState = useAtomValue(authStateAtom);
  const drawing = useAtomValue(currentCloudDrawingAtom);
  const data = useAtomValue(commentsAtom);
  const [activeThread, setActiveThread] = useAtom(activeThreadAtom);
  const [placing, setPlacing] = useAtom(placingAtom);
  const [pendingPin, setPendingPin] = useAtom(pendingPinAtom);
  const [body, setBody] = useState("");
  const [replyTo, setReplyTo] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const [showResolved, setShowResolved] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const drawingId = drawing?.id ?? null;
  const comments = data?.drawingId === drawingId ? data.comments : null;

  const refresh = useCallback(async () => {
    if (!drawingId) {
      return;
    }
    try {
      await loadComments(drawingId);
      setError("");
    } catch (error: any) {
      setError(error.message || "Could not load comments");
    }
  }, [drawingId]);

  useEffect(() => {
    if (authState.status !== "signedIn" || !drawingId) {
      return;
    }
    refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        refresh();
      }
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [authState.status, drawingId, refresh]);

  // scroll the selected thread into view (e.g. after clicking its pin)
  useEffect(() => {
    if (activeThread) {
      document
        .getElementById(`comment-${activeThread}`)
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [activeThread]);

  if (authState.status !== "signedIn") {
    return (
      <div className="CommentsPanel CommentsPanel--empty">
        <p>Sign in to comment on drawings saved in My drawings.</p>
        <FilledButton label="Sign in with Sola" onClick={signIn} />
      </div>
    );
  }
  if (!drawing) {
    return (
      <div className="CommentsPanel CommentsPanel--empty">
        <p>
          Comments belong to drawings saved in My drawings. Open or save one to
          comment on it.
        </p>
      </div>
    );
  }

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
      await refresh();
    } catch (error: any) {
      setError(error.message || "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const myId = authState.user.id;
  const canModerate = atLeast(drawing.role, "editor");
  const roots = (comments || []).filter((c) => !c.parentId);
  const visibleRoots = roots.filter((c) => showResolved || !c.resolved);
  const repliesOf = (id: string) =>
    (comments || []).filter((c) => c.parentId === id);
  const resolvedCount = roots.filter((c) => c.resolved).length;

  const showOnCanvas = (c: Comment) => {
    if (c.x === null || c.y === null) {
      return;
    }
    const { zoom } = excalidrawAPI.getAppState();
    const half = 200 / zoom.value;
    excalidrawAPI.setViewport({
      target: [c.x - half, c.y - half, c.x + half, c.y + half],
      fit: "none",
      animation: true,
    });
  };

  const renderComment = (c: Comment) => (
    <div className="CommentsPanel__comment" key={c.id}>
      <div className="CommentsPanel__meta">
        {c.avatarUrl && (
          <img src={c.avatarUrl} alt="" referrerPolicy="no-referrer" />
        )}
        <strong>{c.userName || "Someone"}</strong>
        <span title={new Date(c.createdAt).toLocaleString()}>
          {formatTime(c.createdAt)}
        </span>
      </div>
      <div className="CommentsPanel__body">{c.body}</div>
      {c.userId === myId && (
        <div className="CommentsPanel__actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (window.confirm("Delete this comment?")) {
                run(() => deleteComment(c.id));
              }
            }}
          >
            Delete
          </button>
        </div>
      )}
    </div>
  );

  return (
    <div className="CommentsPanel">
      <div className="CommentsPanel__new">
        <textarea
          placeholder="Add a comment"
          value={body}
          rows={3}
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              body.trim()
            ) {
              event.preventDefault();
              (event.target as HTMLTextAreaElement).form?.requestSubmit();
            }
          }}
        />
        <div className="CommentsPanel__row">
          {pendingPin ? (
            <button
              type="button"
              className="CommentsPanel__chip"
              onClick={() => setPendingPin(null)}
              title="Remove the pin"
            >
              Pinned to canvas ✕
            </button>
          ) : (
            <button
              type="button"
              className="CommentsPanel__chip"
              onClick={() => setPlacing(!placing)}
            >
              {placing ? "Click the canvas… (Esc)" : "Pin to canvas"}
            </button>
          )}
          <FilledButton
            label="Comment"
            disabled={busy || !body.trim()}
            onClick={() =>
              run(async () => {
                const created = await addComment(drawing.id, {
                  body: body.trim(),
                  ...(pendingPin || {}),
                });
                setBody("");
                setPendingPin(null);
                setActiveThread(created.id);
              })
            }
          />
        </div>
      </div>

      {error && <div className="CommentsPanel__error">{error}</div>}

      {resolvedCount > 0 && (
        <label className="CommentsPanel__toggle">
          <input
            type="checkbox"
            checked={showResolved}
            onChange={(event) => setShowResolved(event.target.checked)}
          />
          Show resolved ({resolvedCount})
        </label>
      )}

      {comments === null ? (
        <div className="CommentsPanel__hint">Loading…</div>
      ) : visibleRoots.length === 0 ? (
        <div className="CommentsPanel__hint">No comments yet.</div>
      ) : (
        <ul className="CommentsPanel__threads">
          {visibleRoots.map((thread) => (
            <li
              key={thread.id}
              id={`comment-${thread.id}`}
              className={[
                "CommentsPanel__thread",
                thread.resolved ? "is-resolved" : "",
                thread.id === activeThread ? "is-active" : "",
              ].join(" ")}
              onClick={() => setActiveThread(thread.id)}
            >
              {thread.x !== null && (
                <button
                  type="button"
                  className="CommentsPanel__pinLink"
                  title="Show on canvas"
                  onClick={() => showOnCanvas(thread)}
                >
                  {roots.indexOf(thread) + 1}
                </button>
              )}
              {renderComment(thread)}
              {repliesOf(thread.id).map((r) => (
                <div className="CommentsPanel__reply" key={r.id}>
                  {renderComment(r)}
                </div>
              ))}
              <div className="CommentsPanel__actions">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setReplyTo(replyTo === thread.id ? null : thread.id);
                    setReply("");
                  }}
                >
                  Reply
                </button>
                {(thread.userId === myId || canModerate) && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      run(() =>
                        updateComment(thread.id, {
                          resolved: !thread.resolved,
                        }),
                      )
                    }
                  >
                    {thread.resolved ? "Reopen" : "Resolve"}
                  </button>
                )}
              </div>
              {replyTo === thread.id && (
                <div className="CommentsPanel__new">
                  <textarea
                    autoFocus
                    placeholder="Reply"
                    value={reply}
                    rows={2}
                    onChange={(event) => setReply(event.target.value)}
                    onKeyDown={(event) => event.stopPropagation()}
                  />
                  <div className="CommentsPanel__row">
                    <FilledButton
                      label="Reply"
                      disabled={busy || !reply.trim()}
                      onClick={() =>
                        run(async () => {
                          await addComment(drawing.id, {
                            body: reply.trim(),
                            parentId: thread.id,
                          });
                          setReply("");
                          setReplyTo(null);
                        })
                      }
                    />
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

// -----------------------------------------------------------------------------
// canvas pins
// -----------------------------------------------------------------------------

/** Pins of placed comments, shown while the comments tab is open. */
export const CommentPins = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
}) => {
  const tabOpen = useCommentsTabOpen();
  const drawing = useAtomValue(currentCloudDrawingAtom);
  const data = useAtomValue(commentsAtom);
  const [activeThread, setActiveThread] = useAtom(activeThreadAtom);
  const [placing, setPlacing] = useAtom(placingAtom);
  const [pendingPin, setPendingPin] = useAtom(pendingPinAtom);
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  const visible = tabOpen && !!drawing;

  // follow pans and zooms
  useEffect(() => {
    if (!visible) {
      return;
    }
    const offScroll = excalidrawAPI.onScrollChange(() => rerender());
    window.addEventListener("resize", rerender);
    return () => {
      offScroll();
      window.removeEventListener("resize", rerender);
    };
  }, [visible, excalidrawAPI]);

  useEffect(() => {
    if (!placing) {
      return;
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setPlacing(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [placing, setPlacing]);

  // leaving the tab or the drawing cancels a pending placement
  useEffect(() => {
    if (!visible) {
      setPlacing(false);
      setPendingPin(null);
    }
  }, [visible, setPlacing, setPendingPin]);

  if (!visible) {
    return null;
  }

  const appState = excalidrawAPI.getAppState();
  const roots =
    data?.drawingId === drawing.id
      ? data.comments.filter((c) => !c.parentId)
      : [];
  const toViewport = (x: number, y: number) =>
    sceneCoordsToViewportCoords({ sceneX: x, sceneY: y }, appState);

  return (
    <>
      {roots.map((c, index) =>
        c.x === null || c.y === null || c.resolved ? null : (
          <button
            type="button"
            key={c.id}
            className={`CommentPin${c.id === activeThread ? " is-active" : ""}`}
            style={{
              left: toViewport(c.x, c.y).x,
              top: toViewport(c.x, c.y).y,
            }}
            title={`${c.userName || "Someone"}: ${c.body}`}
            onClick={() => setActiveThread(c.id)}
          >
            {index + 1}
          </button>
        ),
      )}
      {pendingPin && (
        <div
          className="CommentPin is-pending"
          style={{
            left: toViewport(pendingPin.x, pendingPin.y).x,
            top: toViewport(pendingPin.x, pendingPin.y).y,
          }}
        >
          +
        </div>
      )}
      {placing && (
        <div
          className="CommentPin__placer"
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const { x, y } = viewportCoordsToSceneCoords(
              { clientX: event.clientX, clientY: event.clientY },
              excalidrawAPI.getAppState(),
            );
            setPendingPin({ x, y });
            setPlacing(false);
          }}
        >
          <span>Click where the comment belongs · Esc to cancel</span>
        </div>
      )}
    </>
  );
};
