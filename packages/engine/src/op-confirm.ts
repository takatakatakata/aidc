// 権限プロンプトと権限モード（Q123）。
// 社員（部長・メンバー）が範囲の外の操作をしようとすると、Claude Code が AIDC の確認の道具（--permission-prompt-tool）を呼ぶ。
// AIDC は許可ルールの決まりに当たれば通し、当たらなければCEOに確認を出して返事を待つ（30分まで。過ぎたら作業を区切る）。
// フック（PreToolUse）からも問い合わせを受け、決まりに当たる操作は分類器より先に通し、書き込み先の外への書き込みは断る。

import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import type { OpConfirm, OpRule, OpScope, PermissionMode } from "@aidc/shared";
import { foundLateMcp, mcpToolLabel, unexpectedMcpTool } from "./claude-tools.ts";
import { addHistory, addManagerEvent, type Ctx } from "./ops.ts";
import { allowedByRules, matchesAny, matchesMcp, matchesPlain } from "./permission-rules.ts";
import { applyRuleAnswer, type Grant, type OfferInput, type RuleAnswer, ruleOffer } from "./rule-offer.ts";
import { settingValue } from "./setting-values.ts";
import type { Caller } from "./tools.ts";
import { all, newId, now, OperationError, one, run, STALE_MESSAGE, tx } from "./util.ts";

/** 確認の道具の名前（AIDC の道具の口に出す。Claude Code が確認の道具に使うものは社員には見えない） */
export const PROMPT_TOOL = "permission_prompt";
/** 社員が返事を待つ時間 */
export const OP_WAIT_MS = 30 * 60_000;

/** 社員に返す、区切るときの文 */
export const PAUSE_MESSAGE =
  "CEOの返事を待っています。作業はここで止め、ほかの方法を試さずに終了してください。返事が来たら、AIDC が続きから再開します。";

/** 許していない MCP の操作を断るときの文（Q125） */
const MCP_OFF_MESSAGE = "CEOが許可していない MCP です。使わずに進め、要るときは報告に書いてください";

/** 許していない MCP の操作なら、CEOに知らせて true を返す */
function blockedMcp(ctx: Ctx, caller: Caller, tool: string): boolean {
  if (!isMcpOp(tool) || !unexpectedMcpTool(caller.mcpExpected, tool)) return false;
  foundLateMcp(ctx, tool, { actorId: caller.employeeId, runId: caller.runId, taskId: caller.taskId });
  return true;
}

/** フックの入力の agent_type で、ワークフローのサブエージェントを表す値（技術検証 UltraCode t1） */
export const WORKFLOW_SUBAGENT = "workflow-subagent";
/** サブエージェントが AIDC の道具を呼んだときに返す文（Q127） */
export const SUBAGENT_AIDC_MESSAGE =
  "AIDC の道具（報告・依頼・申請など）はワークフローの中からは呼べません。結果をワークフローの戻り値として返してください。ワークフローを起動した社員が、完了の知らせを受けてから呼びます。";
/** サブエージェントが作業フォルダの外（worktree など）で作業しようとしたときに返す文（Q127） */
export const SUBAGENT_CWD_MESSAGE =
  "AIDC ではワークフローの agent を worktree など別の作業場所で動かせません。isolation を付けずに、作業フォルダの中で重ならないファイルを分担してください。";

/** 2つの場所が同じフォルダか（シンボリックリンクをたどって比べる） */
function samePlace(a: string, b: string | undefined): boolean {
  if (!b) return true;
  const real = (p: string) => {
    try {
      return realpathSync(p);
    } catch {
      return resolve(p);
    }
  };
  return real(a) === real(b);
}

const FILE_WRITE = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);
const FILE_READ = new Set(["Read", "Glob", "Grep", "LS"]);

/** 確認に示す操作と、照らし合わせの印 */
export interface Op {
  tool: string;
  key: string;
  label: string;
  detail: string;
  reason: string;
  unsandboxed: boolean;
  /** そのコマンドだけに足す通信先 */
  domains: string[];
  /** ファイルの道具の対象（絶対パス） */
  path?: string;
}

/** CEOの MCP の操作か（AIDC の道具は除く） */
export const isMcpOp = (tool: string) => tool.startsWith("mcp__") && !tool.startsWith("mcp__aidc__");
/** MCP の操作の「今後も許可」の印。渡す内容によらず、操作ごとに効かせる（Q123 (6)・Q135） */
const mcpKey = (tool: string) => createHash("sha256").update(`mcp:op\0${tool}`).digest("hex");
/** 渡す内容を、1行に1つの「名前: 値」で示す */
const fieldLines = (input: Record<string, unknown>) =>
  Object.entries(input)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join("\n");

const s = (v: unknown) => (typeof v === "string" ? v : "");

