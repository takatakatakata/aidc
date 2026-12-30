import type { HistoryCategory, HistoryDetail, HistoryItem, HistoryResponse, ProjectSummary } from "@aidc/shared";
import { Fragment, type ReactNode, useEffect, useId, useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { capabilityLabel, modelText, tokensText, when } from "./labels.ts";
import { currentLayout } from "./phone.ts";
import { Icon, Notice, PhoneRow, Sheet } from "./ui.tsx";

// 記録 › 業務履歴。会社全体の指示・報告・実行・承認・雇用を、部署・プロジェクト・種類・キーワードで絞り込む。

export const HISTORY_CATEGORY: Record<HistoryCategory, string> = {
  instruction: "指示",
  report: "報告",
  approval: "承認",
  document: "資料",
  project: "プロジェクト",
  personnel: "人事",
  settings: "設定",
  data: "データ",
  run: "AIの実行",
  operation: "コマンド",
};

type Filter = { category: string; departmentId: string; projectId: string; q: string; runs: string };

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
/** 日付の見出し：今日・昨日には言葉を添える */
function dayText(iso: string) {
  const d = new Date(iso);
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000);
  const date = `${d.getMonth() + 1}月${d.getDate()}日`;
  return days === 0 ? `今日 ${date}` : days === 1 ? `昨日 ${date}` : date;
}
const timeText = (iso: string) => new Date(iso).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });

