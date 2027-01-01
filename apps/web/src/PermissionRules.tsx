import {
  type ClaudeToolsView,
  type CommandUse,
  type McpRule,
  type McpServerView,
  mcpServerLabel,
  PERMISSION_ACTION_LABEL,
  PERMISSION_STRICTNESS,
  type PermissionAction,
  type PermissionRule,
  type PermissionRules,
  type ProjectDetail,
  type RuleScope,
  STANDARD_TRIALS,
  type StandardTrial,
} from "@aidc/shared";
import { type ReactNode, useId, useRef, useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { toolOn } from "./ClaudeTools.tsx";
import { useApp, usePlainGuard } from "./context.tsx";
import { isPhone } from "./phone.ts";
import { EditButtons, SettingRow } from "./SettingRow.tsx";
import { Notice, OpenRow, RadioList, SectionHead, Sheet, SideNav, TabBar } from "./ui.tsx";

// 許可ルール（Q135）、サンドボックスの外で動かすコマンド（Q136）、標準で試す（Q137）

const ACTIONS: PermissionAction[] = ["mode", "allow", "ask", "deny"];
const SCOPE_NAME: Record<RuleScope, string> = { company: "会社全体", employee: "社員", project: "プロジェクト" };

const pathOf = (scope: RuleScope, id = "") =>
  `/api/permission-rules/${scope}${id ? `?id=${encodeURIComponent(id)}` : ""}`;
export const useRules = (scope: RuleScope, id?: string) =>
  useLive<PermissionRules>(pathOf(scope, id), ["settings", "org", "projects"]);

const countText = ({ rules, mcp }: Pick<PermissionRules, "rules" | "mcp">) => {
  const outside = rules.filter((r) => r.outside).length;
  const parts = [
    rules.length && `コマンド ${rules.length}件${outside ? `（サンドボックスの外 ${outside}件）` : ""}`,
    mcp.length && `MCP ${mcp.length}件`,
  ].filter(Boolean);
  return parts.length ? parts.join("、") : "ルールはありません";
};

/** 許可ルールの画面を開く1行（設定 › 権限、社員の詳細） */
export function RulesRow({ scope, id = "", name }: { scope: RuleScope; id?: string; name: string }) {
  const { nav } = useApp();
  const r = useRules(scope, id);
  return (
    <OpenRow
      name={name}
      note={r.error ?? (r.data && countText(r.data))}
      label={`${name}を開く`}
      k={`rules-${scope}`}
      onOpen={() => nav.open({ kind: "rules", scope, id })}
    />
  );
}

/** プロジェクトの設定の1行 */
export function ProjectRulesRow({ projectId }: { projectId: string }) {
  const { nav } = useApp();
  const r = useRules("project", projectId);
  return (
    <SettingRow
      label="許可ルール"
      value={r.error ?? (r.data ? countText(r.data) : "")}
      action={
        <button
          type="button"
          className="btn sm"
          aria-label="許可ルールを開く"
          onClick={() => nav.open({ kind: "rules", scope: "project", id: projectId })}
        >
          開く
        </button>
      }
    />
  );
}

const NO_RULE: PermissionRule = { pattern: "", action: "mode", outside: false };
const base = (c: string) => c.replace(/(?: |:)\*$/, "");
/** ほかの所の、より強いルールに負けるか（同じか、より広い書き方のとき） */
function beatenBy(r: PermissionRule, others: PermissionRules["others"]): string | undefined {
  if (r.action === "mode") return;
  for (const o of others)
    for (const x of o.rules)
      if (
        PERMISSION_STRICTNESS[x.action] > PERMISSION_STRICTNESS[r.action] &&
        base(r.pattern).startsWith(base(x.pattern))
      )
        return `${o.scope === "company" ? "会社全体" : `社員「${o.name}」`}の「${PERMISSION_ACTION_LABEL[x.action]}」が優先されます`;
}

type RulesTab = "command" | "mcp";
const RULES_TABS: [RulesTab, string][] = [
  ["command", "コマンド"],
  ["mcp", "MCP"],
];

export function RulesSheet({
  scope,
  id = "",
  mcp: openMcp,
  onBack,
}: {
  scope: RuleScope;
  id?: string;
  /** 初めに開く MCP */
  mcp?: string;
  onBack?: () => void;
}) {
  const { nav } = useApp();
  const res = useRules(scope, id);
  const uses = useLive<CommandUse[]>("/api/command-uses", ["settings"]);
  const tabsId = useId();
  const [tab, setTab] = useState<RulesTab>(openMcp === undefined ? "command" : "mcp");
  const [server, setServer] = useState(openMcp);
  const [draft, setDraft] = useState<PermissionRule[]>();
  const [mcpDraft, setMcpDraft] = useState<McpRule[]>();
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<{ text: string; stale: boolean }>();
  const addButton = useRef<HTMLButtonElement>(null);
  const phone = isPhone();
  const data = res.data;
  const was = data?.rules ?? [];
  const rules = draft ?? was;
  const mcpWas = data?.mcp ?? [];
  const mcp = mcpDraft ?? mcpWas;
  const cmdDirty = draft !== undefined && JSON.stringify(draft) !== JSON.stringify(was);
  const mcpDirty = mcpDraft !== undefined && mcpKey(mcpDraft) !== mcpKey(mcpWas);
  const dirty = cmdDirty || mcpDirty;
  usePlainGuard(dirty || adding);
  const hasOutside = scope !== "employee";
  const cols = hasOutside ? 7 : 6;
  const wasOf = (pattern: string) => was.find((r) => r.pattern === pattern) ?? NO_RULE;
  // スマホ・タブレットでは、保存済みの値より緩める選択を押せない（実行サービスも断る。Q135 (6)）
  const loosens = (pattern: string, a: PermissionAction) =>
    phone && PERMISSION_STRICTNESS[a] < PERMISSION_STRICTNESS[wasOf(pattern).action];
  const edit = (next: PermissionRule[]) => {
    setSaved(false);
    setError(undefined);
    setDraft(next);
  };
  const change = (i: number, v: Partial<PermissionRule>) => edit(rules.map((r, n) => (n === i ? { ...r, ...v } : r)));
  const reset = () => {
    setDraft(undefined);
    setMcpDraft(undefined);
    setError(undefined);
  };
  const save = async () => {
    if (!data) return;
    setBusy(true);
    setError(undefined);
    try {
      await call("PUT", pathOf(scope, id), { rules, mcp, version: data.version });
      await res.reload();
      setDraft(undefined);
      setMcpDraft(undefined);
      setSaved(true);
    } catch (e) {
      setError({ text: errorText(e), stale: e instanceof ApiError && e.stale });
    } finally {
      setBusy(false);
    }
  };
  const closeForm = () => {
    setAdding(false);
    requestAnimationFrame(() => addButton.current?.focus());
  };

  const head = (
    <thead>
      <tr>
        <th>コマンド</th>
        {hasOutside && <th className="c o">サンドボックスの外で動かす</th>}
        {ACTIONS.map((a) => (
          <th key={a} className={a === "mode" ? "c w" : "c"}>
            {PERMISSION_ACTION_LABEL[a]}
          </th>
        ))}
        <th className="x">
          <span className="sr-only">操作</span>
        </th>
      </tr>
    </thead>
  );
  const others = data?.others.filter((o) => o.rules.length) ?? [];
  const servers = data?.servers ?? [];
  const now = servers.find((s) => s.name === server) ?? servers[0];
  const phoneLead = phone && (
    <p className="rule-lead">ここでは、制限を強める変更だけができます。緩める変更はPCで行います。</p>
  );

  return (
    <Sheet
      title="許可ルール"
      sub={data && (scope === "company" ? "会社全体" : `${SCOPE_NAME[scope]}「${data.name}」`)}
      onClose={nav.close}
      onBack={onBack}
      wide
      className="rules"
      tabs={
        <TabBar<RulesTab>
          id={tabsId}
          label="許可ルールの種類"
          tabs={RULES_TABS}
          value={tab}
          marked={new Set([...(cmdDirty ? ["command" as const] : []), ...(mcpDirty ? ["mcp" as const] : [])])}
          onChange={setTab}
        />
      }
      side={
        tab === "mcp" && now
          ? {
              id: `${tabsId}-mcp`,
              value: `${servers.indexOf(now)}`,
              nav: (
                <SideNav
                  id={`${tabsId}-mcp`}
                  label="MCP"
                  // 名前には空きが入りうるため、番号で見分ける（id に使う）
                  groups={[servers.map((s, i) => [`${i}`, mcpServerLabel(s.name)] as const)]}
                  value={`${servers.indexOf(now)}`}
                  onChange={(i) => setServer(servers[Number(i)]?.name)}
                />
              ),
            }
          : undefined
      }
      footer={
        data && (
          <>
            {error ? (
              <span className="note-left foot-error" role="alert">
                {error.text}
                {error.stale && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => {
                      reset();
                      void res.reload();
                    }}
                  >
                    最新の状態に更新
                  </button>
                )}
              </span>
            ) : (
              <span className="note-left" aria-live="polite">
                {saved && !dirty
                  ? "保存しました。次に社員が動くときから反映します"
                  : "変更は、次に社員が動くときから反映します"}
              </span>
            )}
            <button type="button" className="btn" disabled={!dirty || busy} onClick={reset}>
              元に戻す
            </button>
            <button type="button" className="btn primary" disabled={!dirty || busy} onClick={() => void save()}>
              保存
            </button>
          </>
        )
      }
    >
      <Notice text={res.error ?? uses.error} />
      {data && tab === "mcp" && !now && (
        <p className="muted">
          社員に許可している MCP はありません。設定 › ツールで許可すると、ここで操作ごとに決められます。
        </p>
      )}
      {data && tab === "mcp" && now && (
        <>
          {phoneLead}
          <McpRules
            key={now.name}
            server={now}
            rules={mcp}
            was={phone ? mcpWas : undefined}
            others={data.others}
            onChange={(next) => {
              setSaved(false);
              setError(undefined);
              setMcpDraft(next);
            }}
          />
        </>
      )}
      {data && tab === "command" && (
        <>
          {phoneLead}
          <p className="rule-lead">
            重なったときは、禁止・確認・許可の順に優先します。どこで決めたルールでも同じです。
          </p>
          <table className="t rule-t">
            {head}
            <tbody>
              {rules.length === 0 && (
                <tr>
                  <td colSpan={cols} className="muted all">
                    ルールはまだありません。すべて権限モードに従います。
                  </td>
                </tr>
              )}
              {rules.map((r, i) => (
                <RuleRow
                  key={r.pattern}
                  rule={r}
                  hasOutside={hasOutside}
                  why={beatenBy(r, others)}
                  off={(a) => loosens(r.pattern, a)}
                  outsideOff={r.action === "deny" || (phone && !wasOf(r.pattern).outside)}
                  onChange={(v) => change(i, v)}
                  onRemove={loosens(r.pattern, "mode") ? undefined : () => edit(rules.filter((_, n) => n !== i))}
                />
              ))}
              {others.map((o) => (
                <OtherRules key={`${o.scope}-${o.name}`} group={o} hasOutside={hasOutside} cols={cols} />
              ))}
            </tbody>
          </table>
          {adding ? (
            <RuleForm
              uses={uses.data ?? []}
              canOutside={hasOutside && !phone}
              phone={phone}
              have={rules.map((r) => r.pattern)}
              onCancel={closeForm}
              onAdd={(list) => {
                edit([...rules, ...list]);
                closeForm();
              }}
            />
          ) : (
            <div className="rule-add">
              <button type="button" className="btn" ref={addButton} onClick={() => setAdding(true)}>
                コマンドを追加
              </button>
            </div>
          )}
          <p className="muted small rule-limit">
            ルールが見るのは、社員が実行するコマンドの文字だけです。スクリプトの中のコマンドには効きません。
          </p>
        </>
      )}
    </Sheet>
  );
}

