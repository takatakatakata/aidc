// 許可ルール（Q135）と、サンドボックスの外で動かすコマンド（Q136）、標準で試す（Q137）。
// 許可ルールは Claude Code の permissions（allow・ask・deny）、外で動かすコマンドは sandbox.excludedCommands をそのまま使う。
// 会社全体・社員・プロジェクトの3つを、社員の起動のたびに合わせて渡す（Claude Code の組織・個人・プロジェクトの設定に当たる）。
// 動きは spikes/m27/t1-rules.mjs で確かめた（Claude Code 2.1.358）。

import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type Capability,
  type CommandUse,
  type Fence,
  PERMISSION_ACTION_LABEL,
  PERMISSION_STRICTNESS,
  type PermissionAction,
  type PermissionRule,
  type PermissionRules,
  type RuleScope,
  STANDARD_TRIALS,
  type StandardTrial,
} from "@aidc/shared";
import { addHistory, type Ctx } from "./ops.ts";
import { all, newId, now, OperationError, one, run, STALE_MESSAGE, tx } from "./util.ts";

export interface RuleTarget {
  scope: RuleScope;
  /** 社員かプロジェクトの識別子（会社全体は空） */
  id: string;
}

const ACTIONS: readonly string[] = ["mode", "allow", "ask", "deny"] satisfies PermissionAction[];
const MAX_RULES = 100;

interface Row {
  pattern: string;
  action: PermissionAction;
  outside: number;
}

function rows(db: DatabaseSync, t: RuleTarget): PermissionRule[] {
  return all<Row>(
    db,
    "SELECT pattern, action, outside FROM permission_rules WHERE kind = 'command' AND scope = ? AND target_id = ? ORDER BY sort, rowid",
    t.scope,
    t.id,
  ).map((r) => ({ pattern: r.pattern, action: r.action, outside: r.outside === 1 }));
}

/** 一覧の版。ほかの画面で先に変えられたことを見分ける */
const versionOf = (rules: PermissionRule[]) =>
  createHash("sha256").update(JSON.stringify(rules)).digest("hex").slice(0, 16);

function targetName(db: DatabaseSync, t: RuleTarget): string {
  if (t.scope === "company") return "会社全体";
  const r =
    t.scope === "employee"
      ? one<{ name: string }>(db, "SELECT name FROM employees WHERE id = ? AND dismissed_at IS NULL", t.id)
      : one<{ name: string }>(db, "SELECT title AS name FROM projects WHERE id = ? AND deleted_at IS NULL", t.id);
  if (!r)
    throw new OperationError(t.scope === "employee" ? "社員が見つかりません" : "プロジェクトが見つかりません", 404);
  return r.name;
}

/** 画面に示す許可ルール。others は、この持ち主のルールより強いことがある、ほかの所のルール */
export function permissionRules(db: DatabaseSync, t: RuleTarget): PermissionRules {
  const name = targetName(db, t);
  const rules = rows(db, t);
  const others: PermissionRules["others"] = [];
  if (t.scope !== "company")
    others.push({ scope: "company", name: "会社全体", rules: rows(db, { scope: "company", id: "" }) });
  if (t.scope === "project") {
    // その部署の社員のルール（依頼の前で部署が決まっていなければ、いる社員すべて）
    const p = one<{ department_id: string | null }>(db, "SELECT department_id FROM projects WHERE id = ?", t.id);
    for (const e of all<{ id: string; name: string }>(
      db,
      `SELECT id, name FROM employees WHERE dismissed_at IS NULL AND (? IS NULL OR department_id = ?)
          AND id IN (SELECT target_id FROM permission_rules WHERE scope = 'employee') ORDER BY created_at`,
      p?.department_id ?? null,
      p?.department_id ?? null,
    ))
      others.push({ scope: "employee", name: e.name, rules: rows(db, { scope: "employee", id: e.id }) });
  }
  return { scope: t.scope, name, rules, version: versionOf(rules), others };
}

function clean(input: unknown, scope: RuleScope): PermissionRule[] {
  if (!Array.isArray(input)) throw new OperationError("許可ルールの形が正しくありません");
  if (input.length > MAX_RULES) throw new OperationError(`許可ルールは${MAX_RULES}件までです`);
  const seen = new Set<string>();
  return input.map((x: Record<string, unknown>) => {
    const pattern = typeof x?.pattern === "string" ? x.pattern.trim() : "";
    const action = String(x?.action ?? "");
    const outside = x?.outside === true;
    if (!pattern) throw new OperationError("コマンドを入力してください");
    if (pattern.length > 500 || /[\r\n\0]/.test(pattern))
      throw new OperationError("コマンドは1行、500字までで入力してください");
    if (!ACTIONS.includes(action)) throw new OperationError("「許可・確認・禁止」から選んでください");
    if (seen.has(pattern)) throw new OperationError(`「${pattern}」が2つあります`);
    seen.add(pattern);
    // 外で動かすコマンドは、会社全体とプロジェクトだけで決める（Q136 (1)）
    if (outside && scope === "employee")
      throw new OperationError("サンドボックスの外で動かすコマンドは、会社全体かプロジェクトで決めます");
    if (outside && action === "deny") throw new OperationError("禁止したコマンドは、サンドボックスの外で動かせません");
    // すべてのコマンドを外で動かすのは「サンドボックスなし」と同じ。危険の確認がある、そちらで選ぶ
    if (outside && /^\*/.test(pattern))
      throw new OperationError(
        "コマンドの名前から書いてください。すべてを外で動かすには、サンドボックスの設定で選びます",
      );
    return { pattern, action: action as PermissionAction, outside };
  });
}

