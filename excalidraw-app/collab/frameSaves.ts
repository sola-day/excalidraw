import {
  isInitializedImageElement,
  getSceneVersion,
  newElementWith,
} from "@excalidraw/element";
import {
  decryptData,
  encryptData,
} from "@excalidraw/excalidraw/data/encryption";
import { createStore, del, entries, set, promisifyRequest } from "idb-keyval";

import type {
  ExcalidrawElement,
  OrderedExcalidrawElement as Element,
} from "@excalidraw/element/types";
import type { BinaryFileData } from "@excalidraw/excalidraw/types";

import { CaptureUpdateAction } from "@excalidraw/excalidraw";
import { atom, appJotaiStore } from "../app-jotai";
import { apiFetch, ApiError } from "../data/api";
import { encodeParts, decodeScene } from "../data/sceneParts";
import { fetchStoredScene } from "../data/storage";

import { legacyImages, markRecoveredImages } from "./legacyRoom";
import { roomKeyHeaders, roomAccessAtom } from "./roomAccess";

import type Portal from "./Portal";

export const frameMode = (id: string | null) =>
  !!id &&
  import.meta.env.VITE_APP_FRAME_SAVES === "true" &&
  import.meta.env.VITE_APP_EVENT_ROOM?.split(",")[0] === id;

export const frameStatus = atom("");
type Draft = {
  recovery?: boolean;
  fields?: string[];
  archived?: boolean;
  before?: Element;
  element: Element;
  file?: BinaryFileData;
  rev: number;
  token: string;
};
export const localHistory = atom<Draft[]>([]);
export const historyOpen = atom(false);
type Local = Awaited<ReturnType<typeof encryptData>>;
const frameId = (e: Element) => (e.type === "frame" ? e.id : e.frameId);
export const byFrame = (changes: Draft[]) => {
  const groups = new Map<string | null, Draft[]>();
  for (const change of changes) {
    const id = frameId(change.element);
    const list = groups.get(id) || [];
    list.push(change);
    groups.set(id, list);
  }
  return groups;
};

// Replay only properties actually changed by this editor. Old drafts have
// no operation mask, so only replay their unambiguous, disjoint changes.
const metadata = new Set(["id", "type", "version", "versionNonce", "updated"]);
const structural = new Set([
  "frameId",
  "groupIds",
  "boundElements",
  "containerId",
  "startBinding",
  "endBinding",
  "fileId",
  "isDeleted",
  "index",
  "status",
]);
function rebase(d: Draft, local: Element, remote: Element, live: boolean) {
  const before = d.before;
  if (
    !before ||
    d.recovery !== false ||
    before.id !== local.id ||
    before.isDeleted ||
    local.isDeleted ||
    remote.isDeleted ||
    before.type !== local.type ||
    remote.type !== local.type ||
    (before.frameId ?? null) !== (remote.frameId ?? null)
  )
    return;
  const keys = Object.keys({ ...before, ...local }) as (keyof Element)[];
  const changed = (a: Element, b: Element, k: keyof Element) =>
    JSON.stringify(a[k]) !== JSON.stringify(b[k]);
  const fields = keys.filter(
    (k) =>
      !metadata.has(k) &&
      (d.fields ? d.fields.includes(k) : changed(before, local, k)),
  );
  if (!fields.length || fields.some((k) => structural.has(k))) return;
  const overlap = fields.some(
    (k) => changed(before, remote, k) && changed(local, remote, k),
  );
  if (overlap && !(live && d.fields)) return;
  const patch = Object.fromEntries(fields.map((k) => [k, local[k]]));
  return {
    element: newElementWith(remote, {
      ...patch,
      version: Math.max(local.version, remote.version) + 1,
    }),
    overlap,
  };
}

export class FrameSaves {
  private live = new WeakSet<Draft>();
  private dirty = new Map<string, Draft>();
  private revisions = new Map<string, number>();
  private writes = Promise.resolve();
  private timer?: number;
  private recovering = false;
  private running?: Promise<boolean>;
  private closed = false;
  private store;
  private base = 0;
  private localFailed = false;
  private unreadable = false;
  private acknowledged = false;
  private baseline = new Map<string, Element>();
  private conflicts = new Map<string, Draft>();
  private api;
  constructor(
    private portal: Portal,
    private room: string,
    private key: string,
  ) {
    this.api = portal.collab.excalidrawAPI;
    this.store = createStore("wildmaker-drafts-" + room, "changes");
  }

