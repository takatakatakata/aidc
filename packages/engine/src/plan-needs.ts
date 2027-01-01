// 計画のときの権限の確認（要件 Q138、M28 段階D）。
// 部長が計画書のステップに書いた「要る権限」を、担当がいま使える権限と許可ルールに比べ、足りないものだけを計画書の確認で
// CEO に聞く。足りないものは保存せず、開くたび・承認するたびに調べ直す（ほかの画面で先に足されたものを、二重に聞かないため）。

import type { DatabaseSync } from "node:sqlite";
import {
  type Capability,
  GITHUB_LEVELS,
  isToolCapability,
  NEED_ANSWER_LABEL,
  type NeedAnswer,
  type PermissionRule,
  type PlanNeed,
  type PlanShortage,
  RULE_SCOPE_LABEL,
  splitGithubCapability,
  splitToolCapability,
  type ToolCapability,
} from "@aidc/shared";
import { findTool } from "./advisor-rights.ts";
import { allowCompanyMcp, hasCapability, mcpServerNames, toolAllowed } from "./claude-tools.ts";
import { fenceOf } from "./command-fence.ts";
import { irreversible, splitCommand, wideOf } from "./command-parts.ts";
import { addHistory, type Ctx, grantCapability, scopeLabel } from "./ops.ts";
import {
  askRulesFor,
  commandUses,
  matchesAny,
  matchesOne,
  permissionRules,
  type RunRules,
  rulesForRun,
  savePermissionRules,
  TRIAL_LABEL,
  trialsOfRun,
  triedCapability,
} from "./permission-rules.ts";
import {
  capabilitiesOf,
  capabilityLabel,
  externalMode,
  isDefaultTool,
  judge,
  judgeText,
  parseCapability,
  roleTools,
} from "./permissions.ts";
import { pcOnly } from "./personnel.ts";
import { all, OperationError, one } from "./util.ts";

/** 計画書に残す形（plan_steps.needs）。capability か run（サンドボックスの外で動かすコマンド）のどちらか */
export interface StoredNeed {
  capability?: Capability;
  run?: string;
  why: string;
  recommend?: NeedAnswer;
  recommendWhy?: string;
}

/** 部長に直してもらう誤り */
export class NeedError extends Error {}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

export function storedNeeds(json: string | null | undefined): StoredNeed[] | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? (v as StoredNeed[]) : null;
  } catch {
    return null;
  }
}

/** コマンドの形を確かめる。サンドボックスの外で動かすため、何でも実行できる広い形は受け付けない */
function commandPattern(raw: string, at: string): string {
  const p = raw.replace(/^`|`$/g, "").trim();
  if (!p || p.length > 500 || /[\r\n\0]/.test(p)) throw new NeedError(`${at}の run は、コマンドを1行で書いてください`);
  if (commandUses().some((u) => u.commands.includes(p))) return p;
  if (splitCommand(p)?.length !== 1)
    throw new NeedError(`${at}の run「${p}」は、つなぎや変数を使わず、1つのコマンドで書いてください`);
  if (!p.includes("*")) return p;
  const before = p.slice(0, p.indexOf("*")).trim().split(/\s+/).filter(Boolean);
  const { why } = wideOf(before.join(" "));
  if (before.length < 2 || why === "deletes" || (why === "runs" && before.length < 3))
    throw new NeedError(
      `${at}の run「${p}」は広すぎます。道具と操作まで書くか（例：git push *）、そのまま実行する1つのコマンドを書いてください`,
    );
  return p;
}

interface Who {
  db: DatabaseSync;
  runId: string;
  projectId: string;
  employeeId: string;
}

const rulesOf = (w: Who): RunRules =>
  rulesForRun(w.db, {
    employeeId: w.employeeId,
    runId: w.runId,
    manual: false,
    fence: fenceOf(w.db, w.runId),
    external: externalMode(w.db),
  });