/** 1件の詳細。押した一覧の位置を動かさないよう、横に開く */
function HistoryDetailSheet({ h, onClose }: { h: HistoryItem; onClose(): void }) {
  const { nav } = useApp();
  const res = useLive<HistoryDetail>(`/api/history/${h.id}`, []);
  const detail = res.data;
  const r = detail?.run;
  const facts: [string, ReactNode][] = [];
  if (h.projectId)
    facts.push([
      "プロジェクト",
      <button
        key="p"
        type="button"
        className="link"
        onClick={() => nav.open({ kind: "project", id: h.projectId as string })}
      >
        {h.projectTitle}
      </button>,
    ]);
  if (h.departmentName) facts.push(["部署", h.departmentName]);
  if (detail?.task?.assignee) facts.push(["担当", detail.task.assignee]);
  if (r) {
    facts.push(["モデル", modelText(r)]);
    facts.push(["権限", r.capabilities.length ? r.capabilities.map(capabilityLabel).join("、") : "ファイルの読み書き"]);
    facts.push(["結果", RUN_STATUS[r.status]]);
    if (r.subagentTokens) facts.push(["サブエージェント", tokensText(r.subagentTokens)]);
  }
  if (h.device) facts.push(["端末", h.device]);
  return (
    <Sheet
      className="side"
      title={h.summary}
      sub={[HISTORY_CATEGORY[h.category], h.actorName, when(h.at)].filter(Boolean).join("・")}
      onClose={onClose}
      onBack={currentLayout() === "phone" ? onClose : undefined}
    >
      <Notice text={res.error} />
      {facts.length > 0 && (
        <dl className="kv stack">
          {facts.map(([k, v]) => (
            <Fragment key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      {detail && detail.documents.length > 0 && (
        <section className="section">
          <h3>資料</h3>
          <ul className="plain">
            {detail.documents.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  className="link"
                  onClick={() => nav.open({ kind: "document", id: d.id, version: d.version })}
                >
                  {d.title}
                </button>
                <span className="muted small"> 第{d.version}版</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {detail?.texts.map((t) => (
        <section key={t.label} className="section">
          <h3>{t.label}</h3>
          <p className="pre">{t.text}</p>
        </section>
      ))}
    </Sheet>
  );
}

export function HistorySheet({ onBack }: { onBack?: () => void }) {
  const { nav, org } = useApp();
  const id = useId();
  const projects = useLive<ProjectSummary[]>("/api/projects", ["projects"]);
  const [filter, setFilter] = useState<Filter>({ category: "", departmentId: "", projectId: "", q: "", runs: "0" });
  const [typed, setTyped] = useState("");
  const [open, setOpen] = useState<HistoryItem>();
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

  const phone = currentLayout() === "phone";
  // 日付ごとに分ける
  const days: { day: string; items: HistoryItem[] }[] = [];
  for (const h of items) {
    const day = dayText(h.at);
    const last = days.at(-1);
    if (last?.day === day) last.items.push(h);
    else days.push({ day, items: [h] });
  }

  return (
    <Sheet title="業務履歴" onClose={nav.close} onBack={onBack} wide>
      <div className="hist-bar">
        <label className="fb-search">
          <Icon name="search" />
          <input
            id={`${id}-q`}
            type="search"
            aria-label="業務履歴を探す"
            placeholder="内容・社員・プロジェクトで探す"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        <select aria-label="種類" value={filter.category} onChange={set("category")}>
          <option value="">{phone ? "種類" : "すべての種類"}</option>
          {Object.entries(HISTORY_CATEGORY).map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
        <select aria-label="部署" value={filter.departmentId} onChange={set("departmentId")}>
          <option value="">{phone ? "部署" : "すべての部署"}</option>
          {(org?.departments ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.dissolved ? `解体した${d.name}` : d.name}
            </option>
          ))}
        </select>
        <select aria-label="プロジェクト" value={filter.projectId} onChange={set("projectId")}>
          <option value="">{phone ? "プロジェクト" : "すべてのプロジェクト"}</option>
          {(projects.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        {!filter.category && (
          <label className="check">
            <input
              type="checkbox"
              checked={filter.runs !== "0"}
              onChange={(e) => setFilter((f) => ({ ...f, runs: e.target.checked ? "" : "0" }))}
            />
            AIの実行とコマンドも表示
          </label>
        )}
      </div>
      <Notice text={error ?? first.error} />
      {first.data && items.length === 0 && <p className="empty">該当する記録はありません</p>}
      {phone &&
        days.map((d) => (
          <section key={d.day} className="hist-day">
            <h3>{d.day}</h3>
            <ul className="ph-rows">
              {d.items.map((h) => (
                <PhoneRow
                  key={h.id}
                  title={h.summary}
                  sub={[timeText(h.at), h.actorName, h.projectTitle ?? h.departmentName].filter(Boolean).join("・")}
                  onClick={() => setOpen(h)}
                />
              ))}
            </ul>
          </section>
        ))}
      {!phone && days.length > 0 && (
        <table className="t hist">
          <thead>
            <tr>
              <th scope="col">時刻</th>
              <th scope="col">種類</th>
              <th scope="col">内容</th>
              <th scope="col">社員</th>
              <th scope="col">プロジェクト</th>
            </tr>
          </thead>
          {days.map((d) => (
            <tbody key={d.day}>
              <tr className="grp">
                <th scope="colgroup" colSpan={5}>
                  {d.day}
                </th>
              </tr>
              {d.items.map((h) => (
                <tr
                  key={h.id}
                  className="rowlink"
                  tabIndex={0}
                  onClick={() => setOpen(h)}
                  onKeyDown={(e) => e.key === "Enter" && setOpen(h)}
                >
                  <td className="nowrap num muted">{timeText(h.at)}</td>
                  <td className="nowrap muted">{HISTORY_CATEGORY[h.category]}</td>
                  <td>{h.summary}</td>
                  <td className="nowrap">{h.actorName}</td>
                  <td className="hist-pj" title={h.projectTitle ?? undefined}>
                    {h.projectTitle ?? h.departmentName}
                  </td>
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      )}
      {open && <HistoryDetailSheet key={open.id} h={open} onClose={() => setOpen(undefined)} />}
      {hasMore && (
        <div className="more">
          <button type="button" className="btn" onClick={() => void loadMore()}>
            さらに表示
          </button>
        </div>
      )}
    </Sheet>
  );
}
