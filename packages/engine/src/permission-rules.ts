// 許可ルール（Q135）と、サンドボックスの外で動かすコマンド（Q136）、標準で試す（Q137）。
// 許可ルールは Claude Code の permissions（allow・ask・deny）、外で動かすコマンドは sandbox.excludedCommands をそのまま使う。
// 会社全体・社員・プロジェクトの3つを、社員の起動のたびに合わせて渡す（Claude Code の組織・個人・プロジェクトの設定に当たる）。
// 動きは spikes/m27/t1-rules.mjs で確かめた（Claude Code 2.1.358）。

import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { mcpToolName } from "@aidc/agent";
import {
  type Capability,
  type CommandUse,
  type Fence,
  type McpRule,
  type McpServerView,
  mcpServerLabel,
  PERMISSION_ACTION_LABEL,
  PERMISSION_STRICTNESS,
  type PermissionAction,
  type PermissionRule,
  type PermissionRules,
  type RuleScope,
  STANDARD_TRIALS,
  type StandardTrial,
  toolCapability,
} from "@aidc/shared";
import { toolAllowed } from "./claude-tools.ts";
import { harmless, splitCommand } from "./command-parts.ts";
import { addHistory, type Ctx } from "./ops.ts";
import { all, newId, now, OperationError, one, run, STALE_MESSAGE, tx } from "./util.ts";

export interface RuleTarget {
  scope: RuleScope;
  /** 社員かプロジェクトの識別子（会社全体は空） */
  id: string;
}

const ACTIONS: readonly string[] = ["mode", "allow", "ask", "deny"] satisfies PermissionAction[];
const MAX_RULES = 100;
const MAX_MCP_RULES = 500;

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

/** MCP のルールは「<MCPの名前>/<操作>」で持つ（全体のルールは「<MCPの名前>/」。操作の名前に / は入らない） */
const mcpPattern = (r: Pick<McpRule, "server" | "tool">) => `${r.server}/${r.tool}`;
function mcpRows(db: DatabaseSync, t: RuleTarget): McpRule[] {
  return all<Row>(
    db,
    "SELECT pattern, action, outside FROM permission_rules WHERE kind = 'mcp' AND scope = ? AND target_id = ? ORDER BY pattern",
    t.scope,
    t.id,
  ).flatMap((r): McpRule[] => {
    const i = r.pattern.lastIndexOf("/");
    return r.action === "mode"
      ? []
      : [{ server: r.pattern.slice(0, i), tool: r.pattern.slice(i + 1), action: r.action }];
  });
}
/** Claude Code の書き方（mcp__<MCP>、mcp__<MCP>__<操作>） */
const mcpRuleText = (r: Pick<McpRule, "server" | "tool">) =>
  `mcp__${mcpToolName(r.server)}${r.tool ? `__${r.tool}` : ""}`;

/** 一覧の版。ほかの画面で先に変えられたことを見分ける */
const versionOf = (rules: PermissionRule[], mcp: McpRule[]) =>
  createHash("sha256")
    .update(JSON.stringify([rules, mcp]))
    .digest("hex")
    .slice(0, 16);

/** ルールを決められる MCP：会社全体で使わせているもの、使わせているプラグインの中のもの、ルールが残っているもの */
function mcpServers(db: DatabaseSync, ruled: McpRule[]): McpServerView[] {
  const found = all<{ kind: "mcp" | "plugin"; name: string; source: string; servers: string }>(
    db,
    "SELECT kind, name, source, servers FROM claude_tools WHERE kind IN ('mcp', 'plugin') AND present = 1 ORDER BY kind, name",
  ).filter((r) => toolAllowed(db, toolCapability(r.kind, r.name)));
  const names = new Set<string>();
  for (const r of found) {
    if (r.kind === "mcp") names.add(r.name);
    else for (const s of JSON.parse(r.servers) as string[]) names.add(s);
  }
  for (const r of ruled) names.add(r.server);
  return [...names].map((name) => {
    const plugin = /^plugin:([^:]+):/.exec(name)?.[1];
    const tools = new Set([
      ...all<{ tool: string }>(db, "SELECT tool FROM mcp_tools WHERE server = ?", name).map((r) => r.tool),
      ...ruled.filter((r) => r.server === name && r.tool).map((r) => r.tool),
    ]);
    return {
      name,
      ...(plugin && { plugin }),
      connector: found.some((r) => r.kind === "mcp" && r.name === name && r.source === "connector"),
      tools: [...tools].sort(),
    };
  });
}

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
  const mcp = mcpRows(db, t);
  const others: PermissionRules["others"] = [];
  const both = (o: RuleTarget) => ({ rules: rows(db, o), mcp: mcpRows(db, o) });
  if (t.scope !== "company") others.push({ scope: "company", name: "会社全体", ...both({ scope: "company", id: "" }) });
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
      others.push({ scope: "employee", name: e.name, ...both({ scope: "employee", id: e.id }) });
  }
  return {
    scope: t.scope,
    name,
    rules,
    mcp,
    servers: mcpServers(db, [...mcp, ...others.flatMap((o) => o.mcp)]),
    version: versionOf(rules, mcp),
    others,
  };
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

