import type { HistoryCategory, HistoryItem, HistoryResponse, ProjectSummary } from "@aidc/shared";
import { useEffect, useId, useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { when } from "./labels.ts";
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
};

type Filter = { category: string; departmentId: string; projectId: string; q: string };

const query = (f: Filter, before?: number) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v) p.set(k, v);
  if (before) p.set("before", String(before));
  const s = p.toString();
  return `/api/history${s ? `?${s}` : ""}`;
};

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
              <tr key={h.id}>
                <td className="nowrap num">{when(h.at)}</td>
                <td className="nowrap">{HISTORY_CATEGORY[h.category]}</td>
                <td className="pre">{h.summary}</td>
                <td>{[h.departmentName, h.projectTitle].filter(Boolean).join("・")}</td>
                <td className="nowrap">
                  {h.actorName}
                  {h.device && <span className="muted">（{h.device}）</span>}
                </td>
              </tr>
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
