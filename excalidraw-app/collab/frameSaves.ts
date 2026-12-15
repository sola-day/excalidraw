import {
  isInitializedImageElement,
  getSceneVersion,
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
  element: Element;
  file?: BinaryFileData;
  rev: number;
  token: string;
};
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

export class FrameSaves {
  private dirty = new Map<string, Draft>();
  private revisions = new Map<string, number>();
  private writes = Promise.resolve();
  private timer?: number;
  private running?: Promise<boolean>;
  private closed = false;
  private store;
  private base = 0;
  private localFailed = false;
  private unreadable = false;
  private acknowledged = false;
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

  get pending() {
    return this.dirty.size > 0 || this.conflicts.size > 0;
  }

  private status(message: string) {
    if (!this.closed) {
      appJotaiStore.set(
        frameStatus,
        this.conflicts.size
          ? "有冲突，下载本地副本"
          : this.unreadable
          ? "有本地副本未恢复，请勿清缓存"
          : this.localFailed && this.dirty.size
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
        this.localFailed = true;
        this.status("");
      });
  }

  record(elements: Element[]) {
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
      const draft = {
        element: structuredClone(element),
        file:
          isInitializedImageElement(element) && !element.isDeleted
            ? this.api.getFiles()[element.fileId]
            : undefined,
        token: crypto.randomUUID(),
        rev: previous?.rev ?? this.revisions.get(element.id) ?? this.base,
      };
      this.dirty.set(element.id, draft);
      this.persist(draft, previous);
    }
    this.acknowledged = false;
    this.status("待上传");
    this.schedule(1200);
  }

  private schedule(delay: number) {
    if (this.timer !== undefined || this.closed) {
      return;
    }
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      void this.flush();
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
      this.record(recovered);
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
    if (this.unreadable) {
      this.status("");
    }
    if (this.pending) {
      this.status("已恢复，待上传");
      this.schedule(2000);
    }
    return [...map.values()];
  }

  private async send(group: Draft[]) {
    const ids = new Set(group.map((d) => d.element.id));
    if (
      group.some(
        (d) =>
          isInitializedImageElement(d.element) &&
          !d.element.isDeleted &&
          d.element.status !== "saved",
      )
    ) {
      await this.portal.uploadFiles(ids);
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
      if (!stored) {
        return false;
      }
      const latest = new Map(
        (await decodeScene(stored, this.key)).map((e) => [e.id, e]),
      );
      // A failed atomic write may contain a mixture of changes that
      // already landed, real conflicts and unrelated edits. Retry only the last.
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
          this.conflicts.set(d.token, d);
          this.dirty.delete(e.id);
        }
        return false;
      });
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
      const newer = this.dirty.get(d.element.id);
      if (newer === d) {
        this.dirty.delete(d.element.id);
        this.writes = this.writes
          .then(() => del(d.token, this.store))
          .catch(() => {
            this.localFailed = true;
          });
      } else if (newer) {
        newer.rev = rev;
        this.persist(newer);
      }
    }
    return group.length === elements.length;
  }

  flush(): Promise<boolean> {
    if (this.running) {
      return this.running;
    }
    window.clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.dirty.size) {
      if (!this.acknowledged) {
        this.status("没有待上传的修改");
      }
      return Promise.resolve(!this.pending && !this.unreadable);
    }
    this.status("保存中…");
    const names = new Map(
      this.api
        .getSceneElementsIncludingDeleted()
        .filter((e) => e.type === "frame")
        .map((e) => [e.id, e.name]),
    );
    const groups = byFrame([...this.dirty.values()]);
    this.running = Promise.all(
      [...groups].map(async ([id, group]) => {
        const ok = await this.send(group).catch(() => false);
        return ok ? null : id ? names.get(id) || "未命名画框" : "框外内容";
      }),
    )
      .then((results) => {
        const failed = results.filter(Boolean);
        this.acknowledged = !this.pending && !this.unreadable;
        this.status(
          failed.length
            ? `${failed.join("、")} 待重试`
            : this.pending
            ? "待上传"
            : "已保存到云端",
        );
        return this.acknowledged;
      })
      .finally(() => {
        this.running = undefined;
        if (this.dirty.size) {
          this.schedule(5000);
        }
      });
    return this.running;
  }

  downloadConflicts() {
    const drafts = [...this.conflicts.values()];
    const data = {
      type: "excalidraw",
      version: 2,
      source: location.origin,
      elements: drafts.map((d) => d.element),
      files: Object.fromEntries(
        drafts.flatMap((d) => (d.file ? [[d.file.id, d.file]] : [])),
      ),
    };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify(data)], { type: "application/json" }),
    );
    a.download = "本地修改.excalidraw";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  close() {
    this.closed = true;
    window.clearTimeout(this.timer);
    appJotaiStore.set(frameStatus, "");
  }
}
