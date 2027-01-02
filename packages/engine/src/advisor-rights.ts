import type { DatabaseSync } from "node:sqlite";
import {
  type EditChange,
  type Fence,
  isOffKind,
  type McpRule,
  mcpServerLabel,
  PERMISSION_ACTION_LABEL,
  PERMISSION_STRICTNESS,
  type PermissionMode,
  type PermissionRule,
  type Proposal,
  type ProposalOp,
  type RightsOp,
  STANDARD_TRIALS,
  type StandardTrial,
  splitToolCapability,
  type ToolCapability,
  type ToolKind,
  toolCapability,
} from "@aidc/shared";
import {
  allowCompanyMcp,
  claudeToolsView,
  companyTools,
  companyToolsOff,
  toolAllowed,
  toolLabel,
  toolList,
} from "./claude-tools.ts";
import { FENCE_LABEL, fenceLevel, fenceOfProject, setProjectFence } from "./command-fence.ts";
import { irreversible, wideOf } from "./command-parts.ts";
import { githubConnection, githubEnabled } from "./connections.ts";
import { setProjectPermissionMode } from "./op-confirm.ts";
import type { Ctx } from "./ops.ts";
import {
  commandUses,
  loosens,
  loosensMcp,
  matchesAny,
  permissionRules,
  type RuleTarget,
  savePermissionRules,
  setProjectTrials,
  TRIAL_LABEL,
  trialsOfProject,
} from "./permission-rules.ts";
import { capabilityLabel, effectiveCapabilities, externalMode, ownCapabilities, roleTools } from "./permissions.ts";
import { employeeRows, projects, roles } from "./queries.ts";
import { settingValue } from "./setting-values.ts";
import { audienceOf, gateOf } from "./tool-gate.ts";
import { OperationError, one } from "./util.ts";

// 相談役が読む・変える案にする権限の設定（要件「相談役が行える操作」(1)〜(3)、M28 段階C）。
// 許可ルール、プロジェクトの権限モード・サンドボックス・標準で試す、スキル・プラグイン・MCP。会社全体は、MCP の許可だけを案にできる。
// 保存は画面と同じ処理で行う。範囲を広げる案は印を付け、実行をPCだけにする（相談役が読んだ文に流されても、CEOが確かめる所で止めるため）。

/** 道具の使い方の誤り（相談役に直してもらう） */
export class AdvisorToolError extends Error {}

type Raw = Record<string, unknown>;

export const RIGHTS_KINDS = ["edit_rules", "edit_project_settings", "allow_mcp"] as const;
export const isRightsKind = (k: unknown): k is RightsOp["kind"] => RIGHTS_KINDS.includes(k as RightsOp["kind"]);

export const rightsTitle = (op: RightsOp) => {
  if (op.kind === "allow_mcp") return `会社全体で MCP「${mcpServerLabel(op.name)}」を許可`;
  const who = op.kind === "edit_rules" && op.scope === "employee" ? op.name : `プロジェクト「${op.name}」`;
  return `${who}の${op.kind === "edit_rules" ? "許可ルール" : "設定"}を変更`;
};

/** PCでだけ実行できる案か。印のない古い案は、権限の変更を含めば広げるものとして扱う */
export const proposalPcOnly = (ops: readonly ProposalOp[]): boolean =>
  ops.some((o) => {
    const reach = o as { widens?: boolean; pcOnly?: boolean; changes?: EditChange[] };
    return reach.pcOnly || (reach.widens ?? reach.changes?.some((c) => c.authority) ?? false);
  });

/** サンドボックスなしにする操作を含むか（守られなくなるものを確かめてから実行する。Q124） */
export const dropsFence = (p: Pick<Proposal, "ops">) =>
  p.ops.some((o) => o.kind === "edit_project_settings" && o.patch.fence === "none");

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown, what: string): unknown[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new AdvisorToolError(`${what}は配列で書いてください`);
  return v;
};

// ── スキル・プラグイン・MCP（社員と役割） ─────────────────