function cleanMcp(input: unknown): McpRule[] {
  if (!Array.isArray(input)) throw new OperationError("許可ルールの形が正しくありません");
  if (input.length > MAX_MCP_RULES) throw new OperationError(`MCP の許可ルールは${MAX_MCP_RULES}件までです`);
  const seen = new Set<string>();
  return input
    .map((x: Record<string, unknown>): McpRule => {
      const server = typeof x?.server === "string" ? x.server.trim() : "";
      const tool = typeof x?.tool === "string" ? x.tool.trim() : "";
      const action = String(x?.action ?? "");
      if (!server || server.length > 200 || /[\r\n\0]/.test(server)) throw new OperationError("MCP を選んでください");
      if (server === "aidc") throw new OperationError("AIDC の道具には、許可ルールを決められません");
      if (tool && !/^[A-Za-z0-9_.-]{1,128}$/.test(tool)) throw new OperationError("MCP の操作を選んでください");
      if (!["allow", "ask", "deny"].includes(action))
        throw new OperationError("「許可・確認・禁止」から選んでください");
      // 全体の「許可」は、あとから増えた操作まで確認なしで通すため、操作ごとに決める（Q135 (3)）
      if (!tool && action === "allow") throw new OperationError("「許可」は、MCP の操作ごとに選んでください");
      const rule = { server, tool, action: action as McpRule["action"] };
      if (seen.has(mcpPattern(rule))) throw new OperationError("同じ操作のルールが2つあります");
      seen.add(mcpPattern(rule));
      return rule;
    })
    .sort((a, b) => (mcpPattern(a) < mcpPattern(b) ? -1 : 1));
}