/** 道具と入力から、確認に示す操作を作る。印（key）は道具と対象（コマンド・ファイル・ドメイン）から作り、中身は持たない */
export function opOf(tool: string, input: Record<string, unknown>, cwd?: string): Op {
  let target: string;
  let label: string;
  let detail: string;
  let unsandboxed = false;
  let domains: string[] = [];
  let path: string | undefined;
  const reason = s(input.description).slice(0, 500);
  if (tool === "Bash") {
    detail = s(input.command);
    unsandboxed = input.dangerouslyDisableSandbox === true;
    domains = Array.isArray(input.allowed_domains)
      ? [...new Set(input.allowed_domains.filter((d): d is string => typeof d === "string" && d !== ""))].sort()
      : [];
    label = unsandboxed
      ? "サンドボックスの外でコマンドを実行する"
      : domains.length
        ? "許していない通信先に通信するコマンドを実行する"
        : "コマンドを実行する";
    target = `${detail}${unsandboxed ? "\n[unsandboxed]" : ""}${domains.length ? `\n[domains:${domains.join(",")}]` : ""}`;
  } else if (FILE_WRITE.has(tool) || FILE_READ.has(tool)) {
    const raw = s(input.file_path) || s(input.notebook_path) || s(input.path) || s(input.pattern);
    path = raw && cwd && !isAbsolute(raw) ? resolve(cwd, raw) : raw;
    detail = path;
    label = FILE_WRITE.has(tool)
      ? tool === "Write"
        ? "ファイルに書き込む"
        : "ファイルを書き換える"
      : "ファイルを読む";
    target = path;
  } else if (tool === "WebFetch") {
    detail = s(input.url);
    let host = detail;
    try {
      host = new URL(detail).hostname;
    } catch {}
    label = "Web のページを読む";
    target = host;
  } else if (tool === "Workflow") {
    // ワークフロー（Q127）は確認なしで許すが、万一確認に回ったときに、スクリプトの全文を印にしない（「今後も許可」が効くように）
    // スクリプトを渡さず、保存したファイル（scriptPath）や名前（name）で起動したときは、その指定を印にする
    const script = s(input.script) || JSON.stringify(input ?? {});
    const meta = workflowMeta(script);
    detail = meta.name ? `${meta.name}${meta.description ? `：${meta.description}` : ""}` : script.slice(0, 2000);
    label = "ワークフローを起動する";
    target = meta.name || script;
  } else if (isMcpOp(tool)) {
    detail = fieldLines(input ?? {}).slice(0, 4000);
    label = `${tool} を使う`;
    target = JSON.stringify(input ?? {});
  } else {
    detail = JSON.stringify(input ?? {}).slice(0, 2000);
    label = `道具「${tool}」を使う`;
    target = JSON.stringify(input ?? {});
  }
  const key = createHash("sha256").update(`${tool}\0${target}`).digest("hex");
  return { tool, key, label, detail, reason, unsandboxed, domains, path };
}

/** 確認に示す操作。MCP の操作には、CEOが見分けられる名前を付ける */
function namedOp(ctx: { db: Ctx["db"] }, tool: string, input: Record<string, unknown>, cwd?: string): Op {
  const op = opOf(tool, input, cwd);
  return isMcpOp(tool) ? { ...op, label: `${mcpToolLabel(ctx.db, tool)} を使う` } : op;
}

/** ワークフローのスクリプトの meta（名前・説明・段階の題）。正規表現で抜き出し、見つからない項目は空にする（Q127） */
export function workflowMeta(script: string): { name: string; description: string; phases: string[] } {
  const start = script.search(/export\s+const\s+meta\s*=\s*\{/);
  if (start < 0) return { name: "", description: "", phases: [] };
  const block = script.slice(start, start + 4000);
  // 引用符（" ' `）で囲んだ文字列。2つ目のかっこが中身
  const str = String.raw`(["'\x60])((?:\\.|(?!\1)[^\\])*)\1`;
  const phasesPart = /\bphases\s*:\s*\[([\s\S]*?)\]/.exec(block);
  const rest = phasesPart ? block.replace(phasesPart[0], "") : block;
  const field = (key: string) => new RegExp(String.raw`\b${key}\s*:\s*${str}`).exec(rest)?.[2]?.trim() ?? "";
  const phases: string[] = [];
  if (phasesPart) {
    const body = phasesPart[1] ?? "";
    const titled = [...body.matchAll(new RegExp(String.raw`\btitle\s*:\s*${str}`, "g"))].map((m) => m[2] ?? "");
    const items = titled.length ? titled : [...body.matchAll(new RegExp(str, "g"))].map((m) => m[2] ?? "");
    for (const t of items) if (t.trim()) phases.push(t.trim().slice(0, 100));
  }
  return { name: field("name").slice(0, 200), description: field("description").slice(0, 300), phases };
}

/** その回の権限モード（プロジェクトの上書きがなければ会社全体の既定） */
export function permissionModeOf(ctx: Ctx | { db: Ctx["db"] }, runId: string): PermissionMode {
  const p = one<{ permission_mode: string }>(
    ctx.db,
    "SELECT p.permission_mode FROM project_runs r JOIN projects p ON p.id = r.project_id WHERE r.id = ?",
    runId,
  );
  const v = p?.permission_mode || settingValue(ctx.db, "access.permissionMode");
  return v === "ask" ? "ask" : "auto";
}

/** 分類器に渡す「必ず止める決まり」（auto モードの拒否ルール。1行に1つ） */
export function policyRules(db: Ctx["db"]): string[] {
  return settingValue(db, "access.policy")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 50)
    .map((l) => `CEO Policy (AIDC): ${l}`);
}

/** 作業フォルダの中で、書き込み先の外か（M13。ほかのステップの場所を守る） */
function outsideArea(caller: Caller, op: Op): boolean {
  if (!FILE_WRITE.has(op.tool) || !op.path || !caller.cwd || !caller.writeArea?.length) return false;
  const inside = (root: string, p: string) => {
    const r = relative(root, p);
    return r === "" || (!r.startsWith("..") && !isAbsolute(r));
  };
  return inside(caller.cwd, op.path) && !caller.writeArea.some((a) => inside(a, op.path as string));
}

/** サンドボックスを外す・通信先を足す（外へ届く範囲を広げる）操作か */
const widens = (op: Op) => op.unsandboxed || op.domains.length > 0;
/** その社員にとって、必ずCEOに確認する操作か（サンドボックス「標準」では許可するドメインの追加は要らない。Q124） */
const mustAsk = (caller: Caller, op: Op) => op.unsandboxed || (caller.askDomains !== false && op.domains.length > 0);