/** 相談役が書いた名前（mcp:Playwright など）を、いまある道具に合わせる。大文字・小文字と、プラグインの @ より後ろは省ける */
export function findTool(db: DatabaseSync, v: unknown, what: string): ToolCapability {
  const t = splitToolCapability(text(v));
  if (!t || t.name === "*")
    throw new AdvisorToolError(
      `${what}は「mcp:<名前>」「skill:<名前>」「plugin:<名前>」の形で、1つずつ書いてください（いまの値：${String(v)}）`,
    );
  const names = claudeToolsView(db)
    .tools.filter((x) => x.kind === t.kind && x.present)
    .map((x) => x.name);
  const low = (s: string) => s.toLowerCase();
  const near = names.filter((n) => low(n) === low(t.name) || low(n.replace(/@.*$/, "")) === low(t.name));
  const name = names.includes(t.name) ? t.name : near.length === 1 ? near[0] : undefined;
  if (name) return toolCapability(t.kind, name);
  const how =
    t.kind === "mcp"
      ? "CEO が Claude Code に入れてから、設定 › ツールで「MCP を検索」を押すと見つかります"
      : "CEO が Claude Code に入れると見つかります";
  throw new AdvisorToolError(
    `${what}：「${t.name}」は、この Mac の Claude Code に見つかりません。${how}。いまあるもの：${names.join("、") || "なし"}`,
  );
}

/** 社員に付けられる MCP か（会社全体で許可しているか、同じ案の allow_mcp で許可するもの） */
export function checkMcp(db: DatabaseSync, c: ToolCapability, allowing: ReadonlySet<string>) {
  if (toolAllowed(db, c) || allowing.has(c)) return;
  throw new AdvisorToolError(
    `${toolLabel(c)}は、会社全体でまだ許可していません。付けるときは、同じ案に allow_mcp（mcp: 名前）を足してください`,
  );
}

/** 同じ案の allow_mcp で許可する MCP */
export const allowingIn = (db: DatabaseSync, raw: readonly unknown[]): ReadonlySet<string> =>
  new Set(
    raw.flatMap((x) => {
      const o = (x ?? {}) as Raw;
      return o.kind === "allow_mcp"
        ? [findTool(db, `mcp:${text(o.mcp).replace(/^mcp:/, "")}`, "allow_mcp の mcp")]
        : [];
    }),
  );

export interface HeldTools {
  /** 付けている MCP */
  own: readonly ToolCapability[];
  /** 外しているスキル・プラグイン（社員は、役割から付いた MCP も） */
  off: readonly ToolCapability[];
  /** 社員のとき：役割から付く MCP と、役割で外しているもの */
  role?: { tools: readonly ToolCapability[]; off: readonly ToolCapability[] };
}

