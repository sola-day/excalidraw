import { useEffect, useState } from "react";

import { useAtomValue } from "../app-jotai";
import { frameStatus } from "./frameSaves";

export const FrameSaveButton = ({
  save,
  download,
}: {
  save: () => Promise<boolean>;
  download: () => void;
}) => {
  const status = useAtomValue(frameStatus);
  return (
    <button
      type="button"
      className="save-room-button"
      aria-live="polite"
      title={status || "保存到云端"}
      disabled={status === "保存中…"}
      onClick={() =>
        status === "有冲突，下载本地副本" ? download() : void save()
      }
    >
      {status || "保存到云端"}
    </button>
  );
};

export const SaveRoomButton = ({ save }: { save: () => Promise<boolean> }) => {
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">(
    "idle",
  );
  useEffect(() => {
    if (state === "saved") {
      const timer = window.setTimeout(() => setState("idle"), 3000);
      return () => window.clearTimeout(timer);
    }
  }, [state]);
  return (
    <button
      type="button"
      className="save-room-button"
      aria-live="polite"
      disabled={state === "saving"}
      onClick={async () => {
        setState("saving");
        try {
          setState((await save()) ? "saved" : "failed");
        } catch {
          setState("failed");
        }
      }}
    >
      {
        {
          idle: "保存到云端",
          saving: "保存中…",
          saved: "已保存到云端",
          failed: "未保存完整，重试",
        }[state]
      }
    </button>
  );
};
