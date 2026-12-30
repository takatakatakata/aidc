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
import { useId, useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { capabilityLabel, when } from "./labels.ts";
import { Notice, SectionHead } from "./ui.tsx";

// スキル・プラグイン・MCP（要件 Q125）：CEOが Claude Code に入れたスキル・プラグイン・MCP を、会社全体（設定 › アクセス権限）・
// 役割・社員で社員に使わせる。AIDC は名前だけを扱う

const KIND_NOTE: Record<ToolKind, string> = {
  skill: "~/.claude/skills に入れたものと、claude.ai から同期したもの",
  plugin: "Claude Code に入れたプラグイン",
  mcp: "Claude Code に足した MCP と、claude.ai のコネクタ",
};

/** 「すべて」を選ぶときに示すこと */
const ALL_RISK: Record<ToolKind, string> = {
  skill: "あなたが後から入れたスキルも、そのまま社員に許可します。スキルの手順に沿って、社員がコマンドなどを使います。",
  plugin:
    "あなたが後から入れたプラグインも、そのまま社員に許可します。プラグインには MCP やフックが入っていることがあり、社員の作業でも動きます。",
  mcp: "あなたが後から足した MCP とコネクタも、そのまま社員に許可します。社員が、つないだサービス（Slack・Google Drive など）を読み書きでき、確認なしで使います。",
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
 * 社員や役割に持たせる道具を選ぶ（権限の一覧の中の1行）。会社全体で使わせてよいものだけを選べ、種類ごとに「すべて」も選べる。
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
        <div className="cap-what">
          {view.data ? "設定 › Claude Code の「スキル・プラグイン・MCP」で許可すると選べます" : "読み込んでいます"}
        </div>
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

/** 設定 › Claude Code：社員に使わせてよいスキル・プラグイン・MCP（会社全体） */
export function CompanyTools() {
  const view = useClaudeTools();
  const [draft, setDraft] = useState<ToolCapability[]>();
  const [confirmAll, setConfirmAll] = useState<ToolKind>();
  const [busy, setBusy] = useState<"save" | "scan">();
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const data = view.data;
  const allowed = draft ?? data?.allowed ?? [];
  const changed = draft !== undefined && JSON.stringify([...draft].sort()) !== JSON.stringify(data?.allowed ?? []);
  const toggle = (c: ToolCapability, on: boolean) =>
    setDraft(on ? [...allowed.filter((x) => x !== c), c] : allowed.filter((x) => x !== c));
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
      await view.reload();
    } catch (e) {
      setError(errorText(e));
      setStale(e instanceof ApiError && e.stale);
    } finally {
      setBusy(undefined);
    }
  };
  const newCount = data?.tools.filter((t) => t.isNew).length ?? 0;
  return (
    <section className="section" aria-labelledby="cc-tools-h">
      <SectionHead
        id="cc-tools-h"
        title="スキル・プラグイン・MCP"
        note="あなたが Claude Code に入れたもののうち、社員に許可するものです。"
        more={
          <ul>
            <li>ここで選んだものを、役割と社員ごとに付けます（人事の役割管理と社員の詳細）。</li>
            <li>MCP とプラグインは、外部への送信を「権限のとおり」にしているときだけ使えます。</li>
            <li>AIDC は名前だけを読み、MCP の設定やつなぐための合言葉は読みません。</li>
            <li>あなたの許可の決まり・フック・CLAUDE.md は、社員に混ぜません。</li>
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
          新しく見つかった道具が{newCount}つあります。選ぶまで、どの社員にも許可しません。
        </p>
      )}
      {data &&
        TOOL_KINDS.map((kind) => {
          const tools = data.tools.filter((t) => t.kind === kind);
          const allCap = toolCapability(kind, "*");
          const allOn = allowed.includes(allCap);
          const missing = allowed.filter((c) => {
            const t = splitToolCapability(c);
            return t?.kind === kind && t.name !== "*" && !tools.some((x) => x.name === t.name && x.present);
          });
          return (
            <fieldset key={kind} className="tool-kind">
              <legend>{TOOL_KIND_LABEL[kind]}</legend>
              <p className="muted small">{KIND_NOTE[kind]}</p>
              <label className="cap-row">
                <input
                  type="checkbox"
                  className="chk"
                  checked={allOn}
                  onChange={(e) => (e.target.checked ? setConfirmAll(kind) : toggle(allCap, false))}
                />
                <span>すべて（あなたが後から入れたものも）</span>
              </label>
              {confirmAll === kind && (
                <section className="risk-confirm" aria-label={`${TOOL_KIND_LABEL[kind]}をすべて許可する前の確認`}>
                  <p>{ALL_RISK[kind]}</p>
                  <div className="row-actions">
                    <button type="button" className="btn sm" onClick={() => setConfirmAll(undefined)}>
                      キャンセル
                    </button>
                    <button
                      type="button"
                      className="btn sm primary"
                      onClick={() => {
                        toggle(allCap, true);
                        setConfirmAll(undefined);
                      }}
                    >
                      すべて許可
                    </button>
                  </div>
                </section>
              )}
              {kind === "mcp" && (
                <div className="tool-scan">
                  <span className="muted small">
                    {data.mcpScannedAt ? `最後に探した時刻：${when(data.mcpScannedAt)}` : "まだ探していません"}
                  </span>
                  <button type="button" className="btn sm" disabled={busy === "scan"} onClick={() => void scan()}>
                    {busy === "scan" ? "探しています" : "MCP を探す"}
                  </button>
                </div>
              )}
              {tools.length === 0 && missing.length === 0 ? (
                <p className="muted small">見つかりません。</p>
              ) : (
                <ul className="tool-list">
                  {tools.map((t) => (
                    <ToolRow
                      key={t.name}
                      t={t}
                      checked={allOn || allowed.includes(toolCapability(kind, t.name))}
                      disabled={allOn || (!t.present && !allowed.includes(toolCapability(kind, t.name)))}
                      onChange={(on) => toggle(toolCapability(kind, t.name), on)}
                    />
                  ))}
                </ul>
              )}
            </fieldset>
          );
        })}
      <div className="row-end">
        {changed && (
          <button type="button" className="btn" onClick={() => setDraft(undefined)}>
            元に戻す
          </button>
        )}
        <button
          type="button"
          className="btn primary"
          disabled={!changed || busy === "save"}
          onClick={() => void save()}
        >
          道具の選択を保存
        </button>
      </div>
    </section>
  );
}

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
  const id = useId();
  const note = [
    t.source === "claude.ai" ? "claude.ai から同期" : t.source === "connector" ? "claude.ai のコネクタ" : "",
    t.description,
  ]
    .filter(Boolean)
    .join("。");
  return (
    <li>
      <label className="cap-row">
        <input
          type="checkbox"
          className="chk"
          checked={checked}
          disabled={disabled}
          aria-describedby={note ? id : undefined}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="mono">{t.name}</span>
        {t.isNew && <span className="tool-tag">新しく見つかった</span>}
        {!t.present && <span className="tool-tag warn">見つからない</span>}
      </label>
      {note && (
        <div id={id} className="cap-what clamp">
          {note}
        </div>
      )}
    </li>
  );
}