/** tools_add と tools_remove を、付けている MCP と外しているものの一覧に直す。どちらも書いていなければ undefined */
export function toolEdits(
  db: DatabaseSync,
  o: Raw,
  cur: HeldTools,
  label: string,
  allowing: ReadonlySet<string>,
): { own: ToolCapability[]; off: ToolCapability[]; changes: EditChange[]; widens: boolean } | undefined {
  const add = list(o.tools_add, `${label}の tools_add `).map((v) => findTool(db, v, `${label}の tools_add `));
  const remove = list(o.tools_remove, `${label}の tools_remove `).map((v) =>
    findTool(db, v, `${label}の tools_remove `),
  );
  if (!add.length && !remove.length) return undefined;
  const both = add.find((c) => remove.includes(c));
  if (both) throw new AdvisorToolError(`${label}：${toolLabel(both)}が、tools_add と tools_remove の両方にあります`);
  const own = new Set(cur.own);
  const off = new Set(cur.off);
  const isDefault = (c: ToolCapability) => isOffKind(splitToolCapability(c)?.kind as ToolKind);
  for (const c of add) {
    if (isDefault(c)) {
      if (!toolAllowed(db, c))
        throw new AdvisorToolError(
          `${toolLabel(c)}は、会社全体で使わせない設定です。戻すのは CEO が「設定 › ツール」で行います（案にはできません）`,
        );
      const gate = gateOf(db, c);
      if (gate && !audienceOf(gate.audience).all)
        throw new AdvisorToolError(
          `${toolLabel(c)}は、使う人を限っています。変えるのは CEO が「設定 › ツール」の「開く」で行います（案にはできません）`,
        );
      if (cur.role?.off.includes(c))
        throw new AdvisorToolError(
          `${toolLabel(c)}は、この社員の役割で外しています。戻すときは edit_role の tools_add に書いてください`,
        );
    } else {
      checkMcp(db, c, allowing);
      if (!cur.role?.tools.includes(c)) own.add(c);
    }
    off.delete(c);
  }
  for (const c of remove) {
    if (!isDefault(c) && [...cur.own, ...(cur.role?.tools ?? [])].includes("mcp:*"))
      throw new AdvisorToolError(
        `${label}：「許可した MCP すべて」が付いているため、1つだけ外す案は作れません。CEO が人事の画面から選び直します`,
      );
    own.delete(c);
    if (isDefault(c) || cur.role?.tools.includes(c)) off.add(c);
  }
  const mcpOf = (h: { own: Iterable<ToolCapability>; off: ReadonlySet<ToolCapability> }) =>
    [...new Set([...(cur.role?.tools ?? []), ...h.own])].filter((c) => !h.off.has(c));
  const before = mcpOf({ own: cur.own, off: new Set(cur.off) });
  const after = mcpOf({ own, off });
  const names = (l: ToolCapability[]) =>
    l.map((c) => (c === "mcp:*" ? "許可したものすべて" : mcpServerLabel(c.slice(4)))).join("、") || "なし";
  const changes: EditChange[] = [];
  if (names(before) !== names(after))
    changes.push({ label: "MCP", before: names(before), after: names(after), authority: true });
  for (const c of [...add, ...remove].filter(isDefault)) {
    if (off.has(c) === cur.off.includes(c)) continue;
    const word = (x: boolean) => (x ? "許可しない" : "許可");
    changes.push({
      label: toolLabel(c) ?? c,
      before: word(cur.off.includes(c)),
      after: word(off.has(c)),
      authority: true,
    });
  }
  return {
    own: [...own].sort(),
    off: [...off].sort(),
    changes,
    widens: after.some((c) => !before.includes(c)) || cur.off.some((c) => isDefault(c) && !off.has(c)),
  };
}

// ── 案を作る ─────────────────────────────

/** 依頼の前と進行中のプロジェクトを名前で探す */
function findProject(db: DatabaseSync, name: string) {
  const found = projects(db).filter((p) => p.title === name);
  if (!found.length)
    throw new AdvisorToolError(`プロジェクト「${name}」はありません。list_projects で名前を確かめてください`);
  const live = found.filter((p) => p.status === "draft" || p.status === "requested");
  if (!live.length) throw new AdvisorToolError(`プロジェクト「${name}」は終わっているため、設定を変えられません`);
  if (live.length > 1)
    throw new AdvisorToolError(`プロジェクト「${name}」が${live.length}件あり、どれか決められません`);
  return live[0] as (typeof live)[number];
}

function findWorker(db: DatabaseSync, handle: string) {
  const h = handle.replace(/^@/, "");
  const e = employeeRows(db).find((x) => x.handle === h && x.status === "active");
  if (!e) throw new AdvisorToolError(`@${h} の社員はいません。get_organization で確かめてください`);
  if (e.position !== "manager" && e.position !== "member")
    throw new AdvisorToolError("許可ルールを決められるのは、部長とメンバーだけです（CEOと相談役には効きません）");
  return e;
}

const ruleText = (r?: PermissionRule) =>
  r ? `${PERMISSION_ACTION_LABEL[r.action]}${r.outside ? "・サンドボックスの外で動かす" : ""}` : "なし";
const mcpName = (r: Pick<McpRule, "server" | "tool">) =>
  `MCP「${mcpServerLabel(r.server)}」${r.tool ? `の ${r.tool}` : "全体"}`;
/** ルールの * より前（ほかのルールに当たるかを見るため） */
const fixedPart = (pattern: string) => pattern.replace(/:\*$/, " *").split("*")[0]?.trim() ?? "";

