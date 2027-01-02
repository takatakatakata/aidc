import {
  type Capability,
  type ClaudeTool,
  type ClaudeToolsView,
  type EmployeeDetail,
  isOffKind,
  isToolCapability,
  splitToolCapability,
  TOOL_INSTALL_STATUS_LABEL,
  TOOL_KIND_LABEL,
  TOOL_KINDS,
  type ToolCapability,
  type ToolInstall,
  type ToolKind,
  toolCapability,
} from "@aidc/shared";
import { useEffect, useId, useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { capabilityLabel, when } from "./labels.ts";
import { mcpSummary, useRules } from "./PermissionRules.tsx";
import { useRoles } from "./Personnel.tsx";
import { Back, RemovedTools, ToolDetail, usersText, useToolInstalls } from "./ToolInstalls.tsx";
import { ActionPlace, Notice, OpenRow, SectionHead } from "./ui.tsx";

// スキル・プラグイン・MCP（要件 Q125）：CEOが Claude Code に入れたものを社員に使わせる。スキルとプラグインは初めから全員が使え、
// 会社全体（設定 › ツール）・役割・社員で外す。MCP は会社全体で選び、役割か社員に付ける。AIDC は名前だけを扱う

const KIND_NOTE: Record<ToolKind, string> = {
  skill: "チェックを外すと、だれも使えません。",
  plugin: "チェックを外すと、だれも使えません。中の MCP とフックも動きます。",
  mcp: "チェックしたものだけを許可します。「開く」で使う人を選びます。",
};

/** 会社全体の設定の書きかけ：許可する MCP と、外すスキル・プラグイン */
export type ToolsDraft = Pick<ClaudeToolsView, "allowed" | "off">;

/** 会社全体で使わせているか */
export function toolOn(t: ToolsDraft, kind: ToolKind, name: string) {
  const list = isOffKind(kind) ? t.off : t.allowed;
  const has = list.includes(toolCapability(kind, "*")) || list.includes(toolCapability(kind, name));
  return isOffKind(kind) ? !has : has;
}

export const useClaudeTools = () => useLive<ClaudeToolsView>("/api/claude-tools", ["settings"]);

/** 社員が導入したものの記録（いま入っているもの） */
export const installOf = (list: ToolInstall[] | undefined, c: ToolCapability) =>
  list?.find((x) => x.capability === c && x.status !== "removed");
/** 使う人が決まる前か、止まっている間は、会社全体で許可していても数えない */
export const pending = (t: ToolInstall | undefined) => !!t && t.status !== "using";
/** CEO が決めるものを上に、次に確認中のものを置く */
const rank = (t: ToolInstall | undefined) =>
  !t ? 2 : t.status === "checked" || t.status === "held" || t.edited ? 0 : t.status === "checking" ? 1 : 2;

/** 設定の変更の記録に出す文 */
export function toolsText(v: string) {
  try {
    const list = JSON.parse(v) as string[];
    return list.length ? list.map(capabilityLabel).join("、") : "なし";
  } catch {
    return v;
  }
}

/**
 * 社員や役割に付与する MCP を選ぶ（権限の一覧の中の1行）。会社全体で許可したものだけを選べ、「すべて」も選べる。
 * value には、ほかの権限が混ざっていてよい（MCP だけを入れ替える）
 */
export function ToolChecks({
  value,
  onChange,
  title = "MCP",
}: {
  value: readonly Capability[];
  onChange(next: Capability[]): void;
  title?: string;
}) {
  const view = useClaudeTools();
  const id = useId();
  const names = (view.data?.tools ?? []).flatMap((t) =>
    t.kind === "mcp" && t.present && view.data && toolOn(view.data, "mcp", t.name) ? [t.name] : [],
  );
  const mine = value.flatMap((c) => {
    const t = splitToolCapability(c);
    return t?.kind === "mcp" ? [t.name] : [];
  });
  const extra = mine.filter((n) => n !== "*" && !names.includes(n));
  const all = toolCapability("mcp", "*");
  const allOn = value.includes(all);
  const toggle = (c: Capability, on: boolean) => onChange(on ? [...value, c] : value.filter((x) => x !== c));
  return (
    <li>
      <span className="cap-row">
        <span className="cap-name">{title}</span>
      </span>
      {names.length + mine.length === 0 ? (
        <div className="cap-what">{view.data ? "設定 › ツールで許可すると選べます" : "読み込んでいます"}</div>
      ) : (
        <fieldset className="tool-group" aria-label={title}>
          <label className="cap-row">
            <input type="checkbox" className="chk" checked={allOn} onChange={(e) => toggle(all, e.target.checked)} />
            <span>すべて（許可したもの{view.data?.allowed.includes(all) ? "。あなたが後から入れたものも" : ""}）</span>
          </label>
          {!allOn && (
            <div className="tool-names">
              {[...names, ...extra].map((n) => {
                const c = toolCapability("mcp", n);
                const gone = extra.includes(n);
                return (
                  <label key={n} className="cap-row">
                    <input
                      type="checkbox"
                      className="chk"
                      checked={value.includes(c)}
                      aria-describedby={gone ? `${id}-gone` : undefined}
                      onChange={(e) => toggle(c, e.target.checked)}
                    />
                    <span className="mono">{n}</span>
                    {view.data?.tools.some((t) => t.kind === "mcp" && t.name === n && t.audience.all) && (
                      <span className="muted small">全員が使えます（設定 › ツール）</span>
                    )}
                    {gone && <span className="muted small">（許可したものにないか、見つかりません）</span>}
                  </label>
                );
              })}
            </div>
          )}
        </fieldset>
      )}
    </li>
  );
}

/** 役割に使わせないスキルとプラグインを外す。会社全体で外したものは出さない */
export function OffChecks({ value, onChange }: { value: ToolCapability[]; onChange(next: ToolCapability[]): void }) {
  const view = useClaudeTools();
  const kinds = (["skill", "plugin"] as const)
    .map((kind) => ({
      kind,
      names: (view.data?.tools ?? []).flatMap((t) =>
        t.kind === kind && t.present && view.data && toolOn(view.data, kind, t.name) ? [t.name] : [],
      ),
    }))
    .filter((k) => k.names.length);
  /** 設定 › ツールで使う人を選んでいるもの。ここでチェックしても、選んだ人だけが使える */
  const limited = (kind: ToolKind, name: string) =>
    view.data?.tools.some((t) => t.kind === kind && t.name === name && !t.audience.all);
  if (!kinds.length)
    return <div className="muted small">{view.data ? "Claude Code にありません" : "読み込んでいます"}</div>;
  return (
    <>
      {kinds.map((k) => (
        <fieldset key={k.kind} className="tool-group flush">
          <legend>{TOOL_KIND_LABEL[k.kind]}</legend>
          <div className="tool-names">
            {k.names.map((n) => {
              const c = toolCapability(k.kind, n);
              return (
                <label key={n} className="cap-row">
                  <input
                    type="checkbox"
                    className="chk"
                    checked={!value.includes(c)}
                    onChange={(e) => onChange(e.target.checked ? value.filter((x) => x !== c) : [...value, c])}
                  />
                  <span className="mono">{n}</span>
                  {limited(k.kind, n) && <span className="muted small">使う人を限定（設定 › ツール）</span>}
                </label>
              );
            })}
          </div>
        </fieldset>
      ))}
    </>
  );
}

/**
 * 設定 › ツールの「スキル・プラグイン・MCP」：社員に許可するもの（会社全体）。種類を切り替えて1つずつ示す。
 * draft は設定の画面が持ち、ほかの分類へ移っても消えない。保存のボタンは slot（画面の下の帯）に出す
 */
export function CompanyTools({
  initial,
  draft,
  setDraft,
  slot,
  onBack,
}: {
  initial: ToolKind;
  draft: ToolsDraft | undefined;
  setDraft(d: ToolsDraft | undefined): void;
  slot: HTMLElement | null;
  onBack(): void;
}) {
  const { nav, org } = useApp();
  const view = useClaudeTools();
  const rules = useRules("company");
  const installs = useToolInstalls();
  const roles = useRoles().data ?? [];
  const [kind, setKind] = useState<ToolKind>(initial);
  /** 開いているもの：一覧の1件（権限の名前）、削除済みの記録の一覧か1件 */
  const [at, setAt] = useState<{ tool: ToolCapability } | { removed: string | null }>();
  const [confirmAll, setConfirmAll] = useState(false);
  const [busy, setBusy] = useState<"save" | "scan">();
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [saved, setSaved] = useState(false);
  const data = view.data;
  const now: ToolsDraft = draft ?? { allowed: data?.allowed ?? [], off: data?.off ?? [] };
  const key = (d: ToolsDraft) => JSON.stringify([[...d.allowed].sort(), [...d.off].sort()]);
  const change = (next: ToolsDraft) => {
    setSaved(false);
    setDraft(data && key(next) === key(data) ? undefined : next);
  };
  const put = (list: ToolCapability[], c: ToolCapability, on: boolean) => [
    ...list.filter((x) => x !== c),
    ...(on ? [c] : []),
  ];
  /** スキルとプラグインは「外したもの」を、MCP は「許可したもの」を覚える */
  const toggle = (c: ToolCapability, on: boolean) =>
    change(isOffKind(kind) ? { ...now, off: put(now.off, c, !on) } : { ...now, allowed: put(now.allowed, c, on) });
  const scan = async () => {
    setBusy("scan");
    setError(undefined);
    try {
      await call("POST", "/api/claude-tools/scan");
      await view.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(undefined);
    }
  };
  const save = async () => {
    if (!data) return;
    setBusy("save");
    setError(undefined);
    try {
      await call("PUT", "/api/claude-tools", { ...now, version: data.version });
      setDraft(undefined);
      setSaved(true);
      await view.reload();
    } catch (e) {
      setError(errorText(e));
      setStale(e instanceof ApiError && e.stale);
    } finally {
      setBusy(undefined);
    }
  };
  const newMcp = data?.tools.filter((t) => t.isNew && t.kind === "mcp").length ?? 0;
  const staff = (t: ClaudeTool) => installOf(installs.data, toolCapability(t.kind, t.name));
  const on = (t: ClaudeTool) => toolOn(now, t.kind, t.name) && !pending(staff(t));
  const tools = (data?.tools.filter((t) => t.kind === kind) ?? []).sort((a, b) => rank(staff(a)) - rank(staff(b)));
  const removed = installs.data?.filter((t) => t.kind === kind && t.status === "removed") ?? [];
  const allCap = toolCapability(kind, "*");
  const allOn = now.allowed.includes(allCap);
  const reload = () => void Promise.all([view.reload(), installs.reload()]);
  if (at && "removed" in at) {
    const t = removed.find((x) => x.id === at.removed);
    return t ? (
      <>
        <Back to={`削除済みの${TOOL_KIND_LABEL[kind]}`} onClick={() => setAt({ removed: null })} />
        <ToolDetail t={t} off={false} onChanged={reload} />
      </>
    ) : (
      <>
        <Back to={TOOL_KIND_LABEL[kind]} onClick={() => setAt(undefined)} />
        <RemovedTools kind={kind} list={removed} onOpen={(id) => setAt({ removed: id })} />
      </>
    );
  }
  const opened = at && tools.find((t) => toolCapability(t.kind, t.name) === at.tool);
  if (opened && data) {
    const t = staff(opened);
    const allowed = toolOn(data, kind, opened.name);
    return (
      <>
        <Back to={TOOL_KIND_LABEL[kind]} onClick={() => setAt(undefined)} />
        <ToolDetail
          key={at.tool}
          t={t}
          tool={opened}
          off={!allowed}
          onChanged={reload}
          onRemoved={() => setAt(undefined)}
          rules={
            kind === "mcp" &&
            !pending(t) && (
              <section className="section">
                <SectionHead title="許可ルール" />
                <OpenRow
                  name="操作ごとの許可"
                  note={
                    allowed ? rules.data && mcpSummary(rules.data.mcp, opened.name) : "会社全体で許可すると決められます"
                  }
                  label={`${opened.name}の許可ルールを開く`}
                  disabled={!allowed}
                  onOpen={() => {
                    // 許可ルールから戻ったときに、この一覧を開いておく
                    nav.replace({ kind: "settings", tab: "tools", tool: "mcp" });
                    nav.open({ kind: "rules", scope: "company", mcp: opened.name });
                  }}
                />
              </section>
            )
          }
        />
      </>
    );
  }
  return (
    <>
      <Back to="ツール" onClick={onBack} />
      <section className="section" aria-labelledby="cc-tools-h">
        <SectionHead
          id="cc-tools-h"
          title="スキル・プラグイン・MCP"
          note="あなたの Claude Code にあるものです。社員が使えるものと、使う人を決めます。"
          more={
            <ul>
              <li>スキルとプラグインは、初めから全員が使えます。役割や社員ごとに外すのは、「人事」で行います。</li>
              <li>社員が仕事の中で導入したものは、確認が終わって使う人を決めるまで、確認する社員だけが使えます。</li>
              <li>
                対象は、~/.claude/skills のスキル、Claude Code に追加したプラグインと MCP、claude.ai
                から同期したスキルとコネクタです。
              </li>
              <li>MCP とプラグインは、送信許可が「権限に従う」のときだけ使えます。</li>
              <li>AIDC が読み取るのは名前だけです。MCP の設定や認証情報は読み取りません。</li>
              <li>あなたの Claude Code の許可ルール・フック・CLAUDE.md は、社員には適用しません。</li>
            </ul>
          }
        />
        <Notice
          text={error ?? view.error}
          onRetry={
            stale
              ? () => {
                  setDraft(undefined);
                  setStale(false);
                  setError(undefined);
                  void view.reload();
                }
              : undefined
          }
        />
        {newMcp > 0 && (
          <p className="tool-new-note" role="status">
            新規の MCP が{newMcp}件あります。許可するまで、社員は使えません。
          </p>
        )}
        {data && (
          <>
            {/* biome-ignore lint/a11y/useSemanticElements: 値を選ぶ欄ではなく、表示の切り替え */}
            <div className="seg" role="group" aria-label="種類">
              {TOOL_KINDS.map((k) => (
                <button
                  key={k}
                  type="button"
                  className={k === kind ? "active" : ""}
                  aria-pressed={k === kind}
                  onClick={() => {
                    setKind(k);
                    setConfirmAll(false);
                  }}
                >
                  {TOOL_KIND_LABEL[k]} <span className="seg-n">{data.tools.filter((t) => t.kind === k).length}</span>
                </button>
              ))}
            </div>
            <div className="tool-kind-head">
              <p className="muted small">
                {tools.length}件中{tools.filter(on).length}件を許可。{KIND_NOTE[kind]}
              </p>
              {kind === "mcp" && (
                <span className="tool-scan">
                  <span className="muted small">
                    {data.mcpScannedAt ? `最終検索：${when(data.mcpScannedAt)}` : "未検索"}
                  </span>
                  <button type="button" className="btn sm" disabled={busy === "scan"} onClick={() => void scan()}>
                    {busy === "scan" ? "検索中…" : "MCP を検索"}
                  </button>
                </span>
              )}
            </div>
            <div className="tool-cols" aria-hidden="true">
              <span>使う人</span>
            </div>
            <ul className="tool-list" aria-label={TOOL_KIND_LABEL[kind]}>
              {!isOffKind(kind) && (
                <li>
                  <label className="cap-row">
                    <input
                      type="checkbox"
                      className="chk"
                      checked={allOn}
                      onChange={(e) => (e.target.checked ? setConfirmAll(true) : toggle(allCap, false))}
                    />
                    <span>すべて許可</span>
                    <span className="muted small">今後追加するものも含みます</span>
                  </label>
                  {confirmAll && (
                    <section className="risk-confirm" aria-label="MCP をすべて許可する前の確認">
                      <p>
                        今後あなたが追加する MCP
                        とコネクタも、自動で社員に許可します。付与した社員は、接続先のサービス（Slack・Google Drive
                        など）を、権限モードと許可ルールに従って読み書きします。
                      </p>
                      <div className="row-actions">
                        <button type="button" className="btn sm" onClick={() => setConfirmAll(false)}>
                          キャンセル
                        </button>
                        <button
                          type="button"
                          className="btn sm primary"
                          onClick={() => {
                            toggle(allCap, true);
                            setConfirmAll(false);
                          }}
                        >
                          すべて許可
                        </button>
                      </div>
                    </section>
                  )}
                </li>
              )}
              {tools.map((t) => {
                const s = staff(t);
                const c = toolCapability(kind, t.name);
                return (
                  <ToolRow
                    key={t.name}
                    t={t}
                    staff={s}
                    checked={on(t)}
                    who={on(t) || pending(s) ? usersText(s, t, org, roles) : "なし"}
                    disabled={pending(s) || (kind === "mcp" && (allOn || (!t.present && !toolOn(now, kind, t.name))))}
                    onChange={(v) => toggle(c, v)}
                    onOpen={() => setAt({ tool: c })}
                  />
                );
              })}
            </ul>
            {tools.length === 0 && <p className="muted small">Claude Code に{TOOL_KIND_LABEL[kind]}がありません。</p>}
            {removed.length > 0 && (
              <p className="list-foot">
                <button type="button" className="link" onClick={() => setAt({ removed: null })}>
                  削除済みの記録を見る（{removed.length}件）
                </button>
              </p>
            )}
          </>
        )}
        <ActionPlace slot={slot}>
          <span className="note-left" aria-live="polite">
            {draft
              ? "社員に使わせるものを変更しました"
              : saved
                ? "保存しました。次の実行から反映します"
                : "変更は次の実行から反映します"}
          </span>
          <button
            type="button"
            className="btn"
            disabled={!draft || busy === "save"}
            onClick={() => setDraft(undefined)}
          >
            元に戻す
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!draft || busy === "save"}
            onClick={() => void save()}
          >
            保存
          </button>
        </ActionPlace>
      </section>
    </>
  );
}