/** その権限をもう使えるか。GitHub は上の段階を持っていればよい */
function holds(w: Who, c: Capability): boolean {
  const have = capabilitiesOf(w.db, { employeeId: w.employeeId, runId: w.runId });
  const g = splitGithubCapability(c);
  if (g)
    return have.some((x) => {
      const h = splitGithubCapability(x);
      return (
        h?.repo.toLowerCase() === g.repo.toLowerCase() &&
        GITHUB_LEVELS.indexOf(h.level) >= GITHUB_LEVELS.indexOf(g.level)
      );
    });
  return hasCapability(w.db, have, c);
}

/** 会社全体でまだ許可していない MCP（ここだけは返さずに、会社全体の許可も一緒に聞く） */
const newMcp = (db: DatabaseSync, c: Capability) => c.startsWith("mcp:") && !toolAllowed(db, c as ToolCapability);

/** CEO に聞いても使えないものなら、その理由 */
function blocked(w: Who, n: StoredNeed): string | undefined {
  if (n.run !== undefined) {
    if (matchesAny(rulesOf(w).deny, n.run)) return "許可ルールで禁止しています";
    if (externalMode(w.db) !== "all")
      return "設定 › 権限で外部への送信を止めているため、サンドボックスの外では動かせません";
    return undefined;
  }
  const c = n.capability as Capability;
  const trial = triedCapability(trialsOfRun(w.db, w.runId), c);
  if (trial)
    return `「${TRIAL_LABEL[trial]}」は、CEOがこのプロジェクトで Claude Code の標準の機能で試しています。needs には書かず、【標準で試す】のやり方で進めてください`;
  if (holds(w, c)) return undefined;
  if (newMcp(w.db, c)) return externalMode(w.db) === "all" ? undefined : judgeText("external");
  const j = judge(w.db, w.runId, c);
  return j.ok ? undefined : judgeText(j.reason);
}

/** 部長が書いた要る権限を読み、CEO に聞いても使えないもの・ない名前は受け付けない。employeeId がなければ人員待ち */
export function readNeeds(
  w: Omit<Who, "employeeId"> & { employeeId: string | null },
  raw: unknown,
  seq: number,
): StoredNeed[] | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) throw new NeedError(`ステップ${seq}の needs は配列で書いてください（要らなければ []）`);
  const out: StoredNeed[] = [];
  raw.forEach((x, i) => {
    const at = `ステップ${seq}の needs の${i + 1}件目`;
    const o = (x ?? {}) as Record<string, unknown>;
    const cap = text(o.capability);
    const command = text(o.run);
    if (Boolean(cap) === Boolean(command))
      throw new NeedError(`${at}は、capability か run のどちらか1つを書いてください`);
    const why = text(o.why);
    if (!why) throw new NeedError(`${at}の why（何に使うか）を書いてください`);
    const need: StoredNeed = { why };
    if (command) need.run = commandPattern(command, at);
    else {
      let c: Capability | undefined = parseCapability(cap);
      if (!c)
        throw new NeedError(
          `${at}の capability「${cap}」は、権限の名前ではありません（web・command・browser・ios・ultracode・install・github:<owner/repo>:<段階>・skill:<名前>・plugin:<名前>・mcp:<名前>）`,
        );
      if (isToolCapability(c)) {
        try {
          c = findTool(w.db, c, `${at}の capability`);
        } catch (e) {
          throw new NeedError((e as Error).message);
        }
      }
      need.capability = c;
    }
    const rec = text(o.recommend);
    const fits: readonly string[] = command ? ["ask", "allow"] : ["project", "always"];
    if (rec && !fits.includes(rec)) throw new NeedError(`${at}の recommend は ${fits.join(" か ")} で書いてください`);
    if (rec) need.recommend = rec as NeedAnswer;
    if (text(o.recommend_why)) need.recommendWhy = text(o.recommend_why);
    if (w.employeeId) {
      const why = blocked({ ...w, employeeId: w.employeeId }, need);
      if (why)
        throw new NeedError(
          `${at}「${need.run ?? capabilityLabel(need.capability ?? "")}」は使えません：${why}。別のやり方か担当に直してください`,
        );
      const ios = need.capability === "ios" && !["wide", "none"].includes(fenceOf(w.db, w.runId));
      if (ios)
        throw new NeedError(
          `${at}「iOS での確認」は、サンドボックス「強化」では使えません。使わない計画にするか、message_ceo で、このプロジェクトのサンドボックスを「標準」にしてよいかを聞いてください`,
        );
    }
    out.push(need);
  });
  return out;
}