function normalizeRules(db: DatabaseSync, o: Raw, label: string, allowing: ReadonlySet<string>): RightsOp {
  const handle = text(o.handle);
  const title = text(o.project);
  if (!handle === !title)
    throw new AdvisorToolError(
      `${label}：handle（社員の@ID）か project（プロジェクト名）の、どちらか一方を書いてください`,
    );
  const e = handle ? findWorker(db, handle) : undefined;
  const p = title ? findProject(db, title) : undefined;
  const t: RuleTarget = e ? { scope: "employee", id: e.id } : { scope: "project", id: p?.id ?? "" };
  const cur = permissionRules(db, t);
  const changes: EditChange[] = [];
  const notes: string[] = [];

  const rules = [...cur.rules];
  for (const x of list(o.commands, `${label}の commands `)) {
    const r = (x ?? {}) as Raw;
    const pattern = text(r.command).replace(/^Bash\((.*)\)$/, "$1");
    const action = text(r.action);
    if (!pattern) throw new AdvisorToolError(`${label}の commands に command（例：git push *）がありません`);
    if (!["allow", "ask", "deny", "mode", "remove"].includes(action))
      throw new AdvisorToolError(
        `${label}の「${pattern}」の action は、allow・ask・deny・mode・remove から書いてください`,
      );
    const i = rules.findIndex((y) => y.pattern === pattern);
    const before = rules[i];
    if (action === "remove") {
      if (!before)
        throw new AdvisorToolError(`${label}：「${pattern}」のルールはありません。get_permissions で確かめてください`);
      rules.splice(i, 1);
      changes.push({ label: pattern, before: ruleText(before), after: "なし", code: true });
      continue;
    }
    const outside = action !== "deny" && (typeof r.outside === "boolean" ? r.outside : (before?.outside ?? false));
    if (outside && e)
      throw new AdvisorToolError(
        `${label}：サンドボックスの外で動かすコマンドは、社員ごとには決められません。project を書いて、その社員が働くプロジェクトのルールにしてください（そのプロジェクトの社員全員に効くことを CEO に伝えます）`,
      );
    const after: PermissionRule = { pattern, action: action as PermissionRule["action"], outside };
    if (i < 0) rules.push(after);
    else rules[i] = after;
    if (ruleText(before) !== ruleText(after))
      changes.push({ label: pattern, before: ruleText(before), after: ruleText(after), code: true });
  }

  const mcp = [...cur.mcp];
  const servers = [...cur.servers.map((s) => s.name), ...[...allowing].map((c) => c.slice(4))];
  for (const x of list(o.mcp, `${label}の mcp `)) {
    const r = (x ?? {}) as Raw;
    const want = text(r.server).replace(/^mcp:/, "");
    const server = servers.find((s) => s === want) ?? servers.find((s) => s.toLowerCase() === want.toLowerCase());
    if (!server)
      throw new AdvisorToolError(
        `${label}：MCP「${want}」には許可ルールを決められません。決められるもの：${servers.join("、") || "なし"}`,
      );
    const tool = text(r.tool);
    const action = text(r.action);
    if (!["allow", "ask", "deny", "remove"].includes(action))
      throw new AdvisorToolError(`${label}の MCP「${want}」の action は、allow・ask・deny・remove から書いてください`);
    const i = mcp.findIndex((y) => y.server === server && y.tool === tool);
    const before = mcp[i];
    const word = (y?: McpRule) => (y ? PERMISSION_ACTION_LABEL[y.action] : "なし");
    if (action === "remove") {
      if (!before) throw new AdvisorToolError(`${label}：${mcpName({ server, tool })}のルールはありません`);
      mcp.splice(i, 1);
    } else if (i < 0) mcp.push({ server, tool, action: action as McpRule["action"] });
    else mcp[i] = { server, tool, action: action as McpRule["action"] };
    const after = mcp.find((y) => y.server === server && y.tool === tool);
    if (word(before) !== word(after))
      changes.push({ label: mcpName({ server, tool }), before: word(before), after: word(after) });
  }
  if (!changes.length)
    throw new AdvisorToolError(
      `${label}に、いまと違うルールがありません。get_permissions で、いまのルールを確かめてください`,
    );

  const widens = loosens(cur.rules, rules) || loosensMcp(cur.mcp, mcp);
  const changed = (r: PermissionRule) => changes.some((c) => c.label === r.pattern);
  // 変えたルールが、ほかの強いルールに負けないか、危ないものかを添える
  const around = [
    { name: "同じ一覧", rules },
    ...cur.others.map((x) => ({ name: x.scope === "company" ? "会社全体" : x.name, rules: x.rules })),
  ];
  for (const r of rules.filter(changed)) {
    const head = fixedPart(r.pattern);
    if (r.action === "allow") {
      for (const a of around)
        for (const s of a.rules)
          if (
            s.pattern !== (a.name === "同じ一覧" ? r.pattern : undefined) &&
            PERMISSION_STRICTNESS[s.action] > PERMISSION_STRICTNESS.allow &&
            (s.action === "ask" || s.action === "deny") &&
            matchesAny([s.pattern], head)
          )
            notes.push(
              `「${r.pattern}」は、${a.name}のルール「${s.pattern}」（${PERMISSION_ACTION_LABEL[s.action]}）のほうが強いため、${s.action === "deny" ? "使えないままです" : "毎回の確認が残ります"}。`,
            );
      const first = head.split(" ")[0] ?? "";
      if (
        !head ||
        (r.pattern.includes("*") && wideOf(head).why === "runs" && (head === first || wideOf(first).why !== "runs"))
      )
        notes.push(`「${r.pattern}」は、中で何でも実行できるコマンドです。`);
      else if (irreversible(r.pattern))
        notes.push(`「${r.pattern}」は、取り消せないことがある操作（公開・送信・削除）です。次から確認は届きません。`);
    }
    if (r.outside && !cur.rules.some((x) => x.pattern === r.pattern && x.outside))
      for (const u of commandUses())
        if (u.warning && u.commands.some((c) => fixedPart(r.pattern).startsWith(fixedPart(c)))) notes.push(u.warning);
  }
  if (rules.some((r) => changed(r) && r.outside) && externalMode(db) !== "all")
    notes.push("外部送信の制限（設定 › 権限）があるため、サンドボックスの外で動かす指定は、いまは効きません。");
  if (e && rules.some((r) => changed(r) && r.action === "allow") && !ownCapabilities(db, e.id).includes("command"))
    notes.push(`${e.name}は Bash を持っていないため、Bash も付けないとコマンドを使えません。`);
  if (widens) notes.push(e ? "この社員の、すべてのプロジェクトで効きます。" : "このプロジェクトの社員全員に効きます。");
  return {
    kind: "edit_rules",
    scope: e ? "employee" : "project",
    id: t.id,
    name: e ? `${e.name}（@${e.handle}）` : (p?.title ?? ""),
    version: cur.version,
    changes,
    keeps: [
      ...rules
        .filter((r) => !changed(r) && (r.action === "ask" || r.action === "deny"))
        .map((r) => `${r.pattern}（${PERMISSION_ACTION_LABEL[r.action]}）`),
      ...mcp
        .filter((r) => r.action !== "allow" && cur.mcp.some((x) => JSON.stringify(x) === JSON.stringify(r)))
        .map((r) => `${mcpName(r)}（${PERMISSION_ACTION_LABEL[r.action]}）`),
    ],
    patch: { rules, mcp },
    widens,
    notes: [...new Set(notes)],
  };
}