/** 社員の詳細：役割から付いた道具と、この社員だけ外す道具 */
export function RoleToolsOff({ e, roleTools }: { e: EmployeeDetail; roleTools: ToolCapability[] }) {
  const [draft, setDraft] = useState<ToolCapability[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const off = draft ?? e.toolsOff;
  if (!roleTools.length && !e.toolsOff.length) return <span className="muted">役割に付いた道具はありません</span>;
  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("PATCH", `/api/employees/${e.id}`, { toolsOff: off, version: e.version });
      setDraft(undefined);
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
                disabled={e.dismissed}
                onChange={(ev) => setDraft(ev.target.checked ? off.filter((x) => x !== c) : [...off, c])}
              />
              <span>{capabilityLabel(c)}</span>
              {!roleTools.includes(c) && <span className="muted small">（役割から外れています）</span>}
            </label>
          </li>
        ))}
      </ul>
      <Notice text={error} />
      {draft && (
        <div className="row-end">
          <button type="button" className="btn" onClick={() => setDraft(undefined)}>
            キャンセル
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void save()}>
            保存
          </button>
        </div>
      )}
      <div className="muted small">チェックを外すと、この社員だけ使わなくなります。</div>
    </div>
  );
}

export const onlyTools = (list: readonly Capability[]) => list.filter((c): c is ToolCapability => isToolCapability(c));