/** 書かれた権限に、それだけでは使えないもの（コマンドと iOS での確認には Bash が要る）を足す */
function expand(needs: readonly StoredNeed[]): StoredNeed[] {
  if (needs.some((n) => n.capability === "command")) return [...needs];
  const by = needs.find((n) => n.run !== undefined || n.capability === "ios");
  if (!by) return [...needs];
  const what = by.run === undefined ? "iOS での確認" : by.run;
  return [...needs, { capability: "command", why: `${what} を使うために要ります。` }];
}

/** コマンドが、CEO の決めたルールでサンドボックスの外で動くか（サンドボックスなしなら、初めから外） */
const runsOutside = (w: Who, pattern: string) => {
  const r = rulesOf(w);
  return r.unfenced || r.outside.some((x) => matchesOne(x, pattern));
};

const lacks = (w: Who, n: StoredNeed) =>
  n.run !== undefined ? !runsOutside(w, n.run) : !holds(w, n.capability as Capability);

/** ステップの詳細に示す、要る権限（書かれていない計画書は null） */
export function needsView(w: Omit<Who, "employeeId"> & { employeeId: string | null }, json: string): PlanNeed[] | null {
  const needs = storedNeeds(json);
  if (!needs) return null;
  return needs.map((n) => ({
    label: n.run ?? capabilityLabel(n.capability ?? ""),
    command: n.run !== undefined,
    why: n.why,
    missing: w.employeeId !== null && lacks({ ...w, employeeId: w.employeeId }, n),
  }));
}

interface StepRow {
  seq: number;
  assignee_id: string | null;
  needs: string;
  status: string;
}

const placeOf = (db: DatabaseSync, planId: string) =>
  one<{ run_id: string; project_id: string }>(
    db,
    "SELECT p.run_id, r.project_id FROM plans p JOIN project_runs r ON r.id = p.run_id WHERE p.id = ?",
    planId,
  );

/** この計画に要り、担当がまだ使えないもの。同じ社員の同じ権限、同じコマンドは1件にまとめる */
export function planShortages(db: DatabaseSync, planId: string): PlanShortage[] {
  const place = placeOf(db, planId);
  if (!place) return [];
  const found = new Map<string, PlanShortage>();
  for (const s of all<StepRow>(
    db,
    "SELECT seq, assignee_id, needs, status FROM plan_steps WHERE plan_id = ? ORDER BY seq",
    planId,
  )) {
    if (!s.assignee_id || s.status === "done") continue;
    const w: Who = { db, runId: place.run_id, projectId: place.project_id, employeeId: s.assignee_id };
    for (const n of expand(storedNeeds(s.needs) ?? [])) {
      if (!lacks(w, n)) continue;
      const key: string = n.run !== undefined ? `run:${n.run}` : `${s.assignee_id}:${n.capability}`;
      const had = found.get(key);
      const item: PlanShortage = had ?? (n.run !== undefined ? commandItem(key, n.run) : capabilityItem(w, key, n));
      if (!had) found.set(key, item);
      if (!item.employeeIds.includes(s.assignee_id)) item.employeeIds.push(s.assignee_id);
      if (!item.steps.includes(s.seq)) item.steps.push(s.seq);
      if (!item.why.includes(n.why)) item.why.push(n.why);
      if (n.recommend && !item.recommend) {
        item.recommend = n.recommend;
        item.recommendWhy = n.recommendWhy ?? "";
      }
      if (n.run !== undefined) {
        // ほかの所に「確認」のルールがあると、ここで「許可」にしても確認が届く
        const asks = askRulesFor(db, { employeeId: w.employeeId, projectId: w.projectId }, n.run);
        for (const a of asks) {
          const note = `${RULE_SCOPE_LABEL[a.scope]}の許可ルール「${a.pattern}」が「確認」のため、毎回確認します。`;
          if (!item.notes.includes(note)) item.notes.push(note);
        }
        if (asks.length) item.options = item.options.filter((o) => o !== "allow");
      }
    }
  }
  for (const i of found.values()) if (i.recommend && !i.options.includes(i.recommend)) delete i.recommend;
  return [...found.values()];
}