const MODE: Record<string, string> = { ask: "Manual", auto: "Auto" };
const modeOf = (db: DatabaseSync, v: string): PermissionMode =>
  (v || settingValue(db, "access.permissionMode")) === "ask" ? "ask" : "auto";

/** プロジェクトの、いまの権限モード・サンドボックス・標準で試す */
function projectRights(db: DatabaseSync, id: string) {
  const p = one<{ permission_mode: string; fence: string }>(
    db,
    "SELECT permission_mode, fence FROM projects WHERE id = ? AND deleted_at IS NULL",
    id,
  );
  return (
    p && {
      permissionMode: p.permission_mode as PermissionMode | "",
      fence: p.fence as Fence | "",
      trials: trialsOfProject(db, id),
    }
  );
}
/** 会社全体の既定のサンドボックス */
const companyFence = (db: DatabaseSync) => (settingValue(db, "access.fence") === "standard" ? "standard" : "wide");
const modeText = (db: DatabaseSync, v: string) => (v ? (MODE[v] ?? v) : `会社全体の既定（${MODE[modeOf(db, "")]}）`);
const fenceText = (db: DatabaseSync, v: string) =>
  v ? (FENCE_LABEL[v] ?? v) : `会社全体の既定（${FENCE_LABEL[companyFence(db)]}）`;