/** 1件を1行で示す。説明が長いときは1行で切り、「i」で全文を開く */
function ToolRow({
  t,
  staff,
  checked,
  who,
  disabled,
  onChange,
  onOpen,
}: {
  t: ClaudeTool;
  /** 社員が導入したものの記録。決まっていない間だけ、状態を示す */
  staff?: ToolInstall;
  checked: boolean;
  who: string;
  disabled: boolean;
  onChange(on: boolean): void;
  onOpen(): void;
}) {
  const note = [
    t.source === "claude.ai" ? "claude.ai から同期" : t.source === "connector" ? "claude.ai のコネクタ" : "",
    t.description || staff?.research?.purpose,
  ]
    .filter(Boolean)
    .join("。");
  const state = pending(staff) ? staff && TOOL_INSTALL_STATUS_LABEL[staff.status] : staff?.edited && "中身の変更あり";
  return (
    <li className="tool-item">
      <label className="cap-row tool-line">
        <input
          type="checkbox"
          className="chk"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="mono">{t.name}</span>
        {t.isNew && <span className="tool-tag">新規</span>}
        {state && <span className="tool-tag">{state}</span>}
        {!t.present && <span className="tool-tag warn">利用不可</span>}
        {(note || !t.present) && (
          <span className="tool-desc">{t.present ? note : "Claude Code で削除または無効にされています"}</span>
        )}
      </label>
      <span className="tool-who" title={`使う人：${who}`}>
        <span className="tool-who-h">使う人：</span>
        {who}
      </span>
      <button type="button" className="btn sm" aria-label={`${t.name}を開く`} onClick={onOpen}>
        開く
      </button>
    </li>
  );
}