  hasDraft(id: string) {
    return (
      this.dirty.has(id) ||
      [...this.conflicts.values()].some((d) => d.element.id === id)
    );
  }

  private get personal() {
    // Only the current format explicitly marks personal edits. Pre-upgrade
    // drafts may be other editors' repairs; retry them outside this indicator.
    return [...this.dirty.values()].filter((d) => d.recovery === false);
  }

  get pending() {
    return this.personal.length > 0 || this.unreadable;
  }

  // Never ask editors to resolve another device's stale draft. Conflicting
  // records stay encrypted in IndexedDB and are excluded from normal retry.
  private publishHistory() {
    if (!this.closed)
      appJotaiStore.set(
        localHistory,
        [
          ...this.conflicts.values(),
          ...[...this.dirty.values()].filter((d) => d.recovery === undefined),
        ]
          .filter((d) => !d.recovery)
          .sort((a, b) => b.element.updated - a.element.updated),
      );
  }

  private archive(d: Draft) {
    this.conflicts.set(d.token, d);
    this.dirty.delete(d.element.id);
    this.publishHistory();
  }

  private status(message: string) {
    if (!this.closed) {
      appJotaiStore.set(
        frameStatus,
        this.unreadable
          ? "有本地副本未恢复，请勿清缓存"
          : this.localFailed && this.personal.length
          ? "本地备份失败，请勿刷新"
          : message,
      );
    }
  }

  private persist(draft: Draft, previous?: Draft) {
    // Serialize replacement and acknowledgement, never remove a newer edit.
    this.writes = this.writes
      .then(async () => {
        const encrypted = await encryptData(this.key, JSON.stringify(draft));
        if (!previous || previous.token === draft.token) {
          await set(draft.token, encrypted, this.store);
          return;
        }
        // A reload must see either the old draft or its replacement, never
        // two competing copies of the same edit.
        await this.store("readwrite", (store) => {
          store.put(encrypted, draft.token);
          store.delete(previous.token);
          return promisifyRequest(store.transaction);
        });
      })
      .catch(() => {
        if (!draft.recovery && this.dirty.get(draft.element.id) === draft) {
          this.localFailed = true;
          this.status("");
        }
      });
  }

  recover(elements: Element[]) {
    this.record(
      elements.filter((e) => !this.hasDraft(e.id)),
      true,
    );
  }

  record(
    elements: Element[],
    recovery = false,
    edits?: Record<string, { inserted: object; deleted: object }>,
  ) {
    if (
      this.closed ||
      !elements.length ||
      !this.base ||
      this.api.getAppState().viewModeEnabled
    ) {
      return;
    }
    for (const element of elements) {
      const previous = this.dirty.get(element.id);
      const edit = edits?.[element.id];
      const fields = edit
        ? [
            ...new Set([
              ...(previous?.fields ?? []),
              ...Object.keys(edit.inserted),
              ...Object.keys(edit.deleted),
            ]),
          ]
        : undefined;
      const draft = {
        fields,
        recovery,
        before: previous?.before ?? this.baseline.get(element.id),
        element: structuredClone(element),
        file:
          isInitializedImageElement(element) && !element.isDeleted
            ? this.api.getFiles()[element.fileId]
            : undefined,
        token: crypto.randomUUID(),
        rev: previous?.rev ?? this.revisions.get(element.id) ?? this.base,
      };
      if (!recovery) this.live.add(draft);
      this.dirty.set(element.id, draft);
      if (previous && previous.recovery === undefined) this.publishHistory();
      this.persist(draft, previous);
    }
    if (!recovery) {
      this.acknowledged = false;
      this.status("待上传");
    }
    this.schedule(1200);
  }