const trialText = (l: readonly StandardTrial[]) => l.map((k) => TRIAL_LABEL[k]).join("、") || "すべて AIDC の道具";

function normalizeSettings(db: DatabaseSync, o: Raw, label: string): RightsOp {
  const p = findProject(db, text(o.project));
  const cur = projectRights(db, p.id);
  if (!cur) throw new AdvisorToolError(`プロジェクト「${p.title}」はありません`);
  const op: Extract<RightsOp, { kind: "edit_project_settings" }> = {
    kind: "edit_project_settings",
    id: p.id,
    name: p.title,
    changes: [],
    patch: {},
    base: {},
    notes: [],
  };
  const choose = (k: string, values: readonly string[]) => {
    const v = text(o[k]);
    if (!v) return undefined;
    if (v !== "default" && !values.includes(v))
      throw new AdvisorToolError(`${label}の ${k} は ${["default", ...values].join("・")} から書いてください`);
    return v === "default" ? "" : v;
  };
  const mode = choose("permission_mode", ["ask", "auto"]) as PermissionMode | "" | undefined;
  if (mode !== undefined && mode !== cur.permissionMode) {
    op.patch.permissionMode = mode;
    op.base.permissionMode = cur.permissionMode;
    op.changes.push({ label: "権限モード", before: modeText(db, cur.permissionMode), after: modeText(db, mode) });
    if (modeOf(db, cur.permissionMode) === "ask" && modeOf(db, mode) === "auto") op.widens = true;
    if (mode !== "ask") op.pcOnly = true;
  }
  const fence = choose("sandbox", ["standard", "wide", "none"]) as Fence | "" | undefined;
  if (fence !== undefined && fence !== cur.fence) {
    op.patch.fence = fence;
    op.base.fence = cur.fence;
    op.changes.push({ label: "サンドボックス", before: fenceText(db, cur.fence), after: fenceText(db, fence) });
    if (fenceLevel(fence || companyFence(db)) > fenceLevel(fenceOfProject(db, p.id))) op.widens = true;
    if (fence !== "standard") op.pcOnly = true;
  }
  const trial = (k: string) =>
    list(o[k], `${label}の ${k} `).map((v) => {
      const t = STANDARD_TRIALS.find((x) => x === v);
      if (!t) throw new AdvisorToolError(`${label}の ${k} は ${STANDARD_TRIALS.join("・")} から書いてください`);
      return t;
    });
  const more = trial("trials_add");
  const less = trial("trials_remove");
  const trials = STANDARD_TRIALS.filter((k) => !less.includes(k) && (more.includes(k) || cur.trials.includes(k)));
  if (trials.join() !== cur.trials.join()) {
    op.patch.trials = trials;
    op.base.trials = cur.trials;
    op.changes.push({ label: "標準で試す", before: trialText(cur.trials), after: trialText(trials) });
    op.pcOnly = true;
  }
  if (!op.changes.length)
    throw new AdvisorToolError(`${label}に、いまと違う値がありません。変える項目だけを、変えた後の値で書いてください`);
  return op;
}