/** 社員の詳細：役割から付いたスキル・プラグイン・MCP と、この社員だけ外すもの */
export function RoleToolsOff({
  e,
  roleTools,
  roleOff,
  locked,
  onEdit,
  onDirty,
  slot,
}: {
  e: EmployeeDetail;
  roleTools: ToolCapability[];
  /** 役割で外したスキルとプラグイン */
  roleOff: ToolCapability[];
  /** 社員の権限を変えている間は、先にそちらを保存する */
  locked: boolean;
  onEdit(on: boolean): void;
  onDirty(on: boolean): void;
  /** 「保存」を置く、画面の下の帯 */
  slot: HTMLElement | null;
}) {
  const view = useClaudeTools();
  const [draft, setDraft] = useState<ToolCapability[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const off = draft ?? e.toolsOff;
  const dirty = draft !== undefined;
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  const change = (next: ToolCapability[] | undefined) => {
    setDraft(next);
    onEdit(next !== undefined);
  };
  // 会社全体で使わせているスキルとプラグイン、役割から付いた MCP。いまはないものも、外したままのものは示す
  const given: ToolCapability[] = [
    ...(view.data?.tools ?? []).flatMap((t) =>
      isOffKind(t.kind) && t.present && view.data && toolOn(view.data, t.kind, t.name)
        ? [toolCapability(t.kind, t.name)]
        : [],
    ),
    ...roleTools,
  ];
  const list = [...new Set([...given, ...e.toolsOff])];
  if (!list.length)
    return view.error ? (
      <Notice text={view.error} />
    ) : (
      <p className="muted">{view.data ? "使えるものはありません。" : "読み込んでいます"}</p>
    );
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("PATCH", `/api/employees/${e.id}`, { toolsOff: off, version: e.version });
      change(undefined);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <ul className="tool-list">
        {list.map((c) => (
          <li key={c}>
            <label className="cap-row">
              <input
                type="checkbox"
                className="chk"
                checked={!off.includes(c) && !roleOff.includes(c)}
                disabled={e.dismissed || locked || roleOff.includes(c)}
                onChange={(ev) => change(ev.target.checked ? off.filter((x) => x !== c) : [...off, c])}
              />
              <span>{capabilityLabel(c)}</span>
              {roleOff.includes(c) ? (
                <span className="muted small">（役割で外しています）</span>
              ) : (
                !given.includes(c) && <span className="muted small">（いまは使えるものにありません）</span>
              )}
            </label>
          </li>
        ))}
      </ul>
      <Notice text={error} />
      {draft && (
        <ActionPlace slot={slot}>
          <span className="note-left">次の実行から反映します</span>
          <button type="button" className="btn" onClick={() => change(undefined)}>
            キャンセル
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
            保存
          </button>
        </ActionPlace>
      )}
    </div>
  );
}

export const onlyTools = (list: readonly Capability[]) => list.filter((c): c is ToolCapability => isToolCapability(c));
