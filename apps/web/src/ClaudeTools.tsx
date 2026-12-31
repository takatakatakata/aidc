import {
  type Capability,
  type ClaudeTool,
  type ClaudeToolsView,
  type EmployeeDetail,
  isToolCapability,
  splitToolCapability,
  TOOL_KIND_LABEL,
  TOOL_KINDS,
  type ToolCapability,
  type ToolKind,
  toolCapability,
} from "@aidc/shared";
import { useEffect, useId, useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { capabilityLabel, when } from "./labels.ts";
import { ActionPlace, Notice, SectionHead, WithMore } from "./ui.tsx";

// スキル・プラグイン・MCP（要件 Q125）：CEOが Claude Code に入れたスキル・プラグイン・MCP を、会社全体（設定 › ツール）・
// 役割・社員で社員に使わせる。AIDC は名前だけを扱う

const KIND_NOTE: Record<ToolKind, string> = {
  skill: "社員は、スキルの手順に沿ってコマンドなどを実行します",
  plugin: "プラグインの MCP やフックは、社員の作業でも動きます",
  mcp: "社員は、接続先のサービスを確認なしで読み書きできます",
};

/** 「すべて」を選ぶときに示すこと */
const ALL_RISK: Record<ToolKind, string> = {
  skill: "今後あなたが追加するスキルも、自動で社員に許可します。社員は、スキルの手順に沿ってコマンドなどを実行します。",
  plugin:
    "今後あなたが追加するプラグインも、自動で社員に許可します。プラグインに含まれる MCP やフックは、社員の作業でも動きます。",
  mcp: "今後あなたが追加する MCP とコネクタも、自動で社員に許可します。社員は、接続先のサービス（Slack・Google Drive など）を確認なしで読み書きできます。",
};

export const useClaudeTools = () => useLive<ClaudeToolsView>("/api/claude-tools", ["settings"]);

/** 設定の値（JSON の並び）から、使わせてよい道具の名前を取り出す */
export function toolNamesOf(v: string): string[] {
  try {
    const list = JSON.parse(v) as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** 設定の変更の記録に出す文 */
export function toolsText(v: string) {
  try {
    const list = JSON.parse(v) as string[];
    return list.length ? list.map(capabilityLabel).join("、") : "なし";
  } catch {
    return v;
  }
}

/** 会社全体で使わせてよい名前（その種類で「すべて」なら、いま見つかっているものすべて）と、見つからないもの */
export function choicesOf(view: ClaudeToolsView | undefined, kind: ToolKind) {
  if (!view) return { names: [] as string[], missing: [] as string[], all: false };
  const present = view.tools.filter((t) => t.kind === kind && t.present).map((t) => t.name);
  const all = view.allowed.includes(toolCapability(kind, "*"));
  const picked = view.allowed.flatMap((c) => {
    const t = splitToolCapability(c);
    return t && t.kind === kind && t.name !== "*" ? [t.name] : [];
  });
  return {
    names: all ? present : picked.filter((n) => present.includes(n)),
    missing: all ? [] : picked.filter((n) => !present.includes(n)),
    all,
  };
}

/**
 * 社員や役割に付与するものを選ぶ（権限の一覧の中の1行）。会社全体で使わせてよいものだけを選べ、種類ごとに「すべて」も選べる。
 * value には、ほかの権限が混ざっていてよい（道具だけを入れ替える）
 */
export function ToolChecks({
  value,
  onChange,
  title = "スキル・プラグイン・MCP",
}: {
  value: readonly Capability[];
  onChange(next: Capability[]): void;
  title?: string;
}) {
  const view = useClaudeTools();
  const id = useId();
  const kinds = TOOL_KINDS.map((k) => ({ kind: k, ...choicesOf(view.data, k) })).filter(
    (k) => k.names.length || k.missing.length || value.some((c) => splitToolCapability(c)?.kind === k.kind),
  );
  const toggle = (c: Capability, on: boolean) => onChange(on ? [...value, c] : value.filter((x) => x !== c));
  return (
    <li>
      <span className="cap-row">
        <span className="cap-name">{title}</span>
      </span>
      {!kinds.length && (
        <div className="cap-what">{view.data ? "設定 › ツールで許可すると選べます" : "読み込んでいます"}</div>
      )}
      {kinds.map((k) => {
        const all = toolCapability(k.kind, "*");
        const allOn = value.includes(all);
        const extra = value.filter((c) => {
          const t = splitToolCapability(c);
          return t?.kind === k.kind && t.name !== "*" && !k.names.includes(t.name);
        });
        return (
          <fieldset key={k.kind} className="tool-group">
            <legend>{TOOL_KIND_LABEL[k.kind]}</legend>
            <label className="cap-row">
              <input type="checkbox" className="chk" checked={allOn} onChange={(e) => toggle(all, e.target.checked)} />
              <span>すべて（許可したもの{k.all ? "。あなたが後から入れたものも" : ""}）</span>
            </label>
            {!allOn && (
              <div className="tool-names">
                {[...k.names, ...extra.map((c) => splitToolCapability(c)?.name ?? "")].map((n) => {
                  const c = toolCapability(k.kind, n);
                  const gone = !k.names.includes(n);
                  return (
                    <label key={n} className="cap-row">
                      <input
                        type="checkbox"
                        className="chk"
                        checked={value.includes(c)}
                        aria-describedby={gone ? `${id}-${k.kind}-gone` : undefined}
                        onChange={(e) => toggle(c, e.target.checked)}
                      />
                      <span className="mono">{n}</span>
                      {gone && <span className="muted small">（許可したものにないか、見つかりません）</span>}
                    </label>
                  );
                })}
              </div>
            )}
          </fieldset>
        );
      })}
    </li>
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
}: {
  initial: ToolKind;
  draft: ToolCapability[] | undefined;
  setDraft(d: ToolCapability[] | undefined): void;
  slot: HTMLElement | null;
}) {
  const view = useClaudeTools();
  const [kind, setKind] = useState<ToolKind>(initial);
  const [confirmAll, setConfirmAll] = useState(false);
  const [busy, setBusy] = useState<"save" | "scan">();
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [saved, setSaved] = useState(false);
  const data = view.data;
  const allowed = draft ?? data?.allowed ?? [];
  const change = (next: ToolCapability[]) => {
    setSaved(false);
    setDraft(JSON.stringify([...next].sort()) === JSON.stringify([...(data?.allowed ?? [])].sort()) ? undefined : next);
  };
  const toggle = (c: ToolCapability, on: boolean) =>
    change(on ? [...allowed.filter((x) => x !== c), c] : allowed.filter((x) => x !== c));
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
      await call("PUT", "/api/claude-tools", { allowed, version: data.version });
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
  const newCount = data?.tools.filter((t) => t.isNew).length ?? 0;
  const tools = data?.tools.filter((t) => t.kind === kind) ?? [];
  const allCap = toolCapability(kind, "*");
  const allOn = allowed.includes(allCap);
  const isOn = (k: ToolKind, name: string) =>
    allowed.includes(toolCapability(k, "*")) || allowed.includes(toolCapability(k, name));
  return (
    <section className="section" aria-labelledby="cc-tools-h">
      <SectionHead
        id="cc-tools-h"
        title="スキル・プラグイン・MCP"
        note="あなたの Claude Code から、社員に許可するものを選びます。使うには、役割か社員への付与も必要です。"
        more={
          <ul>
            <li>付与は、「人事」の役割と社員の詳細で行います。</li>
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
      {newCount > 0 && (
        <p className="tool-new-note" role="status">
          新規が{newCount}件あります。許可するまで、社員は使えません。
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
              {tools.length}件中{tools.filter((t) => isOn(kind, t.name)).length}件を許可。{KIND_NOTE[kind]}。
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
          <ul className="tool-list" aria-label={TOOL_KIND_LABEL[kind]}>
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
                <section className="risk-confirm" aria-label={`${TOOL_KIND_LABEL[kind]}をすべて許可する前の確認`}>
                  <p>{ALL_RISK[kind]}</p>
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
            {tools.map((t) => (
              <ToolRow
                key={t.name}
                t={t}
                checked={isOn(kind, t.name)}
                disabled={allOn || (!t.present && !isOn(kind, t.name))}
                onChange={(on) => toggle(toolCapability(kind, t.name), on)}
              />
            ))}
          </ul>
          {tools.length === 0 && <p className="muted small">Claude Code に{TOOL_KIND_LABEL[kind]}がありません。</p>}
        </>
      )}
      <ActionPlace slot={slot}>
        <span className="note-left" aria-live="polite">
          {draft
            ? "許可する対象を変更しました"
            : saved
              ? "保存しました。次の実行から反映します"
              : "変更は次の実行から反映します"}
        </span>
        <button type="button" className="btn" disabled={!draft || busy === "save"} onClick={() => setDraft(undefined)}>
          元に戻す
        </button>
        <button type="button" className="btn primary" disabled={!draft || busy === "save"} onClick={() => void save()}>
          保存
        </button>
      </ActionPlace>
    </section>
  );
}

/** 1件を1行で示す。説明が長いときは1行で切り、「i」で全文を開く */
function ToolRow({
  t,
  checked,
  disabled,
  onChange,
}: {
  t: ClaudeTool;
  checked: boolean;
  disabled: boolean;
  onChange(on: boolean): void;
}) {
  const note = [
    t.source === "claude.ai" ? "claude.ai から同期" : t.source === "connector" ? "claude.ai のコネクタ" : "",
    t.description,
  ]
    .filter(Boolean)
    .join("。");
  return (
    <li>
      <WithMore more={note.length > 40 ? note : undefined}>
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
          {!t.present && <span className="tool-tag warn">利用不可</span>}
          {(note || !t.present) && (
            <span className="tool-desc">{t.present ? note : "Claude Code で削除または無効にされています"}</span>
          )}
        </label>
      </WithMore>
    </li>
  );
}

/** 社員の詳細：役割から付いたスキル・プラグイン・MCP と、この社員だけ外すもの */
export function RoleToolsOff({
  e,
  roleTools,
  locked,
  onEdit,
  onDirty,
  slot,
}: {
  e: EmployeeDetail;
  roleTools: ToolCapability[];
  /** 社員の権限を変えている間は、先にそちらを保存する */
  locked: boolean;
  onEdit(on: boolean): void;
  onDirty(on: boolean): void;
  /** 「保存」を置く、画面の下の帯 */
  slot: HTMLElement | null;
}) {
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
  if (!roleTools.length && !e.toolsOff.length) return <p className="muted">役割に設定したものはありません。</p>;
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
        {[...new Set([...roleTools, ...e.toolsOff])].map((c) => (
          <li key={c}>
            <label className="cap-row">
              <input
                type="checkbox"
                className="chk"
                checked={!off.includes(c)}
                disabled={e.dismissed || locked}
                onChange={(ev) => change(ev.target.checked ? off.filter((x) => x !== c) : [...off, c])}
              />
              <span>{capabilityLabel(c)}</span>
              {!roleTools.includes(c) && <span className="muted small">（役割から外れています）</span>}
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