const EXTERNAL_OFF =
  "CEOが外部への送信を止めているため、サンドボックスの外での実行と、許可するドメインの追加はできません。サンドボックスの中で進めるか、進められなければ報告してください。";

const AREA_MESSAGE =
  "書き込み先の外です（同時に進むほかのステップの場所を守るため、書き込めません）。書き込み先の中で作業し、ほかの場所の変更が要るなら報告してください。";

interface RuleRow {
  id: string;
  scope: OpScope;
}

/** 許可するドメインの許可ルールの道具の名前と印（v0.112。ドメインごとに効かせる） */
const DOMAIN_TOOL = "Bash:domain";
export const domainKey = (domain: string) => createHash("sha256").update(`${DOMAIN_TOOL}\0${domain}`).digest("hex");
/** ドメインごとに効かせる操作か：サンドボックスの中のコマンドに、許可するドメインを足すもの */
const byDomain = (op: { unsandboxed: boolean; domains: string[] }) => !op.unsandboxed && op.domains.length > 0;

/** 操作のコマンド（Bash のときだけ） */
const commandOf = (op: Op) => (op.tool === "Bash" ? op.detail : undefined);

/**
 * CEOが許可ルールで「確認」にした操作か。フックが許可を返したのに確認が届いたときも、Claude Code が「確認」のルールに
 * 当てたものとみなす（Claude Code の見分け方のほうが細かいため。技術検証 M27 t1 autoAskRemembered）
 */
function askedByRule(caller: Caller, op: Op): boolean {
  if (isMcpOp(op.tool))
    return matchesMcp(caller.rules?.mcp.ask ?? [], op.tool) || caller.hookAllowed?.has(op.key) === true;
  const command = commandOf(op);
  if (command === undefined || !caller.rules?.ask.length) return false;
  return matchesAny(caller.rules.ask, command) || caller.hookAllowed?.has(op.key) === true;
}

/** フックの許可では通らず、必ず確認の道具に届く操作か（「確認」のルールは、フックの許可より強い） */
function goesToPrompt(caller: Caller, op: Op): boolean {
  if (isMcpOp(op.tool)) return matchesMcp(caller.rules?.mcp.ask ?? [], op.tool);
  const command = commandOf(op);
  const r = caller.rules;
  return command !== undefined && !!r && matchesAny([...r.ask, ...r.promptOnly], command);
}

/** 当たる決まり（project はプロジェクトの全員、task・once はその社員のその作業。部長は回） */
function matchRule(ctx: Ctx, caller: Caller, op: Op): RuleRow | undefined {
  // 許可ルールの「確認」は毎回聞く。「この1回」（区切ったあとに答えて、もう一度行うもの）だけを通す（Q135 (4)）
  if (askedByRule(caller, op)) return matchKey(ctx, caller, op.key, "onlyOnce");
  // MCP は「この1回」だけ内容まで同じものを通し、「この作業の間」「今後も」は操作ごとに通す
  if (isMcpOp(op.tool))
    return matchKey(ctx, caller, op.key, "onlyOnce") ?? matchKey(ctx, caller, mcpKey(op.tool), "noOnce");
  const exact = matchKey(ctx, caller, op.key);
  if (exact || !byDomain(op)) return exact;
  // 足すドメインがすべて、ドメインの許可ルール（この作業の間・このプロジェクトでは今後も）で許されていれば通す
  const rows = op.domains.map((d) => matchKey(ctx, caller, domainKey(d), "noOnce"));
  return rows.every((r) => r) ? rows[0] : undefined;
}

function matchKey(ctx: Ctx, caller: Caller, key: string, only?: "noOnce" | "onlyOnce"): RuleRow | undefined {
  const r = one<{ project_id: string }>(ctx.db, "SELECT project_id FROM project_runs WHERE id = ?", caller.runId);
  if (!r) return undefined;
  return one<RuleRow>(
    ctx.db,
    `SELECT id, scope FROM op_rules
      WHERE project_id = ? AND op_key = ? AND revoked_at IS NULL
        AND (scope = 'project' OR (employee_id = ? AND run_id = ? AND task_id IS ?))${only ? ` AND scope ${only === "noOnce" ? "!=" : "="} 'once'` : ""}
      ORDER BY CASE scope WHEN 'once' THEN 0 WHEN 'task' THEN 1 ELSE 2 END LIMIT 1`,
    r.project_id,
    key,
    caller.employeeId,
    caller.runId,
    caller.taskId ?? null,
  );
}

/** 決まりを使う（この1回のものは使い切る） */
function useRule(ctx: Ctx, rule: RuleRow) {
  run(
    ctx.db,
    `UPDATE op_rules SET uses = uses + 1${rule.scope === "once" ? ", revoked_at = ?" : ""} WHERE id = ?`,
    ...(rule.scope === "once" ? [now(), rule.id] : [rule.id]),
  );
}

/** CEOが許可ルールで「許可」にしたコマンドか。サンドボックスの外で動くものは、外で動かすルールにも当たるときだけ */
const ruleAllows = (caller: Caller, op: Op): boolean => {
  const command = commandOf(op);
  if (command === undefined || !caller.rules || (widens(op) && !op.unsandboxed)) return false;
  return allowedByRules(caller.rules, command, { outside: op.unsandboxed, cwd: caller.cwd });
};

