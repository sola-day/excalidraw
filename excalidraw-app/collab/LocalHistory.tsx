import { useAtom, useAtomValue } from "../app-jotai";
import { localHistory, historyOpen } from "./frameSaves";

export function LocalHistory() {
  const [open, setOpen] = useAtom(historyOpen);
  const records = useAtomValue(localHistory);
  if (!open) return null;
  return (
    <dialog
      ref={(node) => {
        if (node && !node.open) node.showModal();
      }}
      onCancel={() => setOpen(false)}
      aria-label="本机编辑记录"
      style={{
        maxWidth: "min(30rem,80vw)",
        maxHeight: "70vh",
        border: "none",
        borderRadius: 12,
        overflowWrap: "anywhere",
        userSelect: "text",
      }}
    >
      <button
        style={{ float: "right" }}
        onClick={() => setOpen(false)}
        type="button"
      >
        关闭
      </button>
      <h3>本机编辑记录</h3>
      <p>这些内容未覆盖云端。旧版记录可能包含协作者的修改。</p>
      {records.map(({ token, element: e, file }) => (
        <article
          key={token}
          style={{ borderTop: "1px solid #9996", paddingBlock: 12 }}
        >
          <small>
            {new Date(e.updated).toLocaleString()} ·{" "}
            {e.isDeleted
              ? "删除"
              : e.type === "text"
              ? "文字"
              : e.type === "image"
              ? "图片"
              : e.type === "frame"
              ? "画框"
              : "图形"}{" "}
            · 位置 ({Math.round(e.x)}, {Math.round(e.y)})
          </small>
          {e.type === "text" && (
            <p style={{ whiteSpace: "pre-wrap", userSelect: "text" }}>
              {e.text}
            </p>
          )}
          {e.type === "frame" && <p>{e.name || "未命名画框"}</p>}
          {file?.dataURL.startsWith("data:image/") && (
            <img
              alt="本机图片"
              src={file.dataURL}
              style={{ maxWidth: "100%", maxHeight: 200 }}
            />
          )}
        </article>
      ))}
    </dialog>
  );
}