function commandItem(key: string, pattern: string): PlanShortage {
  return {
    key,
    kind: "command",
    label: pattern,
    employeeIds: [],
    steps: [],
    why: [],
    recommendWhy: "",
    options: ["ask", "allow", "no"],
    pcOnly: ["allow"],
    notes: [
      "サンドボックスの外で動きます。",
      ...(irreversible(pattern)
        ? ["取り消せないことがある操作（公開・送信・削除）です。「許可」にすると、次から確認は届きません。"]
        : []),
    ],
  };
}

function capabilityItem(w: Who, key: string, n: StoredNeed): PlanShortage {
  const c = n.capability as Capability;
  const notes: string[] = [];
  let options: NeedAnswer[] = ["project", "always", "no"];
  if (newMcp(w.db, c))
    notes.push("会社全体でもまだ許可していないため、許可すると、会社全体の一覧（設定 › ツール）にも加わります。");
  // 役割で外したスキル・プラグインは、社員ごとには戻せない
  if (isDefaultTool(c) && roleTools(w.db, w.employeeId).roleOff.includes(c as ToolCapability)) {
    options = ["project", "no"];
    notes.push("この社員の役割で外しています。常に使わせるには、役割の編集で戻します。");
  }
  return {
    key,
    kind: "capability",
    label: capabilityLabel(c),
    employeeIds: [],
    steps: [],
    why: [],
    recommendWhy: "",
    options,
    // 会社全体の許可は、設定と同じく PC でだけ広げる
    pcOnly: newMcp(w.db, c) ? ["project", "always"] : [],
    notes,
  };
}

/** 計画の承認と一緒に届いた答えを反映し、足したものを文で返す（トランザクションの中で呼ぶ） */
export function applyPlanNeeds(
  ctx: Ctx,
  planId: string,
  answers: Record<string, unknown> | undefined,
  actorId: string,
): string[] {
  const list = planShortages(ctx.db, planId);
  const place = placeOf(ctx.db, planId);
  if (!list.length || !place) return [];
  const picked = list.map((s) => {
    const a = answers?.[s.key] as NeedAnswer | undefined;
    // 画面を開いたあとに、足りないものが増えた・選べるものが変わった
    if (!a || !s.options.includes(a))
      throw new OperationError("足りない権限が変わりました。計画書を開き直して、選んでから承認してください", 409, true);
    return { s, a };
  });
  if (picked.some((p) => p.a === "no"))
    throw new OperationError("許可しない権限があるため、承認できません。差し戻して、別のやり方を頼んでください");
  if (picked.some((p) => p.s.pcOnly.includes(p.a))) pcOnly(ctx, "この権限の許可");

  const commands = picked.filter((p) => p.s.kind === "command");
  if (commands.length) {
    const target = { scope: "project" as const, id: place.project_id };
    const now = permissionRules(ctx.db, target);
    const rules: PermissionRule[] = [...now.rules];
    for (const { s, a } of commands) {
      const rule: PermissionRule = { pattern: s.label, action: a === "allow" ? "allow" : "ask", outside: true };
      const i = rules.findIndex((r) => r.pattern === s.label);
      if (i < 0) rules.push(rule);
      else rules[i] = rule;
    }
    // 「毎回確認」はスマホからも足せる（動かすたびに CEO が確かめるため）。「許可」は上で PC に限っている
    savePermissionRules(ctx, target, { rules, version: now.version }, { desktop: true });
  }
  const dept = one<{ department_id: string }>(
    ctx.db,
    "SELECT department_id FROM project_runs WHERE id = ?",
    place.run_id,
  );
  const texts: string[] = [];
  for (const { s, a } of picked) {
    if (s.kind === "command") {
      texts.push(`コマンド ${s.label}（${NEED_ANSWER_LABEL[a]}）`);
      continue;
    }
    const employeeId = s.employeeIds[0] ?? "";
    const capability = s.key.slice(employeeId.length + 1) as Capability;
    if (newMcp(ctx.db, capability)) allowCompanyMcp(ctx, splitToolCapability(capability)?.name ?? "");
    const scope = a === "always" ? "employee" : "run";
    grantCapability(ctx, {
      scope,
      runId: place.run_id,
      employeeId,
      departmentId: dept?.department_id ?? "",
      capability,
    });
    addHistory(ctx, {
      kind: "permission_approved",
      summary: `${s.label}の追加をCEOが計画書の承認と一緒に承認（${scopeLabel(scope)}）`,
      actorId,
      runId: place.run_id,
      data: { capability, employeeId, scope, planId },
    });
    const who = one<{ handle: string }>(ctx.db, "SELECT handle FROM employees WHERE id = ?", employeeId)?.handle;
    texts.push(`@${who} の${s.label}（${NEED_ANSWER_LABEL[a]}）`);
  }
  ctx.bus.emit({ topic: "org" }, { topic: "settings" });
  return texts;
}

