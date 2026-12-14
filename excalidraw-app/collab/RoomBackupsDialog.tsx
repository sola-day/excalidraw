import { Dialog } from "@excalidraw/excalidraw/components/Dialog";
import { FilledButton } from "@excalidraw/excalidraw/components/FilledButton";
import { useCallback, useEffect, useState } from "react";

import { atom, useAtom, useAtomValue } from "../app-jotai";

import {
  backupRoomNow,
  listRoomBackups,
  restoreRoomBackup,
  roomAccessAtom,
} from "./roomAccess";

import type { RoomBackup } from "./roomAccess";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

export const roomBackupsDialogOpenAtom = atom(false);

const formatSize = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** event-board host: list the room's automatic backups and restore one */
export const RoomBackupsDialog = ({
  excalidrawAPI,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
}) => {
  const [open, setOpen] = useAtom(roomBackupsDialogOpenAtom);
  const access = useAtomValue(roomAccessAtom);
  const [backups, setBackups] = useState<RoomBackup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const roomId = access?.role === "host" ? access.roomId : null;

  const refresh = useCallback(async () => {
    if (!roomId) {
      return;
    }
    setBackups(await listRoomBackups(roomId));
  }, [roomId]);

  useEffect(() => {
    if (open) {
      setError(null);
      setBackups(null);
      refresh().catch((e) => setError(e?.message || "加载备份失败"));
    }
  }, [open, refresh]);

  if (!open || !access || !roomId) {
    return null;
  }

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e: any) {
      setError(e?.message || "操作失败，请稍后再试");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      onCloseRequest={() => setOpen(false)}
      title="白板备份"
      size="small"
    >
      <div className="CloudDrawings">
        <p className="CloudDrawings__hint">
          白板有改动时，每 5 分钟自动备份一次，保留 14
          天。恢复前会先把当前内容备份一次，所以恢复错了也能再恢复回来。
        </p>
        <div className="CloudDrawings__actions">
          <FilledButton
            variant="outlined"
            label="立即备份"
            disabled={busy}
            onClick={() =>
              run(async () => {
                await backupRoomNow(roomId);
                await refresh();
              })
            }
          />
        </div>
        {error && <div className="CloudDrawings__error">{error}</div>}
        {backups === null ? (
          !error && <div className="CloudDrawings__empty">加载中…</div>
        ) : backups.length === 0 ? (
          <div className="CloudDrawings__empty">还没有备份。</div>
        ) : (
          <ul className="CloudDrawings__list">
            {backups.map((b) => (
              <li key={b.id} className="CloudDrawings__item">
                <button
                  type="button"
                  className="CloudDrawings__open"
                  disabled={busy}
                  onClick={() => {
                    const when = new Date(b.takenAt).toLocaleString();
                    if (
                      !window.confirm(
                        `把白板恢复到 ${when} 的样子？所有人会马上看到恢复后的内容。`,
                      )
                    ) {
                      return;
                    }
                    run(async () => {
                      await backupRoomNow(roomId);
                      await restoreRoomBackup(excalidrawAPI, access, b.id);
                      setOpen(false);
                      excalidrawAPI.setToast({
                        message: `已恢复到 ${when}`,
                        closable: true,
                        duration: 5000,
                      });
                    });
                  }}
                >
                  <span className="CloudDrawings__name">
                    {new Date(b.takenAt).toLocaleString()}
                  </span>
                  <span className="CloudDrawings__date">
                    {formatSize(b.size)} · 点击恢复
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Dialog>
  );
};