/** 制限を緩める変更か（緩める変更はPCでだけ行う。Q135 (6)・Q136 (6)） */
export function loosensMcp(before: McpRule[], after: McpRule[]): boolean {
  const strict = (list: McpRule[], key: string) =>
    PERMISSION_STRICTNESS[list.find((r) => mcpPattern(r) === key)?.action ?? "mode"];
  return [...new Set([...before, ...after].map(mcpPattern))].some((k) => strict(after, k) < strict(before, k));
}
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
  input: { rules: unknown; mcp?: unknown; version: unknown },
  o: { desktop: boolean },
): PermissionRules {
  const name = targetName(ctx.db, t);
  const after = clean(input.rules, t.scope);
  const wanted = input.mcp === undefined ? undefined : cleanMcp(input.mcp);
  tx(ctx.db, () => {
    const before = rows(ctx.db, t);
    const mcpBefore = mcpRows(ctx.db, t);
    const mcpAfter = wanted ?? mcpBefore;
    if (input.version !== versionOf(before, mcpBefore)) throw new OperationError(STALE_MESSAGE, 409, true);
    if (!o.desktop && (loosens(before, after) || loosensMcp(mcpBefore, mcpAfter)))
      throw new OperationError("制限を緩める変更はPCで行います", 403);
    if (versionOf(after, mcpAfter) === versionOf(before, mcpBefore)) return;
    run(ctx.db, "DELETE FROM permission_rules WHERE scope = ? AND target_id = ?", t.scope, t.id);
    const put = (kind: "command" | "mcp", pattern: string, action: PermissionAction, outside: boolean, sort: number) =>
      run(
        ctx.db,
        "INSERT INTO permission_rules (id, scope, target_id, kind, pattern, action, outside, sort, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        newId("rule"),
        t.scope,
        t.id,
        kind,
        pattern,
        action,
        outside ? 1 : 0,
        sort,
        now(),
      );
    after.forEach((r, i) => {
      put("command", r.pattern, r.action, r.outside, i);
    });
    mcpAfter.forEach((r, i) => {
      put("mcp", mcpPattern(r), r.action, false, i);
    });
    const text = (r: PermissionRule) =>
      `${r.pattern}（${PERMISSION_ACTION_LABEL[r.action]}${r.outside ? "・サンドボックスの外" : ""}）`;
    const mcpText = (r: McpRule) =>
      `MCP「${mcpServerLabel(r.server)}」${r.tool ? `の ${r.tool}` : "全体"}（${PERMISSION_ACTION_LABEL[r.action]}）`;
    const had = [...before.map(text), ...mcpBefore.map(mcpText)];
    const has = [...after.map(text), ...mcpAfter.map(mcpText)];
    const added = has.filter((x) => !had.includes(x));
    const removed = had.filter((x) => !has.includes(x));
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
  /** MCP の操作（Claude Code の書き方。mcp__<MCP> か mcp__<MCP>__<操作>） */
  mcp: { allow: string[]; ask: string[]; deny: string[] };
  /** Manual のとき、CEOへの確認に回すために「確認」として渡すコマンド（CEOが「確認」にしたものではない） */
  promptOnly: string[];
  /** サンドボックスなしのプロジェクト（すべてのコマンドが外で動くため、outside を見ない） */
  unfenced: boolean;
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
  const targets: RuleTarget[] = [
    { scope: "company", id: "" },
    { scope: "employee", id: o.employeeId },
    ...(p ? [{ scope: "project" as const, id: p.project_id }] : []),
  ];
  const list = targets.flatMap((t) => rows(db, t));
  const mcpList = targets.flatMap((t) => mcpRows(db, t));
  const mcpOf = (a: McpRule["action"]) => [
    ...new Set(mcpList.filter((r) => r.action === a).map((r) => mcpRuleText(r))),
  ];
  const of = (a: PermissionAction) => [...new Set(list.filter((r) => r.action === a).map((r) => r.pattern))];
  // 外部送信の制限があるときと、サンドボックスなしのときは、外で動かすコマンドの一覧を使わない（Q136 (6)）
  const outside =
    o.external === "all" && o.fence !== "none" ? [...new Set(list.filter((r) => r.outside).map((r) => r.pattern))] : [];
  const allow = of("allow");
  const ask = of("ask");
  const promptOnly = o.manual ? outside.filter((c) => !allow.includes(c) && !ask.includes(c)) : [];
  const mcp = { allow: mcpOf("allow"), ask: mcpOf("ask"), deny: mcpOf("deny") };
  return {
    allow,
    ask,
    deny: of("deny"),
    outside,
    promptOnly,
    mcp,
    unfenced: o.external === "all" && o.fence === "none",
  };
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

/** つないでいない1つのコマンドが、ルールに当たるか */
export const matchesOne = (pattern: string, command: string) => glob(pattern).test(command);

/**
 * CEOが「許可」にしたコマンドか（通す側）。つないだコマンドは、1つずつすべてが当たるときだけ通す。
 * サンドボックスの外で動くもの（outside）は、外で動かすルールにも当たるときだけ（Q135 (7)）
 */
export function allowedByRules(r: RunRules, command: string, o: { outside: boolean; cwd?: string }): boolean {
  if (!r.allow.length || matchesAny([...r.deny, ...r.ask], command)) return false;
  const list = splitCommand(command)?.filter((p) => !harmless(p, o.cwd));
  return (
    !!list?.length &&
    list.every(
      (p) =>
        r.allow.some((x) => matchesOne(x, p)) && (!o.outside || r.unfenced || r.outside.some((x) => matchesOne(x, p))),
    )
  );
}

/** このコマンドに当たる「確認」のルールと、それを決めた所 */
export const askRulesFor = (
  db: DatabaseSync,
  o: { employeeId: string; projectId: string },
  command: string,
): { scope: RuleScope; pattern: string }[] =>
  (
    [
      { scope: "company", id: "" },
      { scope: "employee", id: o.employeeId },
      { scope: "project", id: o.projectId },
    ] satisfies RuleTarget[]
  ).flatMap((t) =>
    rows(db, t)
      .filter((r) => r.action === "ask" && matchesAny([r.pattern], command))
      .map((r) => ({ scope: t.scope, pattern: r.pattern })),
  );

/** MCP の操作が、ルール（その操作か、その MCP 全体）に当たるか */
export const matchesMcp = (patterns: readonly string[], tool: string) =>
  patterns.some((p) => tool === p || tool.startsWith(`${p}__`));

/** つなぎや置き換えのない1つのコマンドが、ルールに当たるか（通す側に使う） */
export const matchesPlain = (patterns: readonly string[], command: string) =>
  !/[;&|`$()<>\n\\]/.test(command) && patterns.some((p) => glob(p).test(command.trim()));

/** 外で動かすコマンドのうち、場所まで書いた本体（「/…/Unity *」なら /…/Unity）の実際の場所 */
export const outsideBins = (patterns: readonly string[]) =>
  patterns.flatMap((p) => {
    const bin = p.replace(/ \*$/, "");
    if (!bin.startsWith("/") || /[\s*]/.test(bin) || !existsSync(bin)) return [];
    return [realpathSync(bin)];
  });

// ── 用途の名前で選ぶコマンド（Q136 (2)） ─────────────────

/** この Mac で使える Unity と Godot の実行ファイル（なければ、その用途は出さない） */
export function commandUses(bins: { unity?: string; godot?: string } = {}): CommandUse[] {
  return [
    {
      key: "github",
      label: "GitHub に送る",
      // 取り込み（fetch・pull）も、GitHub への鍵をサンドボックスの中から読めないため、外で動かす（技術検証 M27 t7）
      commands: ["git push *", "git fetch *", "git pull *", "gh *"],
      // 標準の設定では防げない（t1 husky）
      how: "GitHub の操作：git と gh のコマンドを使います（送る：git push、取り込む：git fetch と git pull、課題・PR・テストの結果・マージ：gh）。GitHub につなぐコマンドは、&& などでほかとつながず、1つだけで実行します。GitHub のログイン情報は CEO の Mac のものを使います。force push と main への直接の push は、依頼に書かれているときだけ行います",
      warning: "husky などでフックを使うリポジトリでは、社員が書いたフックも、サンドボックスの外で動きます。",
    },
    {
      key: "sim",
      label: "iOS シミュレーター",
      commands: ["xcrun simctl *", "axe *"],
      // 端末は CEO のシミュレーターと同じ場所で動くため、自分で作ったものだけを使わせる（Q119）
      how:
        "iOS シミュレーターでの確認：xcrun simctl（端末を作る・起動・インストール・スクリーンショット）と axe（画面の要素・操作）のコマンドを使います。axe の使い方は axe init --print で読めます（要素は --agent --view navigation を付けると短く返ります）。" +
        "端末は simctl create で自分用に新しく作り、確かめ終わったら自分で作ったものだけを shutdown と delete で消します（初めからある端末は CEO のものなので、使わず、消しません）。" +
        "Expo のアプリは、開発用サーバーを CI=1 npx expo start --localhost --port $PORT で裏で立て、Expo Go を端末に入れて、simctl openurl で exp://127.0.0.1:<ポート> を開きます（expo start --ios はサンドボックスの中では動きません）。コードを直したら、Metro を止めて立て直します（ファイルの見張りが動かないため）。" +
        "Expo Go は、作業フォルダになければ、Expo の公式の配布（github.com/expo/expo-go-releases）から、アプリの SDK に合う版を作業フォルダの .aidc-cache に取ります。" +
        "日本語は、端末が日本語のキーボードなら、axe type にローマ字を渡して変換します",
    },
    {
      key: "device",
      label: "iPhone・iPad の実機",
      // サンドボックスの中で組み立てると、Xcode の常駐の道具が制限を引き継いで残る（技術検証 M19 t7）。署名の鍵も読めない
      commands: ["xcrun devicectl *", "xcodebuild *"],
      warning: "組み立てのときに、社員が書いたビルドのスクリプトも、サンドボックスの外で動きます。",
    },
    ...(bins.unity
      ? [
          {
            key: "unity",
            label: "Unity",
            commands: [`${bins.unity} *`],
            // 閉じる設定がないため、見張りでも止めない（Q136 (7)、技術検証 M27 t9）
            warning: "Unity は、動いている間、同じ Wi-Fi の端末などからつながる待ち受けを開きます。",
          },
        ]
      : []),
    // 画面を写すには窓が要り、サンドボックスの中では開けない（技術検証 M27 t9）
    ...(bins.godot ? [{ key: "godot", label: "Godot", commands: [`${bins.godot} *`] }] : []),
    {
      key: "expo",
      label: "Expo に公開",
      commands: ["eas *"],
      how:
        "Expo に公開：依頼に書かれているときだけ、Expo のアプリを CEO の Expo のアカウントに公開します。CEO は iPhone・iPad の Expo Go で開きます（Mac が止まっていても開ける）。ログインは CEO の Mac のものを使い、eas login と logout はしません。" +
        '(1) 準備：npx expo install expo-updates。app.json に "runtimeVersion":{"policy":"sdkVersion"} を書きます（ほかの決め方だと Expo Go で開けない）。(2) Expo の側のプロジェクト：app.json に extra.eas.projectId がなければ、eas init --non-interactive で、依頼に書かれた slug のものを作り、updates.url に https://u.expo.dev/<projectId> を書きます。(3) ビルド：npx expo export --platform ios --output-dir dist をサンドボックスの中で行い、鍵や秘密の値が入っていないかを見ます。(4) 公開：アプリのフォルダで、eas update --skip-bundler --input-dir dist --branch main --platform ios --environment production --message "…" --non-interactive。(5) 報告：返ってきた Update group ID で、開く住所 exp://u.expo.dev/<projectId>/group/<Update group ID> を書き、Expo Go に同じアカウントでログインして開くこと、住所を知っている人はログインなしで中身を取れることを添えます。' +
        "ほかの Expo のプロジェクト、アカウントの設定には触れません。公開したものやプロジェクトの削除は、依頼に書かれているときだけ行います",
      // eas は、アプリの設定のプログラム（app.config.js など）を読んで動かす
      warning:
        "この Mac の Expo のログインで動くため、ほかのプロジェクトの公開や削除もできます。アプリの設定のプログラムも、サンドボックスの外で動きます。",
    },
    {
      key: "cloudflare",
      label: "Cloudflare に公開",
      // --prebuilt を付けないと、社員が書いた設定のプログラムでの組み立ても外で動く（M26、docs/proposals/cloudflare-standard.md）
      // 前の版に戻す専用のコマンドは cf にない。記録を見て、本番で使う版を選び直す。消すコマンドは入れない
      commands: [
        "npx cf deploy --prebuilt *",
        "npx cf previews deploy --prebuilt *",
        "npx cf workers deployments list *",
        "npx cf workers deployments create *",
      ],
      warning:
        "この Mac の Cloudflare のログインで動くため、同じアカウントのほかのアプリも上書きしたり、前の版に戻したりできます。作業フォルダの中の cf（社員が書き換えられるプログラム）が、サンドボックスの外で動きます。",
      how:
        "Cloudflare への公開は、依頼に書かれているときだけ、上の形のコマンドで行います（npm のスクリプトを通すと、サンドボックスの中で動いて失敗します）。" +
        "先に、アプリのフォルダで組み立てをサンドボックスの中で済ませ（本番は npx cf build、試す場所は CLOUDFLARE_PREVIEW_BUILD=true npx cf build）、できたものに鍵や秘密の値が入っていないかを見ます。" +
        "Bash の description に、何を、本番と試す場所のどちらに公開するかを、CEO が分かる日本語で書きます。断られたら、別の方法で公開しません。" +
        "本番への公開には --message で変更の内容を短く付け、あとで版を選べるようにします。" +
        "前の版に戻すのも、依頼に書かれているときだけです。npx cf workers deployments list --worker <アプリ名> で公開の記録を見て戻す版を決め、" +
        `npx cf workers deployments create --worker <アプリ名> --strategy percentage --versions '[{"version_id":"<版の番号>","percentage":100}]' をそのままの形で実行します（版の番号はファイルに分けず、--bypass-deployment-checks は付けません）。` +
        "description には、いつの版からいつの版に戻すかを書きます。戻るのはプログラムだけで、保存したデータは戻りません。記録には CEO のメールアドレスが出るので、報告やファイルに書き写しません。" +
        "ログインは CEO の Mac のものを使い、cf auth の操作、API トークン、--temporary-account（登録なしで一時的に公開する機能）は使いません。依頼にないアプリには触れません",
    },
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
  browser: "ブラウザでの確認",
  unity: "Unity とゲームの画面",
  device: "実機での確認",
  preview: "プレビュー",
};

/** その権限が、標準で試している AIDC の道具のものか */
export const triedCapability = (trials: readonly StandardTrial[], c: Capability): StandardTrial | undefined =>
  trials.find((t) => c === t);

/** 標準で試している AIDC の道具の権限を除く（社員の権限そのものは変えない） */
export const withoutTried = (trials: readonly StandardTrial[], caps: Capability[]) =>
  caps.filter((c) => !triedCapability(trials, c));