/** 定期プロジェクトの次の回：前回の計画で足した「このプロジェクトの間だけ」の権限を引き継ぐ（計画書の確認をしないため） */
export function carryPlanGrants(ctx: Ctx, fromPlanId: string, toRunId: string) {
  const from = placeOf(ctx.db, fromPlanId);
  if (!from) return;
  const seen = new Set<string>();
  for (const s of all<StepRow>(
    ctx.db,
    "SELECT seq, assignee_id, needs, status FROM plan_steps WHERE plan_id = ?",
    fromPlanId,
  ))
    for (const n of expand(storedNeeds(s.needs) ?? [])) {
      const key = `${s.assignee_id}:${n.capability}`;
      if (!s.assignee_id || !n.capability || seen.has(key)) continue;
      seen.add(key);
      const had = one(
        ctx.db,
        "SELECT id FROM run_grants WHERE run_id = ? AND employee_id = ? AND capability = ?",
        from.run_id,
        s.assignee_id,
        n.capability,
      );
      if (had)
        grantCapability(ctx, {
          scope: "run",
          runId: toRunId,
          employeeId: s.assignee_id,
          departmentId: "",
          capability: n.capability,
        });
    }
}

/** 部長に伝える、許可ルールと、まだ誰かに付いていない MCP（計画の needs を書くための材料） */
export function rulesForManager(
  db: DatabaseSync,
  o: { runId: string; projectId: string; staff: readonly { id: string; handle: string }[] },
): string[] {
  const show = (rules: readonly PermissionRule[]) =>
    rules
      .map(
        (r) =>
          `\`${r.pattern}\`（${{ mode: "外で動かす", allow: "許可", ask: "毎回CEOに確認", deny: "禁止" }[r.action]}${r.outside && r.action !== "mode" ? "・サンドボックスの外で動かす" : ""}）`,
      )
      .join("、");
  const lines: string[] = [];
  const add = (name: string, rules: readonly PermissionRule[]) => {
    if (rules.length) lines.push(`- ${name}：${show(rules)}`);
  };
  add("会社全体", permissionRules(db, { scope: "company", id: "" }).rules);
  add("このプロジェクト", permissionRules(db, { scope: "project", id: o.projectId }).rules);
  for (const m of o.staff) add(`@${m.handle}`, permissionRules(db, { scope: "employee", id: m.id }).rules);
  const mcp = mcpServerNames(db);
  const names = (allowed: boolean) =>
    mcp.filter((n) => toolAllowed(db, `mcp:${n}` as ToolCapability) === allowed).join("、");
  return [
    `許可ルール（コマンド。会社全体・このプロジェクト・社員を合わせ、いちばん厳しいものが効く）：${lines.length ? "" : "なし"}`,
    ...lines,
    ...(mcp.length
      ? [
          `この Mac にある MCP：会社全体で許可済みは ${names(true) || "なし"}。まだ許可していないものは ${names(false) || "なし"}（計画の needs に書くと、CEO への確認で会社全体の許可も一緒に聞く）`,
        ]
      : []),
  ];
}
