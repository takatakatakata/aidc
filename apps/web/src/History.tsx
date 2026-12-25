import type { HistoryCategory, HistoryDetail, HistoryItem, HistoryResponse, ProjectSummary } from "@aidc/shared";
import { useEffect, useId, useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { capabilityLabel, modelText, TASK, tokensText, when } from "./labels.ts";
import { Notice, Sheet } from "./ui.tsx";

// 記録 › 業務履歴。会社全体の指示・報告・実行・承認・雇用を、部署・プロジェクト・種類・キーワードで絞り込む。

export const HISTORY_CATEGORY: Record<HistoryCategory, string> = {
  instruction: "指示",
  report: "報告",
  run: "実行",
  approval: "承認・決裁",
  project: "プロジェクト",
  settings: "設定",
  personnel: "雇用・配置",
  data: "データ管理",
  operation: "操作の記録",
};

type Filter = { category: string; departmentId: string; projectId: string; q: string };

const query = (f: Filter, before?: number) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
  if (before) p.set("before", String(before));
  const s = p.toString();
  return `/api/history${s ? `?${s}` : ""}`;
};

const RUN_STATUS: Record<NonNullable<HistoryDetail["run"]>["status"], string> = {
  running: "実行中",
  completed: "完了",
  failed: "失敗",
  aborted: "中止",
};
const CONNECTOR: Record<string, string> = {
  "claude-code": "インストール済みの Claude Code",
  replay: "試験用の応答",
};