/** 相談役が書いた権限の設定の変更を、AIDC の操作の形に直す */
export function normalizeRights(db: DatabaseSync, o: Raw, i: number, allowing: ReadonlySet<string>): RightsOp {
  const label = `${i + 1}番目の操作（${String(o.kind)}）`;
  if (o.kind === "edit_rules") return normalizeRules(db, o, label, allowing);
  if (o.kind === "edit_project_settings") return normalizeSettings(db, o, label);
  const c = findTool(db, `mcp:${text(o.mcp).replace(/^mcp:/, "")}`, `${label}の mcp `);
  if (toolAllowed(db, c))
    throw new AdvisorToolError(`${toolLabel(c)}は、会社全体ですでに許可しています。この操作は要りません`);
  return {
    kind: "allow_mcp",
    name: c.slice(4),
    changes: [{ label: "設定 › ツール", before: "許可しない", after: "許可" }],
    widens: true,
    notes: ["社員は、付けるまで使えません。"],
  };
}

// ── 実行する ─────────────────────────────

const stale = (op: RightsOp) =>
  new OperationError(
    `案を出した後に${rightsTitle(op).replace(/を変更$/, "")}が変更されたため、実行できません。古い内容で上書きしないよう、相談役に案を出し直してもらってください`,
    409,
  );

/** 案を出した後に対象が変わっていないかを確かめる */
export function checkRights(db: DatabaseSync, op: RightsOp) {
  if (op.kind === "edit_rules") {
    if (permissionRules(db, { scope: op.scope, id: op.id }).version !== op.version) throw stale(op);
  } else if (op.kind === "edit_project_settings") {
    const cur = projectRights(db, op.id);
    if (!cur) throw new OperationError(`プロジェクト「${op.name}」が見つかりません`, 404);
    for (const k of Object.keys(op.base) as (keyof typeof cur)[])
      if (JSON.stringify(cur[k]) !== JSON.stringify(op.base[k])) throw stale(op);
  }
}

export function applyRights(ctx: Ctx, op: RightsOp): { label: string; id: string } {
  const label = rightsTitle(op);
  if (op.kind === "allow_mcp") {
    allowCompanyMcp(ctx, op.name);
    return { label, id: op.name };
  }
  if (op.kind === "edit_rules")
    savePermissionRules(
      ctx,
      { scope: op.scope, id: op.id },
      { ...op.patch, version: op.version },
      { desktop: !ctx.device || ctx.device === "PC" },
    );
  else {
    if (op.patch.permissionMode !== undefined) setProjectPermissionMode(ctx, op.id, op.patch.permissionMode);
    if (op.patch.fence !== undefined) setProjectFence(ctx, op.id, op.patch.fence);
    if (op.patch.trials !== undefined) setProjectTrials(ctx, op.id, op.patch.trials);
  }
  return { label, id: op.id };
}

// ── 読む ─────────────────────────────

const ruleLines = (r: { rules: PermissionRule[]; mcp: McpRule[] }) => [
  ...r.rules.map((x) => `- ${x.pattern}：${ruleText(x)}`),
  ...r.mcp.map(
    (x) => `- mcp ${x.server}${x.tool ? ` の ${x.tool}` : "（全体）"}：${PERMISSION_ACTION_LABEL[x.action]}`,
  ),
];
const rulesBlock = (name: string, r: { rules: PermissionRule[]; mcp: McpRule[] }) => {
  const l = ruleLines(r);
  return [`${name}の許可ルール：${l.length ? "" : "なし"}`, ...l];
};