// ── MCP の操作（Q135 (3)） ───────────────────────

const mcpKey = (list: McpRule[]) => JSON.stringify(list.map((r) => [r.server, r.tool, r.action]).sort());
const actionOf = (list: McpRule[], server: string, tool: string): PermissionAction =>
  list.find((r) => r.server === server && r.tool === tool)?.action ?? "mode";

/** 1つの MCP の全体と、操作ごとの扱い。was はスマホ・タブレットで、緩める選択を押せなくするための保存済みの値 */
function McpRules({
  server: s,
  rules,
  was,
  others,
  onChange,
}: {
  server: McpServerView;
  rules: McpRule[];
  was?: McpRule[];
  others: PermissionRules["others"];
  onChange(next: McpRule[]): void;
}) {
  const name = useId();
  const label = mcpServerLabel(s.name);
  const whole = actionOf(rules, s.name, "");
  const set = (tool: string, action: PermissionAction) =>
    onChange([
      ...rules.filter(
        (r) =>
          r.server !== s.name ||
          (r.tool !== tool &&
            // 全体を「確認」か「禁止」にすると、操作ごとの「許可」は効かないため外す
            !(tool === "" && action !== "mode" && r.action === "allow")),
      ),
      ...(action === "mode" ? [] : [{ server: s.name, tool, action }]),
    ]);
  const off = (tool: string, a: PermissionAction) =>
    was !== undefined && PERMISSION_STRICTNESS[a] < PERMISSION_STRICTNESS[actionOf(was, s.name, tool)];
  /** ほかの所の、より強いルール（その操作か、この MCP 全体） */
  const beaten = (tool: string, mine: PermissionAction) => {
    for (const o of others)
      for (const r of o.mcp)
        if (
          r.server === s.name &&
          (r.tool === "" || r.tool === tool) &&
          PERMISSION_STRICTNESS[r.action] > PERMISSION_STRICTNESS[mine]
        )
          return `${o.scope === "company" ? "会社全体" : `社員「${o.name}」`}の「${PERMISSION_ACTION_LABEL[r.action]}」が優先されます`;
  };
  const wholeWhy = beaten("", whole);
  return (
    <section className="section">
      <SectionHead
        title={label}
        note={
          s.plugin
            ? `プラグイン「${s.plugin}」の MCP です。`
            : s.connector
              ? "claude.ai のコネクタです。"
              : "Claude Code に追加した MCP です。"
        }
      />
      <div className="mcp-all">
        <p className="muted small">この MCP 全体</p>
        <div className="opts" role="radiogroup" aria-label={`${label}全体`}>
          {(["mode", "ask", "deny"] as const).map((a) => (
            <label key={a}>
              <input
                type="radio"
                name={`${name}-all`}
                checked={whole === a}
                disabled={off("", a)}
                onChange={() => set("", a)}
              />
              {PERMISSION_ACTION_LABEL[a]}
            </label>
          ))}
        </div>
        {wholeWhy && <p className="why">{wholeWhy}</p>}
        {whole === "ask" && <p className="muted small">すべての操作で確認します。操作ごとの「許可」は選べません。</p>}
        {whole === "deny" && <p className="muted small">社員は、この MCP を使えません。</p>}
      </div>
      {s.tools.length === 0 ? (
        <p className="muted">
          操作の一覧は、社員がこの MCP を一度使うと表示されます。それまでは、全体だけを決められます。
        </p>
      ) : (
        <table className="t rule-t">
          <thead>
            <tr>
              <th>操作</th>
              {ACTIONS.map((a) => (
                <th key={a} className={a === "mode" ? "c w" : "c"}>
                  {PERMISSION_ACTION_LABEL[a]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {s.tools.map((t) => {
              const mine = actionOf(rules, s.name, t);
              const why = wholeWhy ? undefined : beaten(t, mine);
              return (
                <tr key={t}>
                  <td>
                    <span className="code">{t}</span>
                    {why && <span className="why">{why}</span>}
                  </td>
                  {ACTIONS.map((a) => (
                    <td key={a} className="c">
                      <label data-l={PERMISSION_ACTION_LABEL[a]}>
                        <input
                          type="radio"
                          name={`${name}-${t}`}
                          checked={mine === a}
                          disabled={whole === "deny" || (whole === "ask" && a === "allow") || off(t, a)}
                          aria-label={`${t}：${PERMISSION_ACTION_LABEL[a]}`}
                          onChange={() => set(t, a)}
                        />
                      </label>
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

/** 会社全体のルールのまとめ（設定 › ツールの MCP の行） */
export function mcpSummary(rules: McpRule[], server: string): string {
  const mine = rules.filter((r) => r.server === server);
  const whole = mine.find((r) => !r.tool);
  if (whole) return `全体を${PERMISSION_ACTION_LABEL[whole.action]}`;
  const n = (["allow", "ask", "deny"] as const).flatMap((a) => {
    const c = mine.filter((r) => r.action === a).length;
    return c ? [`${PERMISSION_ACTION_LABEL[a]} ${c}件`] : [];
  });
  return n.length ? n.join("、") : "権限モードに従う";
}

function RuleRow({
  rule: r,
  hasOutside,
  why,
  off,
  outsideOff,
  onChange,
  onRemove,
  fixed,
}: {
  rule: PermissionRule;
  hasOutside: boolean;
  why?: string;
  off?: (a: PermissionAction) => boolean;
  outsideOff?: boolean;
  onChange?: (v: Partial<PermissionRule>) => void;
  onRemove?: () => void;
  /** ほかの所のルール（見るだけ） */
  fixed?: boolean;
}) {
  const name = useId();
  return (
    <tr className={fixed ? "from" : undefined}>
      <td>
        <span className="code">{r.pattern}</span>
        {why && <span className="why">{why}</span>}
      </td>
      {hasOutside && (
        <td className="c o">
          <label data-l="サンドボックスの外で動かす">
            <input
              type="checkbox"
              checked={r.outside}
              disabled={fixed || outsideOff}
              aria-label={`${r.pattern}をサンドボックスの外で動かす`}
              onChange={(e) => onChange?.({ outside: e.target.checked })}
            />
          </label>
        </td>
      )}
      {ACTIONS.map((a) => (
        <td key={a} className="c">
          <label data-l={PERMISSION_ACTION_LABEL[a]}>
            <input
              type="radio"
              name={name}
              checked={r.action === a}
              disabled={fixed || off?.(a)}
              aria-label={`${r.pattern}：${PERMISSION_ACTION_LABEL[a]}`}
              onChange={() => onChange?.({ action: a, ...(a === "deny" && { outside: false }) })}
            />
          </label>
        </td>
      ))}
      <td className="x">
        {!fixed && (
          <button
            type="button"
            className="btn sm"
            disabled={!onRemove}
            aria-label={`${r.pattern}のルールを外す`}
            onClick={onRemove}
          >
            外す
          </button>
        )}
      </td>
    </tr>
  );
}

function OtherRules({
  group: o,
  hasOutside,
  cols,
}: {
  group: PermissionRules["others"][number];
  hasOutside: boolean;
  cols: number;
}) {
  return (
    <>
      <tr className="grp">
        <td colSpan={cols}>
          {o.scope === "company" ? "会社全体" : `社員「${o.name}」`}のルール（ここでは変更できません）
        </td>
      </tr>
      {o.rules.map((r) => (
        <RuleRow key={r.pattern} rule={r} hasOutside={hasOutside} fixed />
      ))}
    </>
  );
}

function RuleForm({
  uses,
  canOutside,
  phone,
  have,
  onAdd,
  onCancel,
}: {
  uses: CommandUse[];
  canOutside: boolean;
  phone: boolean;
  have: string[];
  onAdd(list: PermissionRule[]): void;
  onCancel(): void;
}) {
  const id = useId();
  const [use, setUse] = useState(uses[0]?.key ?? "");
  const [text, setText] = useState("");
  const [outside, setOutside] = useState(canOutside);
  const [action, setAction] = useState<PermissionAction>("ask");
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const picked = uses.find((u) => u.key === use);
  const add = () => {
    const list = picked ? picked.commands : [text.trim()];
    if (!list[0]) {
      setError("コマンドを入力してください");
      input.current?.focus();
      return;
    }
    const fresh = list.filter((c) => !have.includes(c));
    if (!fresh.length) return setError("すでに一覧にあります");
    onAdd(fresh.map((pattern) => ({ pattern, action, outside })));
  };
  const choices: { value: PermissionAction; label: string; note: string; disabled?: boolean }[] = [
    outside
      ? { value: "mode", label: "権限モードに従う", note: "Auto では、確認なしで通ることが多くなります。" }
      : { value: "deny", label: "禁止", note: "社員は実行できません。" },
    { value: "allow", label: "許可", note: "確認なしで通します。", disabled: phone },
    { value: "ask", label: "確認", note: "Auto でも、必ずCEOに確認します。" },
  ];
  const sorted = ACTIONS.flatMap((a) => choices.find((c) => c.value === a) ?? []);
  return (
    <section className="rule-form" aria-label="コマンドを追加">
      <label className="k" htmlFor={`${id}-use`}>
        用途
      </label>
      <div>
        <select
          id={`${id}-use`}
          // biome-ignore lint/a11y/noAutofocus: 「コマンドを追加」を押した直後に開く欄
          autoFocus
          value={use}
          onChange={(e) => {
            setUse(e.target.value);
            setError(undefined);
          }}
        >
          {uses.map((u) => (
            <option key={u.key} value={u.key}>
              {u.label}
            </option>
          ))}
          <option value="">コマンドを自分で書く</option>
        </select>
        {picked && (
          <p className="muted">
            追加するコマンド：
            {picked.commands.map((c, i) => (
              <span key={c}>
                {i > 0 && "、"}
                <span className="code">{c}</span>
              </span>
            ))}
          </p>
        )}
      </div>
      {!picked && (
        <>
          <label className="k" htmlFor={`${id}-cmd`}>
            コマンド
          </label>
          <div>
            <input
              type="text"
              id={`${id}-cmd`}
              ref={input}
              value={text}
              maxLength={500}
              placeholder="例：git push *"
              onChange={(e) => {
                setText(e.target.value);
                setError(undefined);
              }}
            />
            <p className="muted">末尾の「 *」は、続きが何でも当てはまるという意味です。</p>
          </div>
        </>
      )}
      {canOutside && (
        <>
          <span className="k">動かす場所</span>
          <div>
            <label className="chkline">
              <input
                type="checkbox"
                className="chk"
                checked={outside}
                onChange={(e) => {
                  setOutside(e.target.checked);
                  if (action === "deny" || action === "mode") setAction("ask");
                }}
              />
              <span>サンドボックスの外で動かす</span>
            </label>
            {outside && (
              <p className="danger-text">
                あなたと同じ権限で動きます。ファイル・ログイン情報・通信先の制限は効きません。
                {picked?.warning}
              </p>
            )}
          </div>
        </>
      )}
      <span className="k">扱い</span>
      <RadioList label="扱い" options={sorted} value={action} onChange={(v) => setAction(v)} />
      {error && (
        <p className="need-text wide" role="alert">
          {error}
        </p>
      )}
      <div className="row-end set-btns">
        <button type="button" className="btn" onClick={onCancel}>
          キャンセル
        </button>
        <button type="button" className="btn primary" onClick={add}>
          追加
        </button>
      </div>
    </section>
  );
}

// ── 標準で試す（Q137） ──────────────────────────

/** use：要る用途。2つあれば、どちらかがそろえば試せる */
const TRIALS: Record<StandardTrial, { name: string; how: string; use?: string[] }> = {
  github: { name: "GitHub", how: "git と gh のコマンド", use: ["github"] },
  browser: {
    name: "ブラウザでの確認",
    how: "Playwright のプラグイン",
  },
  ios: { name: "iOS での確認", how: "xcrun simctl と axe のコマンド", use: ["sim"] },
  unity: { name: "Unity とゲームの画面", how: "Unity か Godot のコマンド", use: ["unity", "godot"] },
  device: { name: "実機での確認", how: "xcodebuild と xcrun devicectl のコマンド", use: ["device"] },
  count: { name: "文字数を数える", how: "wc のコマンド。権限「Bash」が必要" },
  server: { name: "サーバーを止める", how: "Claude Code の TaskStop" },
  preview: { name: "プレビュー", how: "launch.json のファイルと Claude のデスクトップアプリ" },
  expo: { name: "Expo に公開", how: "eas のコマンド", use: ["expo"] },
};

export function ProjectTrials({
  project: p,
  busy,
  act,
  notice,
}: {
  project: ProjectDetail;
  busy: boolean;
  act: (f: () => Promise<unknown>) => Promise<boolean>;
  notice: ReactNode;
}) {
  const phone = isPhone();
  const names = p.standardTrials.map((k) => TRIALS[k].name);
  return (
    <SettingRow
      label="標準で試す"
      value={names.length ? names.join("、") : "すべて AIDC の道具"}
      edit={
        phone
          ? undefined
          : (close) => (
              <TrialsEdit
                project={p}
                busy={busy}
                notice={notice}
                onCancel={close}
                onSave={(trials) =>
                  void act(() => call("PUT", `/api/projects/${p.id}/trials`, { trials })).then((ok) => ok && close())
                }
              />
            )
      }
    />
  );
}

function TrialsEdit({
  project: p,
  busy,
  notice,
  onSave,
  onCancel,
}: {
  project: ProjectDetail;
  busy: boolean;
  notice: ReactNode;
  onSave(trials: StandardTrial[]): void;
  onCancel(): void;
}) {
  const id = useId();
  const [picked, setPicked] = useState<StandardTrial[]>(p.standardTrials);
  const rules = useRules("project", p.id);
  const uses = useLive<CommandUse[]>("/api/command-uses", ["settings"]);
  const tools = useLive<ClaudeToolsView>("/api/claude-tools", ["settings"]);
  const outside = new Set(
    [...(rules.data?.rules ?? []), ...(rules.data?.others.flatMap((o) => o.rules) ?? [])]
      .filter((r) => r.outside)
      .map((r) => r.pattern),
  );
  /** まだそろっていない準備（外で動かすコマンド、プラグイン） */
  const needOf = (k: StandardTrial): string | undefined => {
    const t = TRIALS[k];
    if (k === "browser") {
      if (!tools.data) return;
      const d = tools.data;
      const found = d.tools.filter((x) => x.kind !== "skill" && x.present && /playwright/i.test(x.name));
      if (!found.length) return "Claude Code に Playwright のプラグインを追加";
      if (!found.some((x) => toolOn(d, x.kind, x.name))) return "設定 › ツールで Playwright を許可";
      // 作った画面はサーバーを立てて開くため、サーバーを立てられない「強化」では試せない
      return p.fenceEffective === "standard" ? "サンドボックスを「標準」に変更" : undefined;
    }
    // 用途のないもの（文字数を数える、サーバーを止める）は、外で動かすコマンドが要らない
    if (!t.use || !rules.data || !uses.data) return;
    const found = uses.data.filter((x) => t.use?.includes(x.key));
    if (!found.length) return "この Mac で見つかりません";
    if (found.some((u) => u.commands.every((c) => outside.has(c)))) return;
    return `${found.map((u) => `「${u.label}」`).join("か")}を許可ルールに追加`;
  };
  const same = STANDARD_TRIALS.every((k) => picked.includes(k) === p.standardTrials.includes(k));
  return (
    <>
      <p className="muted small">
        「標準で試す」にすると、このプロジェクトでは AIDC の道具を渡しません。設定は残り、いつでも戻せます。
      </p>
      <table className="t rule-t">
        <thead>
          <tr>
            <th>道具</th>
            <th className="c w">AIDC の道具</th>
            <th className="c w">標準で試す</th>
          </tr>
        </thead>
        <tbody>
          {STANDARD_TRIALS.map((k) => {
            const on = picked.includes(k);
            const need = on ? needOf(k) : undefined;
            return (
              <tr key={k}>
                <td>
                  {TRIALS[k].name}
                  <span className="sub">標準：{TRIALS[k].how}</span>
                  {need && <span className="why">準備が必要：{need}</span>}
                </td>
                {[false, true].map((v) => {
                  const label = v ? "標準で試す" : "AIDC の道具";
                  return (
                    <td key={label} className="c two">
                      <label data-l={label}>
                        <input
                          type="radio"
                          name={`${id}-${k}`}
                          checked={on === v}
                          aria-label={`${TRIALS[k].name}：${label}`}
                          onChange={() => setPicked(v ? [...picked, k] : picked.filter((x) => x !== k))}
                        />
                      </label>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      <EditButtons onCancel={onCancel} onSave={() => onSave(picked)} disabled={busy || same} />
      {notice}
    </>
  );
}
