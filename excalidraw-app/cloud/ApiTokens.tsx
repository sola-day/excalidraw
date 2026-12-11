// Personal API tokens inside My drawings: lets agents and scripts use the
// drawings API and the MCP endpoint (`${API_URL}/mcp`) as this user.
import { copyTextToSystemClipboard } from "@excalidraw/excalidraw/clipboard";
import { useCallback, useEffect, useState } from "react";

import { API_URL } from "../data/api";

import { createApiToken, listApiTokens, revokeApiToken } from "./cloudApi";

import type { ApiToken } from "./cloudApi";

const fmt = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("zh-CN", { hour12: false }) : "从未";

const mcpUrl = () => `${API_URL || window.location.origin}/mcp`;

const claudeCommand = (token: string) =>
  `claude mcp add --transport http excalidraw ${mcpUrl()} --header "Authorization: Bearer ${token}"`;

const jsonConfig = (token: string) =>
  JSON.stringify(
    {
      mcpServers: {
        excalidraw: {
          type: "http",
          url: mcpUrl(),
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  );

const CopyBlock = ({ label, text }: { label: string; text: string }) => {
  const [copied, setCopied] = useState(false);
  return (
    <div className="ApiTokens__block">
      <div className="ApiTokens__blockHead">
        <span>{label}</span>
        <button
          type="button"
          className="CloudDrawings__btn"
          onClick={async () => {
            await copyTextToSystemClipboard(text);
            setCopied(true);
          }}
        >
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="ApiTokens__code">{text}</pre>
    </div>
  );
};

export const ApiTokens = () => {
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [name, setName] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setTokens(await listApiTokens());
    } catch (error: any) {
      setError(error.message || "无法加载令牌");
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (error: any) {
      setError(error.message || "出错了");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="CloudDrawings__team ApiTokens">
      <p className="CloudDrawings__hint">
        API 令牌让 Agent 或脚本以你的身份读写画布：列出、搜索、上传 Mermaid 或
        .excalidraw、导出 Mermaid。令牌拥有你在所有空间里的权限，请只交给信任的
        Agent；不用了就吊销。
      </p>

      {error && <div className="CloudDrawings__error">{error}</div>}

      <form
        className="CloudDrawings__row"
        onSubmit={(event) => {
          event.preventDefault();
          const n = name.trim();
          if (!n) {
            return;
          }
          run(async () => {
            const r = await createApiToken(n);
            setCreated(r.token);
            setName("");
            await refresh();
          });
        }}
      >
        <input
          className="CloudDrawings__input"
          placeholder="令牌名称，例如 Claude Code"
          aria-label="令牌名称"
          maxLength={100}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button
          type="submit"
          className="CloudDrawings__btn CloudDrawings__btn--primary"
          disabled={busy || !name.trim()}
        >
          生成令牌
        </button>
      </form>

      {created && (
        <section className="ApiTokens__created">
          <h3>新令牌（只显示这一次，请现在复制保存）</h3>
          <CopyBlock label="令牌" text={created} />
          <CopyBlock
            label="Claude Code 接入命令"
            text={claudeCommand(created)}
          />
          <CopyBlock
            label="其他 MCP 客户端配置（JSON）"
            text={jsonConfig(created)}
          />
          <p className="CloudDrawings__hint">
            MCP 地址：{mcpUrl()}（Streamable HTTP，请求头带 Authorization:
            Bearer 令牌）。
          </p>
        </section>
      )}

      <section>
        <h3>我的令牌{tokens ? `（${tokens.length}）` : ""}</h3>
        {tokens === null ? (
          !error && <div className="CloudDrawings__empty">加载中…</div>
        ) : tokens.length === 0 ? (
          <div className="CloudDrawings__empty">还没有令牌。</div>
        ) : (
          <ul className="CloudDrawings__list">
            {tokens.map((t) => (
              <li key={t.id} className="CloudDrawings__item">
                <span className="ApiTokens__info">
                  <span className="CloudDrawings__name">{t.name}</span>
                  <span className="CloudDrawings__date">
                    {t.prefix}… · 创建于 {fmt(t.createdAt)} · 最近使用{" "}
                    {fmt(t.lastUsedAt)}
                  </span>
                </span>
                <button
                  type="button"
                  className="CloudDrawings__btn CloudDrawings__btn--danger"
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        `吊销令牌“${t.name}”？使用它的 Agent 将立即无法访问。`,
                      )
                    ) {
                      run(async () => {
                        await revokeApiToken(t.id);
                        await refresh();
                      });
                    }
                  }}
                >
                  吊销
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
};