/** 業務履歴の1行。要約を押すと、全文・実行の設定・関係する資料を下に開く */
function HistoryRow({ h }: { h: HistoryItem }) {
  const { nav } = useApp();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<HistoryDetail>();
  const [error, setError] = useState<string>();
  const toggle = async () => {
    setOpen((o) => !o);
    if (detail || open) return;
    try {
      setDetail(await call<HistoryDetail>("GET", `/api/history/${h.id}`));
    } catch (e) {
      setError(errorText(e));
    }
  };
  const r = detail?.run;
  return (
    <>
      <tr>
        <td className="nowrap num">{when(h.at)}</td>
        <td className="nowrap">{HISTORY_CATEGORY[h.category]}</td>
        <td className="pre">
          <button type="button" className="link row-open" aria-expanded={open} onClick={() => void toggle()}>
            {h.summary}
          </button>
        </td>
        <td>{[h.departmentName, h.projectTitle].filter(Boolean).join("・")}</td>
        <td className="nowrap">
          {h.actorName}
          {h.device && <span className="muted">（{h.device}）</span>}
        </td>
      </tr>
      {open && (
        <tr className="history-detail">
          <td colSpan={5} className="history-detail-cell">
            <Notice text={error} />
            {!detail && !error && <p className="muted">読み込んでいます…</p>}
            {detail && (
              <>
                {(r || detail.task) && (
                  <dl className="kv">
                    {detail.task && (
                      <>
                        <dt>ステップ</dt>
                        <dd>{detail.task.step}</dd>
                        <dt>担当</dt>
                        <dd>
                          {detail.task.assignee ?? "—"}
                          <span className="muted">
                            （{TASK[detail.task.status as keyof typeof TASK] ?? detail.task.status}）
                          </span>
                        </dd>
                      </>
                    )}
                    {r && (
                      <>
                        <dt>接続先</dt>
                        <dd>{CONNECTOR[r.connector] ?? (r.connector || "—")}</dd>
                        <dt>モデル</dt>
                        <dd>{modelText(r)}</dd>
                        <dt>設定の版</dt>
                        <dd className="num">{r.settingsVersion}</dd>
                        <dt>スキルの版</dt>
                        <dd>
                          共通スキル {r.roleSkillVersion ?? "—"}・個別スキル {r.personalSkillVersion ?? "—"}
                        </dd>
                        <dt>使える機能</dt>
                        <dd>
                          {r.capabilities.length
                            ? r.capabilities.map(capabilityLabel).join("、")
                            : "ファイルの読み書きだけ"}
                        </dd>
                        <dt>結果</dt>
                        <dd>
                          {RUN_STATUS[r.status]}
                          <span className="muted">
                            （{when(r.startedAt)}
                            {r.endedAt ? ` 〜 ${when(r.endedAt)}` : ""}）
                          </span>
                        </dd>
                        {r.subagentTokens ? (
                          <>
                            <dt>サブエージェント</dt>
                            <dd className="num">{tokensText(r.subagentTokens)}</dd>
                          </>
                        ) : null}
                      </>
                    )}
                  </dl>
                )}
                {!r && !detail.task && detail.texts.length === 0 && (
                  <p className="muted">この記録には、要約のほかに詳しい内容はありません。</p>
                )}
                {detail.texts.map((t) => (
                  <div key={t.label} className="history-text">
                    <h4 className="sub-h">{t.label}</h4>
                    <p className="pre">{t.text}</p>
                  </div>
                ))}
                {(detail.documents.length > 0 || h.projectId) && (
                  <div className="btns">
                    {detail.documents.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        className="btn sm"
                        onClick={() => nav.open({ kind: "document", id: d.id, version: d.version })}
                      >
                        {d.title}（第{d.version}版）
                      </button>
                    ))}
                    {h.projectId && (
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => nav.open({ kind: "project", id: h.projectId as string })}
                      >
                        プロジェクトを開く
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </td>
        </tr>
      )}
    </>
  );
}

export function HistorySheet({ onBack }: { onBack?: () => void }) {
  const { nav, org } = useApp();
  const id = useId();
  const projects = useLive<ProjectSummary[]>("/api/projects", ["projects"]);
  const [filter, setFilter] = useState<Filter>({ category: "", departmentId: "", projectId: "", q: "" });
  const [typed, setTyped] = useState("");
  const first = useLive<HistoryResponse>(query(filter), ["runs", "projects", "inbox", "settings"]);
  const [more, setMore] = useState<HistoryItem[]>([]);
  const [moreHas, setMoreHas] = useState<boolean>();
  const [error, setError] = useState<string>();

  // キーワードは打ち終わってから探す
  useEffect(() => {
    const t = setTimeout(() => setFilter((f) => (f.q === typed.trim() ? f : { ...f, q: typed.trim() })), 300);
    return () => clearTimeout(t);
  }, [typed]);
  // 絞り込みや最新の読み直しで、続きの読み込みはやり直す
  // biome-ignore lint/correctness/useExhaustiveDependencies: 先頭の読み込みが変わったら続きを捨てる
  useEffect(() => {
    setMore([]);
    setMoreHas(undefined);
  }, [first.data]);

  const items = [...(first.data?.items ?? []), ...more];
  const hasMore = moreHas ?? first.data?.hasMore ?? false;
  const loadMore = async () => {
    try {
      const res = await call<HistoryResponse>("GET", query(filter, items.at(-1)?.id));
      setMore((m) => [...m, ...res.items]);
      setMoreHas(res.hasMore);
    } catch (e) {
      setError(errorText(e));
    }
  };
  const set = (k: keyof Filter) => (e: { target: { value: string } }) =>
    setFilter((f) => ({ ...f, [k]: e.target.value }));

  return (
    <Sheet title="業務履歴" sub="指示・報告・実行・承認・設定の記録" onClose={nav.close} onBack={onBack} wide>
      <div className="filters">
        <label htmlFor={`${id}-q`} className="sr-only">
          キーワード
        </label>
        <input
          id={`${id}-q`}
          type="search"
          className="search-input"
          placeholder="キーワード（本文・社員・部署・プロジェクト）"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
        />
        <select aria-label="種類" value={filter.category} onChange={set("category")}>
          <option value="">すべての種類</option>
          {Object.entries(HISTORY_CATEGORY).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <select aria-label="部署" value={filter.departmentId} onChange={set("departmentId")}>
          <option value="">すべての部署</option>
          {(org?.departments ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.dissolved ? `解体した${d.name}` : d.name}
            </option>
          ))}
        </select>
        <select aria-label="プロジェクト" value={filter.projectId} onChange={set("projectId")}>
          <option value="">すべてのプロジェクト</option>
          {(projects.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
      </div>
      <Notice text={error ?? first.error} />
      {first.data && items.length === 0 && <p className="empty">該当する記録はありません</p>}
      {items.length > 0 && (
        <table className="t history">
          <thead>
            <tr>
              <th>日時</th>
              <th>種類</th>
              <th>内容</th>
              <th>部署・プロジェクト</th>
              <th>操作した人</th>
            </tr>
          </thead>
          <tbody>
            {items.map((h) => (
              <HistoryRow key={h.id} h={h} />
            ))}
          </tbody>
        </table>
      )}
      {hasMore && (
        <div className="more">
          <button type="button" className="btn" onClick={() => void loadMore()}>
            さらに古い記録を読む
          </button>
        </div>
      )}
    </Sheet>
  );
}