/** 確認の答えで変えた許可ルールを、動いている社員にもその場で効かせる（Claude Code には次の起動から渡る） */
function applyGrant(caller: Caller, g: Grant) {
  const r = caller.rules;
  if (!r) return;
  const all = [...g.added, ...g.changed];
  const changed = g.changed.map((x) => x.pattern);
  caller.rules = {
    ...r,
    allow: [...r.allow, ...all.map((x) => x.pattern)],
    ask: r.ask.filter((x) => !changed.includes(x)),
    outside: [...r.outside, ...all.filter((x) => x.outside).map((x) => x.pattern)],
  };
  caller.granted = [...(caller.granted ?? []), ...g.added.map((x) => x.pattern)];
}

const allowRule = (ctx: Ctx, caller: Caller, op: Op): boolean => {
  const rule = matchRule(ctx, caller, op);
  if (!rule) return false;
  useRule(ctx, rule);
  addHistory(ctx, {
    kind: "op:rule",
    summary: `CEOが許した操作として通した：${op.label}（${op.detail.slice(0, 120)}）`,
    actorId: caller.employeeId,
    runId: caller.runId,
    taskId: caller.taskId,
    data: { tool: op.tool, scope: rule.scope },
  });
  return true;
};

/**
 * フック（PreToolUse）への答え。決まりに当たる操作は許し（auto モードの分類器でも分類器より先に効く）、
 * 書き込み先の外への書き込みは断る。ほかは何も返さず、Claude Code の決まりと分類器に任せる
 */
export async function hookDecision(
  ctx: Ctx & { opWaitMs?: number },
  caller: Caller,
  event: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (caller.role === "advisor" || !caller.runId) return {};
  const tool = s(event.tool_name);
  const input = (event.tool_input ?? {}) as Record<string, unknown>;
  const out = (decision: "allow" | "deny", reason: string) => ({
    hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason },
  });
  // ワークフローのサブエージェント（Q127）。フックの入力の agent_type で見分ける（技術検証 UltraCode t1・t2）
  const subagent = event.agent_type === WORKFLOW_SUBAGENT;
  // AIDC の道具（報告・依頼・申請など）は社員本人だけが呼ぶ。サブエージェントが呼ぶと、ワークフローの完了の前に報告が出うる
  if (tool.startsWith("mcp__aidc__")) return subagent ? out("deny", SUBAGENT_AIDC_MESSAGE) : {};
  if (blockedMcp(ctx, caller, tool)) return out("deny", MCP_OFF_MESSAGE);
  if (subagent) {
    // isolation: 'worktree' などで作業フォルダの外の写しに移ったサブエージェントは止める（写しと枝が作業フォルダの git に残るため）
    if (s(event.cwd) && !samePlace(s(event.cwd), caller.cwd)) return out("deny", SUBAGENT_CWD_MESSAGE);
    // サブエージェントのコマンドは社員の stream-json に出ないので、ここで操作の記録に残す（Q123 (7)）
    if (tool === "Bash" && typeof input.command === "string") {
      const outside =
        input.dangerouslyDisableSandbox === true || matchesPlain(caller.rules?.outside ?? [], input.command);
      addHistory(ctx, {
        kind: "op:command",
        summary: `サブエージェントが${outside ? "サンドボックスの外で" : ""}コマンド：${input.command.slice(0, 300)}`,
        actorId: caller.employeeId,
        runId: caller.runId,
        taskId: caller.taskId,
        data: { unsandboxed: outside, subagent: s(event.agent_id) },
      });
    }
    if (isMcpOp(tool))
      addHistory(ctx, {
        kind: "op:mcp",
        summary: `サブエージェントが${mcpToolLabel(ctx.db, tool)} を使用`,
        actorId: caller.employeeId,
        runId: caller.runId,
        taskId: caller.taskId,
        data: { tool, subagent: s(event.agent_id) },
      });
  }
  const op = namedOp(ctx, tool, input, caller.cwd);
  if (outsideArea(caller, op)) return out("deny", AREA_MESSAGE);
  // 「禁止」のルールは、CEOに聞く前に断る（聞いて許しても、Claude Code が断るため）
  const command = commandOf(op);
  if (command !== undefined && matchesAny(caller.rules?.deny ?? [], command))
    return out(
      "deny",
      "CEOが許可ルールで禁止しているコマンドです。別の書き方で実行し直さず、要るときは報告に書いてください",
    );
  // サンドボックスの外で実行する指定と許可するドメインの追加は、ここでCEOに確認して答えを返す。auto モードの分類器は、フックが「確認に回す」と
  // 返しても先に断ることがあるため（M18 段階Bの終わりの確認）、分類器より先に効くフックの答え（許可・拒否）で決める
  if (mustAsk(caller, op)) {
    const r = JSON.parse(await permissionPrompt(ctx, caller, { tool_name: tool, input })) as {
      behavior: string;
      message?: string;
    };
    if (r.behavior !== "allow") return out("deny", r.message ?? "却下されました");
    // 「確認」のルールにも当たるときは、このあと確認の道具にも届く。同じ操作を2回聞かない
    if (goesToPrompt(caller, op)) {
      caller.answered ??= new Set();
      caller.answered.add(op.key);
    }
    return out("allow", "CEOが許した操作です");
  }
  // この起動の間に許可ルールへ足したコマンドは、まだ Claude Code に渡っていないので、ここで通す
  const justAdded =
    !!caller.granted?.length &&
    !!caller.rules &&
    ruleAllows({ ...caller, rules: { ...caller.rules, allow: caller.granted } }, op);
  if (!widens(op) && !goesToPrompt(caller, op) && (justAdded || allowRule(ctx, caller, op))) {
    if (isMcpOp(tool) ? caller.rules?.mcp.ask.length : caller.rules?.ask.length) {
      caller.hookAllowed ??= new Set();
      caller.hookAllowed.add(op.key);
    }
    return out("allow", "CEOが許した操作です");
  }
  return {};
}

