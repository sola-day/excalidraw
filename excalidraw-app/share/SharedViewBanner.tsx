import { useState } from "react";

import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

import {
  backToMyCanvas,
  copySharedToMyCanvas,
  copyWouldDiscardLocal,
} from "./sharedView";

import "./SharedViewBanner.scss";

export const SharedViewBanner = ({
  excalidrawAPI,
  confirmDiscardLocal,
  onError,
}: {
  excalidrawAPI: ExcalidrawImperativeAPI;
  /** asks before the copy replaces a local canvas kept nowhere else */
  confirmDiscardLocal: () => Promise<boolean>;
  onError: (message: string) => void;
}) => {
  const [copying, setCopying] = useState(false);

  const onCopy = async () => {
    if (copyWouldDiscardLocal() && !(await confirmDiscardLocal())) {
      return;
    }
    setCopying(true);
    try {
      await copySharedToMyCanvas(excalidrawAPI);
      excalidrawAPI.setToast({ message: "已复制到我的画布，可以编辑了" });
    } catch (error: any) {
      onError(error?.message || "复制失败，请稍后再试");
      setCopying(false);
    }
  };

  return (
    <div className="shared-view-banner" role="status">
      <span className="shared-view-banner__text">
        只读分享 · 可拖动和缩放查看
      </span>
      <div className="shared-view-banner__actions">
        <button
          type="button"
          className="shared-view-banner__primary"
          onClick={onCopy}
          disabled={copying}
        >
          {copying ? "复制中…" : "复制到我的画布"}
        </button>
        <button type="button" onClick={backToMyCanvas} disabled={copying}>
          返回我的画布
        </button>
      </div>
    </div>
  );
};