/** いまの権限の設定（get_permissions）。社員・役割・プロジェクトのどれか1つか、何も書かなければ会社全体 */
export function permissionsText(db: DatabaseSync, input: Raw): string {
  const handle = text(input.handle);
  const title = text(input.project);
  const roleName = text(input.role);
  if ([handle, title, roleName].filter(Boolean).length > 1)
    throw new AdvisorToolError("handle・project・role は、どれか1つだけ書いてください（会社全体は、何も書かない）");
  const lines: string[] = [];
  const company = permissionRules(db, { scope: "company", id: "" });
  if (handle) {
    const e = findWorker(db, handle);
    const t = roleTools(db, e.id);
    lines.push(
      `${e.name}（@${e.handle}）の権限`,
      `社員の権限：${
        ownCapabilities(db, e.id)
          .map((c) => `${capabilityLabel(c)}［${c}］`)
          .join("、") || "なし"
      }`,
      `役割「${e.role_name}」から付く MCP：${t.tools.join("、") || "なし"}`,
      `この社員で外しているもの：${t.off.join("、") || "なし"}`,
      `役割で外しているもの：${t.roleOff.join("、") || "なし"}`,
      `いま実際に使える権限：${
        effectiveCapabilities(db, { employeeId: e.id })
          .map((c) => capabilityLabel(c.capability))
          .join("、") || "なし"
      }`,
      ...rulesBlock("この社員", permissionRules(db, { scope: "employee", id: e.id })),
    );
  } else if (roleName) {
    const r = roles(db).find((x) => x.name === roleName);
    if (!r) throw new AdvisorToolError(`役割「${roleName}」はありません。get_organization で確かめてください`);
    lines.push(
      `役割「${r.name}」（この役割の社員 ${r.employeeIds.length}人に効く）`,
      `付けている MCP：${r.tools.join("、") || "なし"}`,
      `外しているスキル・プラグイン：${r.toolsOff.join("、") || "なし"}`,
      "許可ルールは、役割には持たせられません（社員かプロジェクトで決めます）。",
    );
  } else if (title) {
    const p = findProject(db, title);
    const cur = projectRights(db, p.id);
    const r = permissionRules(db, { scope: "project", id: p.id });
    lines.push(
      `プロジェクト「${p.title}」の権限`,
      `権限モード：${modeText(db, cur?.permissionMode ?? "")}`,
      `サンドボックス：${fenceText(db, cur?.fence ?? "")}`,
      `標準で試す：${trialText(cur?.trials ?? [])}`,
      ...rulesBlock("このプロジェクト", r),
      ...r.others.filter((o) => o.scope === "employee").flatMap((o) => rulesBlock(o.name, o)),
    );
  } else {
    const v = claudeToolsView(db);
    const names = (kind: ToolKind) =>
      v.tools
        .filter((t) => t.kind === kind && t.present)
        .map(
          (t) =>
            `${toolCapability(kind, t.name)}（${toolAllowed(db, toolCapability(kind, t.name)) ? "許可" : "許可しない"}）`,
        )
        .join("、") || "なし";
    lines.push(
      "会社全体の権限（案にできるのは MCP の許可だけ。ほかは CEO が変える）",
      `権限モードの既定：${MODE[modeOf(db, "")]}　サンドボックスの既定：${FENCE_LABEL[companyFence(db)]}（設定 › 権限）`,
      `外部送信の制限：${{ all: "なし（権限に従う）", read: "読み取りのみ", none: "すべて禁止" }[externalMode(db)]}（設定 › 権限）`,
      `MCP：${names("mcp")}`,
      `プラグイン：${names("plugin")}`,
      `スキル：${names("skill")}`,
    );
    if (toolList(JSON.stringify(companyTools(db))).includes("mcp:*")) lines.push("MCP は、すべて許可しています。");
    if (companyToolsOff(db).length) lines.push("使わせないスキル・プラグインを戻すのは、設定 › ツールです。");
  }
  lines.push(...rulesBlock("会社全体", company));
  if (handle || title) {
    lines.push(
      "",
      "【コマンドを許すときの決まり】",
      "- 同じコマンドに複数のルールが当たると、強いものが効く（禁止 ＞ 確認 ＞ 許可）。",
      "- サンドボックスの中で動くコマンドは、Bash［command］があれば、ルールがなくても確認なしで動く。",
      "- この Mac のログインや鍵を使うコマンドは、サンドボックスの中では動かない。プロジェクトのルールに outside: true で足す（社員ごとには決められない）。",
      ...commandUses().map((u) => `  - ${u.label}：${u.commands.join("、")}`),
      `- GitHub の接続（設定 › ツール）：${githubConnection(db) && githubEnabled(db) ? "あり。社員は AIDC の道具で送るよう伝えられているため、git push などのコマンドで送らせるときは、プロジェクトの標準で試すに github も足す" : "なし。git と gh のコマンドで送る"}`,
    );
  }
  return lines.join("\n");
}