type Answer = { allow: boolean; comment: string; grant?: Grant };
const waiters = new Map<string, (a: Answer) => void>();

const json = (v: unknown) => JSON.stringify(v);

/**
 * 確認の道具（--permission-prompt-tool）。Claude Code が { tool_name, input, tool_use_id } で呼ぶ。
 * 返すのは {"behavior":"allow","updatedInput":…} か {"behavior":"deny","message":…} の JSON の文
 */
export async function permissionPrompt(
  ctx: Ctx & { opWaitMs?: number },
  caller: Caller,
  args: Record<string, unknown>,
): Promise<string> {
  const tool = s(args.tool_name);
  const input = (args.input ?? {}) as Record<string, unknown>;
  const allow = () => json({ behavior: "allow", updatedInput: input });
  const deny = (message: string) => json({ behavior: "deny", message });
  if (caller.role === "advisor" || !caller.runId) return deny("この操作はできません");
  // 確認の道具そのものを社員が呼ぶことはない（見えない）。呼ばれても通さない
  if (tool.endsWith(PROMPT_TOOL)) return deny("この操作はできません");
  if (blockedMcp(ctx, caller, tool)) return deny(MCP_OFF_MESSAGE);
  const op = namedOp(ctx, tool, input, caller.cwd);
  if (outsideArea(caller, op)) return deny(AREA_MESSAGE);
  // 外部送信の制限を「すべて禁止」にしているときは、外へ届きうる操作を確認に回さずに断る（Q114 が優先）
  if (widens(op) && settingValue(ctx.db, "access.external") === "none") return deny(EXTERNAL_OFF);
  if (caller.answered?.delete(op.key)) return allow();
  const byRule = askedByRule(caller, op);
  const command = commandOf(op);
  // 権限モードに従うはずの操作を「確認」として渡したもの（Manual）のうち、CEOが「許可」にしたものは通す
  // サンドボックスの外で動かす指定も、CEOが「許可」と「外で動かす」の両方を決めたコマンドなら通す（Q135 (7)）
  if (!byRule && ruleAllows(caller, op)) return allow();
  if (allowRule(ctx, caller, op)) return allow();
  // サンドボックスの外で動かすコマンド（Q136）は、外で動くことを確認に示し、スマホでは本人確認を求める
  const outside = op.unsandboxed || (command !== undefined && matchesAny(caller.rules?.outside ?? [], command));
  const label = outside && !op.unsandboxed ? "サンドボックスの外でコマンドを実行する" : op.label;
  const r = one<{ project_id: string; department_id: string }>(
    ctx.db,
    "SELECT project_id, department_id FROM project_runs WHERE id = ?",
    caller.runId,
  );
  if (!r) return deny("この操作はできません");
  const id = newId("op");
  run(
    ctx.db,
    `INSERT INTO op_confirms (id, run_id, agent_run_id, employee_id, task_id, role, tool, op_key, label, detail, reason, unsandboxed, domains, by_rule, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    caller.runId,
    caller.agentRunId,
    caller.employeeId,
    caller.taskId ?? null,
    caller.role,
    op.tool,
    op.key,
    label,
    op.detail,
    op.reason,
    outside ? 1 : 0,
    op.domains.join(","),
    byRule ? 1 : 0,
    now(),
  );
  addHistory(ctx, {
    kind: "op:asked",
    summary: `権限プロンプトをCEOに出した：${label}（${op.detail.slice(0, 120)}）`,
    actorId: caller.employeeId,
    runId: caller.runId,
    taskId: caller.taskId,
    data: { confirmId: id, tool: op.tool, unsandboxed: outside, domains: op.domains, byRule },
  });
  changed(ctx, r.project_id);
  const waitMs = ctx.opWaitMs ?? OP_WAIT_MS;
  const answer = await new Promise<Answer | "timeout" | "aborted">((done) => {
    const timer = setTimeout(() => finish("timeout"), waitMs);
    const onAbort = () => finish("aborted");
    function finish(a: Answer | "timeout" | "aborted") {
      clearTimeout(timer);
      caller.signal?.removeEventListener("abort", onAbort);
      waiters.delete(id);
      done(a);
    }
    waiters.set(id, finish);
    if (caller.signal?.aborted) finish("aborted");
    else caller.signal?.addEventListener("abort", onAbort, { once: true });
  });
  if (answer === "aborted") {
    withdraw(ctx, { id });
    return deny("作業が止められました");
  }
  if (answer === "timeout") {
    // 30分を過ぎた：作業を区切る。CEOが答えたら続きから再開する（メンバーは作業を待ちに、部長は出来事で起こす）
    const res = run(
      ctx.db,
      "UPDATE op_confirms SET status = 'paused', version = version + 1 WHERE id = ? AND status = 'open'",
      id,
    );
    if (Number(res.changes) === 0) {
      // 区切る直前に答えが出ていた
      const row = one<{ status: string; comment: string }>(
        ctx.db,
        "SELECT status, comment FROM op_confirms WHERE id = ?",
        id,
      );
      return row?.status === "allowed" ? allow() : deny(deniedText(row?.comment ?? ""));
    }
    if (caller.taskId)
      run(
        ctx.db,
        "UPDATE tasks SET status = 'queued', hold = ?, updated_at = ? WHERE id = ? AND status = 'running'",
        `権限プロンプト：${label}（CEOの返事待ち）`,
        now(),
        caller.taskId,
      );
    addHistory(ctx, {
      kind: "op:paused",
      summary: `権限プロンプトの返事が30分なかったため、作業を区切った：${label}`,
      actorId: caller.employeeId,
      runId: caller.runId,
      taskId: caller.taskId,
      data: { confirmId: id },
    });
    changed(ctx, r.project_id);
    return deny(PAUSE_MESSAGE);
  }
  if (answer.grant) applyGrant(caller, answer.grant);
  return answer.allow ? allow() : deny(deniedText(answer.comment));
}

const deniedText = (comment: string) =>
  `CEOがこの操作を却下しました。${comment ? `理由：${comment}。` : ""}別の方法で進めるか、進められなければ報告してください。`;

function changed(ctx: Ctx, projectId?: string) {
  ctx.bus.emit({ topic: "inbox" }, ...(projectId ? [{ topic: "projects" as const, projectId }] : []));
}

/** 待っている確認を取り下げる（作業が止められた、AIDC が止まった） */
function withdraw(ctx: Ctx, where: "all" | { id: string } | { agentRunId: string }) {
  const [cond, arg] =
    where === "all" ? ["1 = ?", 1] : "id" in where ? ["id = ?", where.id] : ["agent_run_id = ?", where.agentRunId];
  const res = run(
    ctx.db,
    `UPDATE op_confirms SET status = 'withdrawn', version = version + 1, decided_at = ? WHERE status = 'open' AND ${cond}`,
    now(),
    arg,
  );
  if (Number(res.changes) > 0) ctx.bus.emit({ topic: "inbox" });
}

/** AIDC の起動のとき：待っていた社員はもういないので取り下げる（区切ったものは残す） */
export function withdrawStale(ctx: Ctx) {
  for (const id of waiters.keys()) waiters.get(id)?.({ allow: false, comment: "" });
  withdraw(ctx, "all");
}

/** 実行が終わったとき：その実行で待っていた確認を取り下げる */
export function withdrawForRun(ctx: Ctx, agentRunId: string) {
  const ids = all<{ id: string }>(
    ctx.db,
    "SELECT id FROM op_confirms WHERE agent_run_id = ? AND status = 'open'",
    agentRunId,
  );
  for (const { id } of ids) waiters.get(id)?.({ allow: false, comment: "" });
  withdraw(ctx, { agentRunId });
}

const SCOPES: OpScope[] = ["once", "task", "project"];

/** CEOが答える（Q123 (4)）。区切った確認なら、作業を続きから再開させる */
export function answerOpConfirm(
  ctx: Ctx,
  id: string,
  input: { version: number; allow: boolean; scope?: OpScope; comment?: string; rule?: RuleAnswer },
): OpConfirm {
  const row = one<{
    status: string;
    version: number;
    run_id: string;
    employee_id: string;
    task_id: string | null;
    role: string;
    tool: string;
    op_key: string;
    label: string;
    detail: string;
    unsandboxed: number;
    domains: string;
    by_rule: number;
  }>(
    ctx.db,
    "SELECT status, version, run_id, employee_id, task_id, role, tool, op_key, label, detail, unsandboxed, domains, by_rule FROM op_confirms WHERE id = ?",
    id,
  );
  if (!row) throw new OperationError("確認が見つかりません", 404);
  if ((row.status !== "open" && row.status !== "paused") || row.version !== input.version)
    throw new OperationError(STALE_MESSAGE, 409, true);
  const scope: OpScope = input.allow ? (input.scope ?? "once") : "once";
  if (!SCOPES.includes(scope)) throw new OperationError("許可の範囲を選んでください");
  if (input.rule && scope !== "once") throw new OperationError("許可の範囲を選んでください");
  if (row.by_rule === 1 && scope !== "once")
    throw new OperationError("許可ルールで「確認」にした操作は、毎回確認します。許可できるのは「この1回」だけです");
  const comment = (input.comment ?? "").trim().slice(0, 1000);
  const r = one<{ project_id: string }>(ctx.db, "SELECT project_id FROM project_runs WHERE id = ?", row.run_id);
  const live = row.status === "open" && waiters.has(id);
  // 許可ルールを変えて許すときは、ルールが変えられなければ答えも残さない
  const grant = tx(ctx.db, () => {
    const g =
      input.allow && input.rule && r ? applyRuleAnswer(ctx, offerInput(row, r.project_id), input.rule) : undefined;
    const res = run(
      ctx.db,
      "UPDATE op_confirms SET status = ?, scope = ?, rule_text = ?, comment = ?, version = version + 1, decided_at = ?, decided_device = ? WHERE id = ? AND version = ?",
      input.allow ? "allowed" : "denied",
      input.allow ? scope : "",
      g?.text ?? "",
      comment,
      now(),
      ctx.device ?? null,
      id,
      input.version,
    );
    if (Number(res.changes) === 0) throw new OperationError(STALE_MESSAGE, 409, true);
    return g;
  });
  // 決まりを残す：今後も・この作業の間は常に、この1回は待っている社員がもういないとき（再開して同じ操作をしたら通す）
  // サンドボックスの中のコマンドに許可するドメインを足す操作は、この作業の間・今後もでは、ドメインごとの決まりにする（v0.112）
  const domains = row.domains ? row.domains.split(",").filter(Boolean) : [];
  const perDomain = scope !== "once" && byDomain({ unsandboxed: row.unsandboxed === 1, domains });
  // MCP の操作は、この作業の間・今後もでは、渡す内容によらず操作ごとの決まりにする（M27 段階C）
  const perMcp = scope !== "once" && isMcpOp(row.tool);
  const addRule = (projectId: string, tool: string, key: string, label: string) =>
    run(
      ctx.db,
      `INSERT INTO op_rules (id, project_id, run_id, employee_id, task_id, scope, tool, op_key, label, confirm_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId("oprule"),
      projectId,
      row.run_id,
      scope === "project" ? null : row.employee_id,
      scope === "project" ? null : row.task_id,
      scope,
      tool,
      key,
      label,
      id,
      now(),
    );
  if (input.allow && r && perDomain)
    for (const d of domains)
      if (!matchDomainRule(ctx.db, r.project_id, scope, row, d))
        addRule(r.project_id, DOMAIN_TOOL, domainKey(d), `${d} への通信（サンドボックスの中のコマンド）`);
  if (input.allow && r && perMcp) addRule(r.project_id, row.tool, mcpKey(row.tool), row.label.replace(/ を使う$/, ""));
  if (input.allow && r && !perDomain && !perMcp && (scope !== "once" || !live))
    addRule(r.project_id, row.tool, row.op_key, `${row.label}：${row.detail.slice(0, 300)}`);
  addHistory(ctx, {
    kind: input.allow ? "op:allowed" : "op:denied",
    summary: input.allow
      ? `CEOが操作を許可（${grant?.text ?? SCOPE_LABEL[scope]}）：${row.label}（${row.detail.slice(0, 120)}）`
      : `CEOが操作を却下：${row.label}（${row.detail.slice(0, 120)}）${comment ? `。理由：${comment}` : ""}`,
    actorId: row.employee_id,
    runId: row.run_id,
    taskId: row.task_id,
    device: ctx.device ?? null,
    data: { confirmId: id, scope },
  });
  if (live) waiters.get(id)?.({ allow: input.allow, comment, grant });
  else resumeAfter(ctx, row, input.allow, comment);
  changed(ctx, r?.project_id);
  ctx.kick();
  const view = opConfirmView(ctx.db, id);
  if (!view) throw new OperationError("確認が見つかりません", 404);
  return view;
}

/** 同じ範囲のドメインの決まりが、すでにあるか（重ねて作らない） */
function matchDomainRule(
  db: Ctx["db"],
  projectId: string,
  scope: OpScope,
  row: { employee_id: string; task_id: string | null; run_id: string },
  domain: string,
): boolean {
  return !!one(
    db,
    `SELECT id FROM op_rules WHERE project_id = ? AND op_key = ? AND scope = ? AND revoked_at IS NULL
      AND (scope = 'project' OR (employee_id = ? AND run_id = ? AND task_id IS ?))`,
    projectId,
    domainKey(domain),
    scope,
    row.employee_id,
    row.run_id,
    row.task_id,
  );
}

export const SCOPE_LABEL: Record<OpScope, string> = {
  once: "この1回",
  task: "この作業の間",
  project: "このプロジェクトでは今後も",
};

/** 区切った作業を再開させる */
function resumeAfter(
  ctx: Ctx,
  row: { run_id: string; task_id: string | null; role: string; label: string; detail: string },
  allow: boolean,
  comment: string,
) {
  const what = `「${row.label}」（${row.detail.slice(0, 300)}）`;
  const note = allow
    ? `【権限プロンプトの結果】CEOが${what}を許可しました。同じ操作をもう一度行うと、確認なしで通ります。続きから作業してください。`
    : `【権限プロンプトの結果】CEOが${what}を却下しました。${comment ? `理由：${comment}。` : ""}別の方法で進めるか、進められなければ報告してください。`;
  if (row.role === "member" && row.task_id) {
    run(
      ctx.db,
      "UPDATE tasks SET hold = '', resume_note = ?, updated_at = ? WHERE id = ? AND status = 'queued' AND hold LIKE '権限プロンプト：%'",
      note,
      now(),
      row.task_id,
    );
    return;
  }
  if (row.role === "manager") addManagerEvent(ctx, row.run_id, "op_answered", note);
}

interface ConfirmRow {
  id: string;
  run_id: string;
  project_id: string;
  project_title: string;
  department_id: string;
  employee_id: string;
  role: "manager" | "member";
  task_id: string | null;
  step_seq: number | null;
  tool: string;
  label: string;
  detail: string;
  reason: string;
  unsandboxed: number;
  domains: string;
  by_rule: number;
  op_key: string;
  status: OpConfirm["status"];
  scope: OpScope | "";
  rule_text: string;
  comment: string;
  version: number;
  created_at: string;
  decided_at: string | null;
}

const CONFIRM_SELECT = `
  SELECT c.id, c.run_id, r.project_id, p.title AS project_title, r.department_id, c.employee_id, c.role, c.task_id,
         s.seq AS step_seq, c.tool, c.label, c.detail, c.reason, c.unsandboxed, c.domains, c.by_rule, c.op_key, c.status, c.scope, c.rule_text, c.comment, c.version,
         c.created_at, c.decided_at
    FROM op_confirms c
    JOIN project_runs r ON r.id = c.run_id
    JOIN projects p ON p.id = r.project_id
    LEFT JOIN tasks t ON t.id = c.task_id
    LEFT JOIN plan_steps s ON s.id = t.step_id`;

/** 保存した確認から、許可ルールを決めるのに使うものを取り出す */
const offerInput = (
  r: Pick<ConfirmRow, "tool" | "op_key" | "detail" | "unsandboxed" | "domains" | "by_rule" | "employee_id" | "run_id">,
  projectId: string,
): OfferInput => ({
  // 秘密の値を伏せて保存したコマンドは、元の文字が分からないため、ルールにしない
  tool: isWhole(r) ? r.tool : "",
  detail: r.detail,
  unsandboxed: r.unsandboxed === 1,
  domains: r.domains ? r.domains.split(",") : [],
  byRule: r.by_rule === 1,
  employeeId: r.employee_id,
  runId: r.run_id,
  projectId,
});
/** 保存したコマンドが、届いたときのままか（印を作り直して比べる） */
const isWhole = (r: Pick<ConfirmRow, "tool" | "op_key" | "detail" | "domains">) =>
  [true, false].some(
    (dangerouslyDisableSandbox) =>
      opOf(r.tool, {
        command: r.detail,
        dangerouslyDisableSandbox,
        allowed_domains: r.domains ? r.domains.split(",") : [],
      }).key === r.op_key,
  );

function toView(db: Ctx["db"], r: ConfirmRow, waitMs = OP_WAIT_MS): OpConfirm {
  return {
    id: r.id,
    runId: r.run_id,
    projectId: r.project_id,
    projectTitle: r.project_title,
    departmentId: r.department_id,
    employeeId: r.employee_id,
    role: r.role,
    taskId: r.task_id,
    stepSeq: r.step_seq,
    tool: r.tool,
    label: r.label,
    detail: r.detail,
    reason: r.reason,
    unsandboxed: r.unsandboxed === 1,
    domains: r.domains ? r.domains.split(",") : [],
    status: r.status,
    scope: r.scope,
    comment: r.comment,
    version: r.version,
    createdAt: r.created_at,
    decidedAt: r.decided_at,
    waitUntil: r.status === "open" ? new Date(Date.parse(r.created_at) + waitMs).toISOString() : null,
    byRule: r.by_rule === 1,
    ruleText: r.rule_text,
    offer: r.status === "open" || r.status === "paused" ? ruleOffer(db, offerInput(r, r.project_id)) : null,
  };
}

export function opConfirmView(db: Ctx["db"], id: string): OpConfirm | undefined {
  const r = one<ConfirmRow>(db, `${CONFIRM_SELECT} WHERE c.id = ?`, id);
  return r && toView(db, r);
}

/** 受信箱に出す確認：答えを待っているものと、最近答えたもの（新しい順） */
export function opConfirms(db: Ctx["db"], opts: { projectId?: string; limit?: number } = {}): OpConfirm[] {
  const rows = all<ConfirmRow>(
    db,
    `${CONFIRM_SELECT} WHERE (? IS NULL OR r.project_id = ?)
      ORDER BY CASE WHEN c.status IN ('open', 'paused') THEN 0 ELSE 1 END, c.created_at DESC LIMIT ?`,
    opts.projectId ?? null,
    opts.projectId ?? null,
    opts.limit ?? 50,
  );
  return rows.map((r) => toView(db, r));
}

/** プロジェクトの許可ルールなどの決まり（取り消していないもの） */
export function opRules(db: Ctx["db"], projectId: string): OpRule[] {
  return all<{
    id: string;
    project_id: string;
    employee_id: string | null;
    scope: OpScope;
    tool: string;
    label: string;
    uses: number;
    created_at: string;
  }>(
    db,
    "SELECT id, project_id, employee_id, scope, tool, label, uses, created_at FROM op_rules WHERE project_id = ? AND revoked_at IS NULL ORDER BY created_at DESC",
    projectId,
  ).map((r) => ({
    id: r.id,
    projectId: r.project_id,
    employeeId: r.employee_id,
    scope: r.scope,
    tool: r.tool,
    label: r.label,
    uses: r.uses,
    createdAt: r.created_at,
  }));
}

/** 決まりを取り消す */
export function revokeOpRule(ctx: Ctx, id: string) {
  const r = one<{ project_id: string; label: string; revoked_at: string | null }>(
    ctx.db,
    "SELECT project_id, label, revoked_at FROM op_rules WHERE id = ?",
    id,
  );
  if (!r) throw new OperationError("決まりが見つかりません", 404);
  if (r.revoked_at) throw new OperationError(STALE_MESSAGE, 409, true);
  run(ctx.db, "UPDATE op_rules SET revoked_at = ? WHERE id = ?", now(), id);
  addHistory(ctx, {
    kind: "op:revoked",
    summary: `CEOが許した操作の決まりを取り消した：${r.label.slice(0, 160)}`,
    projectId: r.project_id,
    device: ctx.device ?? null,
  });
  ctx.bus.emit({ topic: "projects", projectId: r.project_id });
}

/** プロジェクトの権限モードを変える（空なら会社全体の既定） */
export function setProjectPermissionMode(ctx: Ctx, projectId: string, mode: string) {
  if (!["", "ask", "auto"].includes(mode)) throw new OperationError("権限モードを選んでください");
  const p = one<{ permission_mode: string; title: string }>(
    ctx.db,
    "SELECT permission_mode, title FROM projects WHERE id = ? AND deleted_at IS NULL",
    projectId,
  );
  if (!p) throw new OperationError("プロジェクトが見つかりません", 404);
  if (p.permission_mode === mode) return;
  run(ctx.db, "UPDATE projects SET permission_mode = ?, updated_at = ? WHERE id = ?", mode, now(), projectId);
  addHistory(ctx, {
    kind: "project_permission_mode",
    summary: `「${p.title}」の権限モードを${MODE_LABEL[mode] ?? mode}にした`,
    projectId,
    device: ctx.device ?? null,
  });
  ctx.bus.emit({ topic: "projects", projectId });
}

export const MODE_LABEL: Record<string, string> = {
  "": "会社全体の既定",
  ask: "Manual（毎回CEOに聞く）",
  auto: "auto（分類器が判断）",
};