/** 制限を緩める変更か（緩める変更はPCでだけ行う。Q135 (6)・Q136 (6)） */
export function loosens(before: PermissionRule[], after: PermissionRule[]): boolean {
  const strict = (list: PermissionRule[], pattern: string) =>
    PERMISSION_STRICTNESS[list.find((r) => r.pattern === pattern)?.action ?? "mode"];
  const outside = (list: PermissionRule[], pattern: string) =>
    list.find((r) => r.pattern === pattern)?.outside ?? false;
  return [...new Set([...before, ...after].map((r) => r.pattern))].some(
    (p) => strict(after, p) < strict(before, p) || (outside(after, p) && !outside(before, p)),
  );
}

/** 許可ルールを保存する（一覧をまとめて置き換える）。desktop が false のときは、制限を強める変更だけを受け付ける */
export function savePermissionRules(
  ctx: Ctx,
  t: RuleTarget,
  input: { rules: unknown; version: unknown },
  o: { desktop: boolean },
): PermissionRules {
  const name = targetName(ctx.db, t);
  const after = clean(input.rules, t.scope);
  tx(ctx.db, () => {
    const before = rows(ctx.db, t);
    if (input.version !== versionOf(before)) throw new OperationError(STALE_MESSAGE, 409, true);
    if (!o.desktop && loosens(before, after)) throw new OperationError("制限を緩める変更はPCで行います", 403);
    if (versionOf(after) === versionOf(before)) return;
    run(ctx.db, "DELETE FROM permission_rules WHERE kind = 'command' AND scope = ? AND target_id = ?", t.scope, t.id);
    after.forEach((r, i) => {
      run(
        ctx.db,
        "INSERT INTO permission_rules (id, scope, target_id, kind, pattern, action, outside, sort, created_at) VALUES (?, ?, ?, 'command', ?, ?, ?, ?, ?)",
        newId("rule"),
        t.scope,
        t.id,
        r.pattern,
        r.action,
        r.outside ? 1 : 0,
        i,
        now(),
      );
    });
    const text = (r: PermissionRule) =>
      `${r.pattern}（${PERMISSION_ACTION_LABEL[r.action]}${r.outside ? "・サンドボックスの外" : ""}）`;
    const had = new Set(before.map(text));
    const has = new Set(after.map(text));
    const added = after.map(text).filter((x) => !had.has(x));
    const removed = before.map(text).filter((x) => !has.has(x));
    addHistory(ctx, {
      kind: "permission_rules",
      summary: `許可ルールを変更（${t.scope === "company" ? name : `「${name}」`}）：${[
        added.length ? `追加 ${added.join("、")}` : "",
        removed.length ? `外した ${removed.join("、")}` : "",
      ]
        .filter(Boolean)
        .join("／")}`.slice(0, 1000),
      ...(t.scope === "project" && { projectId: t.id }),
      device: ctx.device ?? null,
    });
  });
  ctx.bus.emit(
    { topic: "settings" },
    { topic: "org" },
    ...(t.scope === "project" ? [{ topic: "projects" as const, projectId: t.id }] : []),
  );
  return permissionRules(ctx.db, t);
}

// ── 起動のたびに渡すもの ─────────────────────────

export interface RunRules {
  allow: string[];
  ask: string[];
  deny: string[];
  /** サンドボックスの外で動かすコマンド */
  outside: string[];
  /** Manual のとき、CEOへの確認に回すために「確認」として渡すコマンド（CEOが「確認」にしたものではない） */
  promptOnly: string[];
}

/**
 * この社員の今回の起動に効く、会社全体・社員・プロジェクトの許可ルール。
 * AIDC はサンドボックスの中のコマンドのために Bash をまとめて許すため、外で動かすだけのコマンドは Manual でも確認なしで
 * 通ってしまう（t1 manual）。Manual ではそれを「確認」として渡し、権限モードどおりCEOに聞く
 */
export function rulesForRun(
  db: DatabaseSync,
  o: { employeeId: string; runId: string; manual: boolean; fence: Fence; external: string },
): RunRules {
  const p = one<{ project_id: string }>(db, "SELECT project_id FROM project_runs WHERE id = ?", o.runId);
  const list = [
    ...rows(db, { scope: "company", id: "" }),
    ...rows(db, { scope: "employee", id: o.employeeId }),
    ...(p ? rows(db, { scope: "project", id: p.project_id }) : []),
  ];
  const of = (a: PermissionAction) => [...new Set(list.filter((r) => r.action === a).map((r) => r.pattern))];
  // 外部送信の制限があるときと、サンドボックスなしのときは、外で動かすコマンドの一覧を使わない（Q136 (6)）
  const outside =
    o.external === "all" && o.fence !== "none" ? [...new Set(list.filter((r) => r.outside).map((r) => r.pattern))] : [];
  const allow = of("allow");
  const ask = of("ask");
  const promptOnly = o.manual ? outside.filter((c) => !allow.includes(c) && !ask.includes(c)) : [];
  return { allow, ask, deny: of("deny"), outside, promptOnly };
}