  private schedule(delay: number) {
    if (this.timer !== undefined || this.closed) {
      return;
    }
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      void this.flush(false);
    }, delay);
  }

  // After the room key has been verified by the API, recover cached files
  // referenced by the old cloud scene. No unrelated local canvas is loaded.
  async migrateImages(elements: readonly ExcalidrawElement[]) {
    const access = appJotaiStore.get(roomAccessAtom);
    if (this.closed || access?.roomId !== this.room || !access.canEdit) {
      return [];
    }
    const files = await legacyImages(elements).catch(() => []);
    if (this.closed || !files.length) {
      return [];
    }
    const recovered = markRecoveredImages(
      this.api.getSceneElementsIncludingDeleted(),
      files,
    ).filter((e) => !this.dirty.has(e.id));
    if (recovered.length) {
      this.api.addFiles(files);
      this.recover(recovered);
    }
    return recovered;
  }

  async restore(
    elements: Element[],
    rev: number,
    parts: Record<string, { rev: number }> = {},
  ) {
    if (!Number.isSafeInteger(rev) || rev < 1) {
      throw new Error("Missing scene revision");
    }
    this.base = rev;
    const map = new Map(elements.map((e) => [e.id, e]));
    this.baseline = new Map(elements.map((e) => [e.id, structuredClone(e)]));
    const files: BinaryFileData[] = [];
    try {
      for (const [token, block] of await entries<string, Local>(this.store)) {
        try {
          const data = await decryptData(
            block.iv,
            block.encryptedBuffer,
            this.key,
          );
          const draft: Draft = JSON.parse(new TextDecoder().decode(data));
          if (this.closed) {
            return elements;
          }
          if (
            draft.token !== token ||
            !Number.isSafeInteger(draft.rev) ||
            draft.rev < 1 ||
            !draft.element?.id
          ) {
            throw new Error("Invalid local draft");
          }
          if (draft.archived) {
            this.conflicts.set(token, draft);
            continue;
          }
          const el = draft.element;
          const remote = map.get(el.id);
          if (
            remote &&
            remote.versionNonce === el.versionNonce &&
            remote.version === el.version
          ) {
            await del(token, this.store);
            continue;
          }
          if (
            this.dirty.has(el.id) ||
            (remote && remote.version >= el.version) ||
            parts[el.id]?.rev > draft.rev
          ) {
            const merged =
              draft.recovery === false &&
              draft.before &&
              remote &&
              !this.dirty.has(el.id) &&
              rebase(draft, el, remote, false)?.element;
            if (merged) {
              const next = {
                ...draft,
                token: crypto.randomUUID(),
                before: remote,
                element: merged,
                rev,
              };
              this.persist(next, draft);
              this.dirty.set(el.id, next);
              map.set(el.id, merged);
              if (draft.file) files.push(draft.file);
              continue;
            }
            this.conflicts.set(token, draft);
            continue;
          }
          // The previous client did not distinguish repairs from edits. Never
          // attach its missing images to the current user's save transaction.
          if (
            draft.recovery === undefined &&
            isInitializedImageElement(el) &&
            !el.isDeleted &&
            el.status !== "saved" &&
            !draft.file
          ) {
            this.conflicts.set(token, draft);
            continue;
          }
          map.set(el.id, el);
          this.dirty.set(el.id, draft);
          if (draft.file) {
            files.push(draft.file);
          }
        } catch {
          // Retain unreadable records and continue with independent drafts.
          this.unreadable = true;
        }
      }
      if (files.length && !this.closed) {
        this.api.addFiles(files);
      }
    } catch {
      this.unreadable = true;
    }
    this.publishHistory();
    if (this.unreadable) {
      this.status("");
    }
    if (this.pending) {
      this.status(this.personal.length ? "已恢复，待上传" : "");
    }
    if (this.dirty.size) this.schedule(2000);
    return [...map.values()];
  }

  // A failed download is cached by FileManager. Explicitly read and decrypt
  // the file again before trusting its status, even if it is already tracked.
  async recheckImages(elements: readonly ExcalidrawElement[]) {
    const ids = elements.flatMap((e) =>
      isInitializedImageElement(e) && !e.isDeleted && e.status === "error"
        ? [e.fileId]
        : [],
    );
    if (this.closed || !ids.length) return;
    const result = await this.portal.collab.fileManager
      .getFiles([...new Set(ids)])
      .catch(() => null);
    if (this.closed || !result?.loadedFiles.length) return;
    const verified = new Set(result.loadedFiles.map((f) => f.id));
    this.api.addFiles(result.loadedFiles);
    const current = this.api.getSceneElementsIncludingDeleted();
    const next = current.map((e) =>
      isInitializedImageElement(e) &&
      !e.isDeleted &&
      e.status === "error" &&
      verified.has(e.fileId)
        ? newElementWith(e, { status: "saved" })
        : e,
    );
    if (next.some((e, i) => e !== current[i]))
      this.api.updateScene({
        elements: next,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
  }

  private async send(group: Draft[], canRetry = true): Promise<boolean> {
    await this.recheckImages(group.map((d) => d.element));
    if (this.closed) return false;
    const ids = new Set(group.map((d) => d.element.id));
    if (
      group.some(
        (d) =>
          isInitializedImageElement(d.element) &&
          !d.element.isDeleted &&
          d.element.status !== "saved",
      )
    ) {
      await this.portal.uploadFiles(ids, group[0].recovery !== false);
      // An upload may have repaired a missing file without clearing "error".
      const remaining = this.api
        .getSceneElementsIncludingDeleted()
        .filter(
          (e) =>
            ids.has(e.id) &&
            isInitializedImageElement(e) &&
            this.api.getFiles()[e.fileId],
        );
      await this.recheckImages(remaining);
    }
    if (
      this.closed ||
      !this.portal.isOpen() ||
      this.api.getAppState().viewModeEnabled
    ) {
      return false;
    }
    const now = new Map(
      this.api.getSceneElementsIncludingDeleted().map((e) => [e.id, e]),
    );
    const elements = group.map((d) => {
      const e = d.element;
      const current = now.get(e.id);
      return isInitializedImageElement(e) &&
        current &&
        isInitializedImageElement(current) &&
        current.fileId === e.fileId &&
        current.status === "saved" &&
        !e.isDeleted &&
        this.dirty.get(e.id) === d
        ? current
        : e;
    });
    if (
      elements.some(
        (e) =>
          !e.isDeleted && isInitializedImageElement(e) && e.status !== "saved",
      )
    ) {
      return false;
    }
    const parts = await encodeParts(elements, this.key);
    const seen = Object.fromEntries(group.map((d) => [d.element.id, d.rev]));
    if (this.closed) {
      return false;
    }
    let rev: number;
    try {
      const response = await apiFetch(
        `/api/rooms/${encodeURIComponent(this.room)}/parts`,
        {
          method: "PUT",
          signal: AbortSignal.timeout(30000),
          headers: { "Content-Type": "application/json", ...roomKeyHeaders() },
          body: JSON.stringify({
            rev: this.base,
            seen,
            parts,
            sceneVersion: getSceneVersion([...now.values()]),
          }),
        },
      );
      rev = (await response.json()).rev;
      if (
        !Number.isSafeInteger(rev) ||
        rev <= this.base ||
        group.some((d) => rev <= d.rev)
      ) {
        return false;
      }
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409) {
        throw error;
      }
      // A previous acknowledgement may have been lost. Compare the actual encrypted snapshot.
      const stored = await fetchStoredScene(this.room);
      if (
        !stored ||
        this.closed ||
        !Number.isSafeInteger(stored.rev) ||
        stored.rev < this.base
      ) {
        return false;
      }
      const latest = new Map(
        (await decodeScene(stored, this.key)).map((e) => [e.id, e]),
      );
      // Never replace the visible local edit until its backup is durable.
      await this.writes;
      if (this.closed) return false;
      // A failed atomic write may contain a mixture of changes that
      // already landed, real conflicts and unrelated edits. Retry only the last.
      const updates = new Map<string, Element>();

      const retry: Draft[] = [];
      group = group.filter((d, index) => {
        const e = elements[index];
        const remote = latest.get(e.id);
        if (
          remote &&
          remote.versionNonce === e.versionNonce &&
          remote.version === e.version
        ) {
          return true;
        }
        const changedAt =
          stored.parts?.[e.id]?.rev ?? stored.frameBase ?? stored.rev;
        if (changedAt > d.rev && this.dirty.get(e.id) === d) {
          if (!remote || (this.localFailed && !d.recovery)) return false;
          this.baseline.set(e.id, structuredClone(remote));
          this.revisions.set(e.id, stored.rev);
          const result = rebase(d, e, remote, this.live.has(d));
          const merged = result?.element;
          if (merged) {
            if (result.overlap) {
              const copy: Draft = {
                element: remote,
                archived: true,
                token: crypto.randomUUID(),
                rev: stored.rev,
              };
              this.conflicts.set(copy.token, copy);
              this.persist(copy);
              this.publishHistory();
            }
            const replacement = {
              ...d,
              token: crypto.randomUUID(),
              before: remote,
              element: merged,
              rev: stored.rev,
            };
            // A second collision gets another read, not a blind overwrite.
            this.dirty.set(e.id, replacement);
            retry.push(replacement);
            this.persist(replacement, d);
            updates.set(e.id, merged);
            return false;
          }
          updates.set(e.id, remote);
          this.archive(d);
        }
        return false;
      });
      if (updates.size && !this.closed) {
        this.api.updateScene({
          elements: this.api
            .getSceneElementsIncludingDeleted()
            .map((e) => updates.get(e.id) ?? e),
          captureUpdate: CaptureUpdateAction.NEVER,
        });
      }
      if (canRetry && retry.length === elements.length) {
        await this.writes;
        if (
          retry.every((d) => this.dirty.get(d.element.id) === d) &&
          !this.closed &&
          !this.localFailed
        )
          return this.send(retry, false);
        return false;
      }
      if (
        !group.length ||
        !Number.isSafeInteger(stored.rev) ||
        stored.rev < this.base
      ) {
        return false;
      }
      rev = stored.rev;
    }
    for (const d of group) {
      this.revisions.set(d.element.id, rev);
      this.baseline.set(d.element.id, d.element);
      const newer = this.dirty.get(d.element.id);
      if (newer === d) {
        this.dirty.delete(d.element.id);
        this.writes = this.writes
          .then(() => del(d.token, this.store))
          .catch(() => {
            if (d.recovery === false) this.localFailed = true;
          });
      } else if (newer) {
        newer.rev = rev;
        newer.before = d.element;
        this.persist(newer);
      }
    }
    return group.length === elements.length;
  }

  // Background repairs must never hold up a personal acknowledgement, even in the same frame.
  private flushRecovery() {
    if (this.recovering || this.closed) return;
    const repairs = [...this.dirty.values()].filter(
      (d) => d.recovery !== false,
    );
    if (!repairs.length) return;
    this.recovering = true;
    void Promise.all(
      [...byFrame(repairs).values()].map((group) =>
        this.send(group).catch(() => false),
      ),
    ).finally(() => {
      this.recovering = false;
      this.publishHistory();
      if (
        !this.closed &&
        [...this.dirty.values()].some((d) => d.recovery !== false)
      )
        this.schedule(5000);
    });
  }

  flush(manual = true): Promise<boolean> {
    if (this.running) {
      return this.running;
    }
    window.clearTimeout(this.timer);
    this.timer = undefined;
    this.flushRecovery();
    if (!this.personal.length) {
      if (manual && !this.acknowledged) {
        this.status("本次没有待上传的修改");
      }
      return Promise.resolve(!this.pending && !this.unreadable);
    }
    this.status("保存中…");
    const batch = this.personal;
    const groups = byFrame(batch);
    this.running = Promise.all(
      [...groups.values()].map((group) => this.send(group).catch(() => false)),
    )
      .then((results) => {
        const failed = results.filter((ok) => !ok);
        const archived = batch.some((d) => this.conflicts.has(d.token));
        this.acknowledged =
          !archived && !this.personal.length && !this.unreadable;
        this.status(
          archived
            ? "同一处已有更新，已留本机记录"
            : failed.length && this.personal.length
            ? "尚未保存，正在自动重试"
            : this.personal.length
            ? "待上传"
            : "已保存到云端",
        );
        return this.acknowledged;
      })
      .finally(() => {
        this.running = undefined;
        if (!this.closed && this.personal.length) {
          this.schedule(5000);
        }
      });
    return this.running;
  }

  close() {
    this.closed = true;
    window.clearTimeout(this.timer);

    appJotaiStore.set(historyOpen, false);
    appJotaiStore.set(localHistory, []);
    appJotaiStore.set(frameStatus, "");
  }
}
