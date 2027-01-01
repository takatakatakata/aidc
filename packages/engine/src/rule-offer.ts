// 権限プロンプトに答えるときに、許可ルールへ足す・「確認」を「許可」に変える（Q135 (7)、M28 段階B）。
// 足したルールは許可ルールの一覧（permission_rules）にそのまま入り、次の起動から Claude Code に渡る。

import type { PermissionRule, RuleOffer } from "@aidc/shared";
import { fenceOfProject } from "./command-fence.ts";
import { harmless, irreversible, splitCommand, wideOf } from "./command-parts.ts";
import type { Ctx } from "./ops.ts";
import {
  askRulesFor,
  matchesAny,
  matchesOne,
  permissionRules,
  type RuleTarget,
  rulesForRun,
  savePermissionRules,
} from "./permission-rules.ts";
import { externalMode } from "./permissions.ts";
import { OperationError, STALE_MESSAGE } from "./util.ts";

/** 答える確認のうち、ルールを決めるのに使うもの */
export interface OfferInput {
  tool: string;
  detail: string;
  /** サンドボックスの外で動く */
  unsandboxed: boolean;
  domains: string[];
  byRule: boolean;
  employeeId: string;
  runId: string;
  projectId: string;
}

/** ルールにできるコマンドの確認なら、選べるものを返す。できなければ null（いままでどおり、同じコマンドだけを今後も許可できる） */
export function ruleOffer(db: Ctx["db"], c: OfferInput): RuleOffer | null {
  // 通信先を足すだけの操作は、ドメインごとに効かせる（Q123 (6)）
  if (c.tool !== "Bash" || (!c.unsandboxed && c.domains.length > 0)) return null;
  const fence = fenceOfProject(db, c.projectId);
  const external = externalMode(db);
  // 外部送信の制限があるときは、外で動かすコマンドの一覧を使わない（Q136 (6)）
  if (c.unsandboxed && external !== "all") return null;
  const outside = c.unsandboxed && fence !== "none";
  const rules = rulesForRun(db, { employeeId: c.employeeId, runId: c.runId, manual: false, fence, external });
  if (c.byRule) {
    const asks = askRulesFor(db, { employeeId: c.employeeId, projectId: c.projectId }, c.detail);
    if (!asks.length) return null;
    // 外で動かす指定はプロジェクトのルールにだけ足せる
    const needs = outside && !matchesAny(rules.outside, c.detail);
    const canAllow = asks.every((r) => r.scope !== "company" && !(needs && r.scope === "employee"));
    return { parts: [], outside: needs, asks, canAllow };
  }
  const covered = (p: string) =>
    rules.allow.some((r) => matchesOne(r, p)) && (!outside || rules.outside.some((r) => matchesOne(r, p)));
  const parts = splitCommand(c.detail)?.filter((p) => !harmless(p) && !covered(p));
  if (!parts?.length || parts.some((p) => p.length > 500)) return null;
  return {
    parts: [...new Set(parts)].map((command) => ({ command, ...wideOf(command), irreversible: irreversible(command) })),
    outside,
    asks: [],
    canAllow: false,
  };
}

/** CEOが選んだこと。add は許可ルールに足す、allow は「確認」のルールを「許可」に変える */
export type RuleAnswer =
  | { kind: "add"; to: "project" | "employee"; rules: { command: string; pattern: string }[] }
  | { kind: "allow" };

/** 足した・変えたルール。動いている社員にも、その場で効かせる */
export interface Grant {
  added: PermissionRule[];
  /** 「許可」に変えたルール */
  changed: PermissionRule[];
  text: string;
}

function edit(ctx: Ctx, t: RuleTarget, change: (rules: PermissionRule[]) => PermissionRule[]) {
  const now = permissionRules(ctx.db, t);
  savePermissionRules(ctx, t, { rules: change(now.rules), version: now.version }, { desktop: true });
}

/** 選んだとおりに許可ルールを変える（PC からだけ。呼ぶ側で確かめる） */
export function applyRuleAnswer(ctx: Ctx, c: OfferInput, a: RuleAnswer): Grant {
  const offer = ruleOffer(ctx.db, c);
  // 画面を開いたあとに、ルールやサンドボックスが変わった
  if (!offer) throw new OperationError(STALE_MESSAGE, 409, true);
  const project: RuleTarget = { scope: "project", id: c.projectId };
  const employee: RuleTarget = { scope: "employee", id: c.employeeId };
  if (a.kind === "allow") {
    if (!offer.canAllow)
      throw new OperationError("このルールは、ここでは変えられません。許可ルールの一覧で変えてください");
    const changed: PermissionRule[] = [];
    for (const t of [project, employee]) {
      const mine = offer.asks.filter((r) => r.scope === t.scope).map((r) => r.pattern);
      if (!mine.length) continue;
      edit(ctx, t, (rules) =>
        rules.map((r) => {
          if (r.action !== "ask" || !mine.includes(r.pattern)) return r;
          const next: PermissionRule = { ...r, action: "allow", outside: r.outside || offer.outside };
          changed.push(next);
          return next;
        }),
      );
    }
    return { added: [], changed, text: `${changed.map((r) => r.pattern).join("、")} を「許可」に変更` };
  }
  if (a.to !== "project" && a.to !== "employee") throw new OperationError("効く範囲を選んでください");
  if (offer.outside && a.to === "employee")
    throw new OperationError("サンドボックスの外で動くコマンドは、社員ごとには決められません");
  if (!a.rules.length) throw new OperationError("追加するコマンドを選んでください");
  const added = a.rules.map(({ command, pattern: raw }): PermissionRule => {
    const part = offer.parts.find((p) => p.command === command);
    if (!part) throw new OperationError(STALE_MESSAGE, 409, true);
    const pattern = raw.trim();
    if (!pattern) throw new OperationError("コマンドを入力してください");
    if (pattern !== command) {
      if (part.why) throw new OperationError(`「${command.slice(0, 80)}」は、このコマンドだけを追加できます`);
      if (/^\S*\*/.test(pattern)) throw new OperationError("コマンドの名前から書いてください");
      if (!matchesOne(pattern, command)) throw new OperationError("今回のコマンドに当たる形で入力してください");
    }
    return { pattern, action: "allow", outside: offer.outside };
  });
  edit(ctx, a.to === "project" ? project : employee, (rules) => {
    const list = [...rules];
    for (const r of added) {
      const i = list.findIndex((x) => x.pattern === r.pattern);
      const had = list[i];
      if (!had) list.push(r);
      else if (had.action === "deny" || had.action === "ask") throw new OperationError(STALE_MESSAGE, 409, true);
      else list[i] = { ...had, action: "allow", outside: had.outside || r.outside };
    }
    return list;
  });
  return { added, changed: [], text: `${added.map((r) => r.pattern).join("、")} を許可ルールに追加` };
}