const glob = (pattern: string) => {
  const p = pattern.replace(/:\*$/, " *");
  const re = p
    .split("*")
    .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join("[\\s\\S]*");
  // 「git push *」は、続きのない「git push」にも当たる（Claude Code と同じ）
  return new RegExp(`^${re.replace(/ \[\\s\\S\]\*$/, "(?: [\\s\\S]*)?")}$`);
};
/** つないだコマンドの1つずつ（引用符の中までは見ない。確認を増やす側にだけ使う） */
const parts = (command: string) => [command.trim(), ...command.split(/&&|\|\||[;|&\n]/).map((x) => x.trim())];

/** コマンドがルールに当たるか。つないだコマンドは、どれか1つでも当たれば当たるとみなす */
export const matchesAny = (patterns: readonly string[], command: string) =>
  patterns.some((p) => parts(command).some((c) => glob(p).test(c)));

/** つなぎや置き換えのない1つのコマンドが、ルールに当たるか（通す側に使う） */
export const matchesPlain = (patterns: readonly string[], command: string) =>
  !/[;&|`$()<>\n\\]/.test(command) && patterns.some((p) => glob(p).test(command.trim()));

// ── 用途の名前で選ぶコマンド（Q136 (2)） ─────────────────

export function commandUses(unityBin?: string): CommandUse[] {
  return [
    {
      key: "github",
      label: "GitHub に送る",
      commands: ["git push *", "gh *"],
      // 標準の設定では防げない（t1 husky）
      warning: "husky などでフックを使うリポジトリでは、社員が書いたフックも、サンドボックスの外で動きます。",
    },
    { key: "sim", label: "iOS シミュレーター", commands: ["xcrun simctl *", "axe *"] },
    { key: "device", label: "iPhone・iPad の実機", commands: ["xcrun devicectl *"] },
    ...(unityBin ? [{ key: "unity", label: "Unity", commands: [`${unityBin} *`] }] : []),
    { key: "expo", label: "Expo に公開", commands: ["eas *"] },
  ];
}

// ── 標準で試す（Q137） ──────────────────────────

const isTrial = (v: string): v is StandardTrial => (STANDARD_TRIALS as readonly string[]).includes(v);
const trialList = (v: string | undefined): StandardTrial[] => (v ?? "").split(",").filter(isTrial);

export const trialsOfProject = (db: DatabaseSync, projectId: string) =>
  trialList(one<{ v: string }>(db, "SELECT standard_trials AS v FROM projects WHERE id = ?", projectId)?.v);

export const trialsOfRun = (db: DatabaseSync, runId: string) =>
  trialList(
    one<{ v: string }>(
      db,
      "SELECT p.standard_trials AS v FROM project_runs r JOIN projects p ON p.id = r.project_id WHERE r.id = ?",
      runId,
    )?.v,
  );

export function setProjectTrials(ctx: Ctx, projectId: string, input: unknown) {
  const p = one<{ title: string; standard_trials: string }>(
    ctx.db,
    "SELECT title, standard_trials FROM projects WHERE id = ? AND deleted_at IS NULL",
    projectId,
  );
  if (!p) throw new OperationError("プロジェクトが見つかりません", 404);
  if (!Array.isArray(input) || input.some((x) => typeof x !== "string" || !isTrial(x)))
    throw new OperationError("試す道具を選んでください");
  const next = STANDARD_TRIALS.filter((k) => input.includes(k));
  if (next.join(",") === p.standard_trials) return;
  run(ctx.db, "UPDATE projects SET standard_trials = ?, updated_at = ? WHERE id = ?", next.join(","), now(), projectId);
  addHistory(ctx, {
    kind: "project_trials",
    summary: `「${p.title}」で標準で試す道具を変更：${next.length ? next.map((k) => TRIAL_LABEL[k]).join("、") : "なし（すべて AIDC の道具）"}`,
    projectId,
    device: ctx.device ?? null,
  });
  ctx.bus.emit({ topic: "projects", projectId });
}

export const TRIAL_LABEL: Record<StandardTrial, string> = {
  github: "GitHub",
  browser: "ブラウザでの確認",
  ios: "iOS での確認",
  unity: "Unity とゲームの画面",
  device: "実機での確認",
};

/** その権限が、標準で試している AIDC の道具のものか */
export const triedCapability = (trials: readonly StandardTrial[], c: Capability): StandardTrial | undefined =>
  trials.find((t) => (t === "github" ? c.startsWith("github:") : c === t));

/** 標準で試している AIDC の道具の権限を除く（社員の権限そのものは変えない） */
export const withoutTried = (trials: readonly StandardTrial[], caps: Capability[]) =>
  caps.filter((c) => !triedCapability(trials, c));
