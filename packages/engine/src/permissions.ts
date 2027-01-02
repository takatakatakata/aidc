import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  type Capability,
  DEFAULT_CAPABILITIES,
  type EffectiveCapability,
  GITHUB_LEVEL_LABEL,
  githubCapability,
  isBasicCapability,
  isOffKind,
  isToolCapability,
  splitGithubCapability,
  splitToolCapability,
  stopsWithExternal,
  type ToolCapability,
  toolCapability,
} from "@aidc/shared";
import { defaultTools, toolAllowed, toolLabel, toolList } from "./claude-tools.ts";
import { capGithub, githubEnabled, repoSetting } from "./connections.ts";
import { settingValue } from "./setting-values.ts";
import { gateAllows, gateOf, gatesOf, roleIdOf } from "./tool-gate.ts";
import { all, one } from "./util.ts";

// 権限（要件 Q110「権限の持ち方」・Q111「権限が足りないとき」・Q114「外部への送信」、T2）。
// 権限は部長もメンバーも1人ずつ持ち、部署には持たせない（v0.98）。役職による例外もない。社員が使える権限は、社員の権限と
// プロジェクトの権限（申請で足した、その回の間だけ）を合わせたもので、アプリ全体の上限（設定 › 権限・ツール）と
// 外部への送信のスイッチを越えない。部長は権限を渡さず、足りないときはCEOに依頼する。
// 実行に渡す Claude Code のツールは、ここで決めた権限からだけ組み立てる（渡していない道具は使えない）。

/** 専用フォルダの範囲（設定 › データ）。登録がなければ空 */
export function allowedFolders(db: DatabaseSync): string[] {
  try {
    const v = JSON.parse(settingValue(db, "access.folders")) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** 専用フォルダが、登録した場所の中にあるか（登録がなければ制限しない） */
export function folderAllowed(db: DatabaseSync, folder: string): boolean {
  const list = allowedFolders(db);
  if (list.length === 0) return true;
  const real = existsSync(folder) ? realpathSync(folder) : folder;
  return list.some((f) => {
    const base = existsSync(f) ? realpathSync(f) : f;
    const r = relative(base, real);
    return r === "" || (!r.startsWith("..") && !isAbsolute(r));
  });
}

export function capabilityLabel(c: string) {
  if (c === "web") return "WebSearch・WebFetch";
  if (c === "command") return "Bash";
  if (c === "browser") return "ブラウザでの確認";
  if (c === "ios") return "iOS での確認";
  if (c === "ultracode") return "UltraCode";
  if (c === "install") return "スキル・道具の導入";
  // 前の版の権限（v0.108 で除いた）。記録を示すためだけに名前を残す
  if (c === "packages") return "ライブラリの取得（除いた権限）";
  if (c.startsWith("service:")) return `外部サービス「${c.slice(8)}」の閲覧（除いた権限）`;
  const tool = toolLabel(c);
  if (tool) return tool;
  const g = splitGithubCapability(c);
  if (g) return `GitHub「${g.repo}」：${GITHUB_LEVEL_LABEL[g.level]}`;
  return c;
}

/** 道具の入力の文字列を権限に直す。分からないものは undefined */
export function parseCapability(v: unknown): Capability | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (isBasicCapability(s)) return s;
  if (isToolCapability(s)) return s;
  const g = splitGithubCapability(s);
  if (g) return githubCapability(g.repo, g.level);
  return undefined;
}

export function capabilityList(json: string | null | undefined): Capability[] {
  try {
    const v = JSON.parse(json ?? "[]") as unknown;
    return Array.isArray(v) ? [...new Set(v.flatMap((x) => parseCapability(x) ?? []))] : [];
  } catch {
    return [];
  }
}

/** アプリ全体で実行できる操作（設定 › ツール）。社員・プロジェクトの権限の上限 */
export function appCapabilities(db: DatabaseSync): Capability[] {
  return settingValue(db, "access.capabilities")
    .split(",")
    .flatMap((c) => parseCapability(c) ?? []);
}

/** 外部送信の制限（設定 › 権限）：all 権限に従う／read 読み取りのみ／none すべて禁止 */
export type ExternalMode = "all" | "read" | "none";
export function externalMode(db: DatabaseSync): ExternalMode {
  const v = settingValue(db, "access.external");
  return v === "none" ? "none" : v === "read" ? "read" : "all";
}

/** 外部への送信をすべて止めていないか。止めていれば、WebSearch・WebFetch も使わせない */
export function externalAllowed(db: DatabaseSync): boolean {
  return externalMode(db) !== "none";
}

/** 雇用のときに初めから持たせる権限（アプリ全体で止めているものを除く。Q121） */
export function defaultCapabilities(db: DatabaseSync): Capability[] {
  const app = appCapabilities(db);
  return DEFAULT_CAPABILITIES.filter((c) => app.includes(c));
}

/** 社員の権限（その社員が常に持つ。異動してもついていく） */
export function ownCapabilities(db: DatabaseSync, employeeId: string): Capability[] {
  const e = one<{ capabilities: string }>(db, "SELECT capabilities FROM employees WHERE id = ?", employeeId);
  return capabilityList(e?.capabilities);
}

/** 役割に付く MCP、役割で外したスキルとプラグイン、社員ごとに外した道具（Q125） */
export function roleTools(
  db: DatabaseSync,
  employeeId: string,
): { tools: ToolCapability[]; roleOff: ToolCapability[]; off: ToolCapability[] } {
  const r = one<{ tools: string | null; role_off: string | null; off: string }>(
    db,
    "SELECT r.tools, r.tools_off AS role_off, e.tools_off AS off FROM employees e LEFT JOIN roles r ON r.id = e.role_id AND r.deleted_at IS NULL WHERE e.id = ?",
    employeeId,
  );
  return {
    tools: toolList(r?.tools).filter((c) => !isDefaultTool(c)),
    roleOff: toolList(r?.role_off),
    off: toolList(r?.off),
  };
}

/** 初めから全員が使える種類（スキルとプラグイン）の権限か。役割と社員には持たせず、外したものだけを覚える */
export const isDefaultTool = (c: string) => {
  const t = splitToolCapability(c);
  return t !== undefined && isOffKind(t.kind);
};

/** プロジェクトの権限（申請で足した、その回の間だけその社員が持つ権限） */
export function runGrants(db: DatabaseSync, runId: string, employeeId: string): Capability[] {
  return [
    ...new Set(
      all<{ capability: string }>(
        db,
        "SELECT capability FROM run_grants WHERE run_id = ? AND employee_id = ? ORDER BY created_at",
        runId,
        employeeId,
      ).flatMap((r) => parseCapability(r.capability) ?? []),
    ),
  ];
}

export type CapabilitySource = EffectiveCapability["from"][number];

/**
 * 社員が実際に使える権限と、それぞれの出どころ。
 * アプリ全体の上限と外部への送信のスイッチで止めているものは除く。
 * extra は、いまの仕組みに移る前に部長が作業ごとに渡した権限（その作業が終わるまでプロジェクトの権限として扱う）
 */
export function effectiveCapabilities(
  db: DatabaseSync,
  o: {
    employeeId: string;
    runId?: string | null;
    extra?: Capability[];
  },
): EffectiveCapability[] {
  const found = new Map<Capability, Set<CapabilitySource>>();
  const add = (list: Capability[], from: CapabilitySource) => {
    for (const c of list) found.set(c, (found.get(c) ?? new Set()).add(from));
  };
  const role = roleTools(db, o.employeeId);
  add(role.tools, "role");
  add(
    ownCapabilities(db, o.employeeId).filter((c) => !isDefaultTool(c)),
    "employee",
  );
  // 社員ごとに外した道具は、役割から付いたものと社員に足したものから外す（プロジェクトで足したものは外さない）
  for (const c of role.off) {
    const from = found.get(c);
    from?.delete("role");
    from?.delete("employee");
    if (from?.size === 0) found.delete(c);
  }
  // 使う人を決めたもの（Q125・Q139）は、そこに入っている人だけが使える。CEO がこのプロジェクトで認めたものと、
  // 役割か社員に付けた MCP も使える
  const grants = o.runId ? runGrants(db, o.runId, o.employeeId) : [];
  const who = { employeeId: o.employeeId, roleId: roleIdOf(db, o.employeeId), runId: o.runId };
  const gates = gatesOf(db).map((g) => ({
    c: g.capability,
    ok: gateAllows(
      g,
      who,
      grants.includes(g.capability) || (g.capability.startsWith("mcp:") && found.has(g.capability)),
    ),
    trial: g.status !== "using",
  }));
  const shut = gates.filter((g) => !g.ok).map((g) => g.c);
  add(defaultTools(db, [...role.roleOff, ...role.off, ...shut]), "company");
  add(grants, "project");
  add(o.extra ?? [], "project");
  // MCP は付いた人だけが使えるものなので、使う人に入っていれば付いたものとして扱う
  for (const g of gates)
    if (g.ok && g.c.startsWith("mcp:") && !role.off.includes(g.c) && !found.has(g.c))
      add([g.c], g.trial ? "project" : "company");
  // 「すべて」の MCP を持つ人にも、使う人に入っていないものは渡さない
  const wide = found.get("mcp:*");
  if (wide && shut.some((c) => c.startsWith("mcp:"))) {
    found.delete("mcp:*");
    for (const r of all<{ name: string }>(
      db,
      "SELECT name FROM claude_tools WHERE kind = 'mcp' AND present = 1 ORDER BY name",
    ))
      for (const from of wide) add([toolCapability("mcp", r.name)], from);
  }
  for (const c of shut) found.delete(c);
  const app = appCapabilities(db);
  const mode = externalMode(db);
  const order: CapabilitySource[] = ["company", "role", "employee", "project"];
  // 接続の権限は、設定 › ツールの GitHub の設定と外部への送信のスイッチで抑える（読み取りのみなら「読む」に下げる）
  const capped = new Map<Capability, Set<CapabilitySource>>();
  for (const [c, from] of found) {
    let use: Capability | undefined = c;
    if (splitGithubCapability(c)) use = capGithub(db, c, mode);
    // スキル・プラグイン・MCP は、会社全体で使わせてよいものだけ。MCP とプラグインは外へ送りうるため、外部への送信を
    // 「権限に従う」にしているときだけ使える（Q125）
    else if (isToolCapability(c))
      use = toolAllowed(db, c) && (c.startsWith("skill:") || mode === "all") ? c : undefined;
    else if (!app.includes(c) || (stopsWithExternal(c) && mode === "none")) use = undefined;
    if (!use) continue;
    const set = capped.get(use) ?? new Set();
    for (const f of from) set.add(f);
    capped.set(use, set);
  }
  return [...capped].map(([capability, from]) => ({ capability, from: order.filter((f) => from.has(f)) }));
}

export const capabilitiesOf = (...a: Parameters<typeof effectiveCapabilities>): Capability[] =>
  effectiveCapabilities(...a).map((c) => c.capability);

/**
 * 権限の追加をCEOに依頼できるか。アプリ全体で止めている・外部への送信を止めている・利用申請が承認されていない、
 * のどれかなら依頼を受け付けない（CEOが設定を変えるか、利用申請を承認するまで使えない）
 */
export function judge(
  db: DatabaseSync,
  _runId: string,
  c: Capability,
): { ok: true } | { ok: false; reason: JudgeReason } {
  const g = splitGithubCapability(c);
  if (g) {
    if (!githubEnabled(db)) return { ok: false, reason: "app" };
    const mode = externalMode(db);
    if (mode === "none" || (mode === "read" && g.level !== "read")) return { ok: false, reason: "external" };
    const setting = repoSetting(db, g.repo);
    if (!setting || GITHUB_LEVELS_ORDER.indexOf(g.level) > GITHUB_LEVELS_ORDER.indexOf(setting.max))
      return { ok: false, reason: "connection" };
    return { ok: true };
  }
  // スキル・プラグイン・MCP：会社全体で使わせてよいものだけ。MCP とプラグインは外部送信の制限が「権限に従う」のときだけ（Q125）
  if (isToolCapability(c)) {
    if (!toolAllowed(db, c)) return { ok: false, reason: "tools" };
    if (!c.startsWith("skill:") && externalMode(db) !== "all") return { ok: false, reason: "external" };
    const gate = gateOf(db, c);
    if (gate && gate.status !== "using") return { ok: false, reason: "checking" };
    return { ok: true };
  }
  if (!appCapabilities(db).includes(c)) return { ok: false, reason: "app" };
  if (stopsWithExternal(c) && !externalAllowed(db)) return { ok: false, reason: "external" };
  return { ok: true };
}

export type JudgeReason = "app" | "external" | "connection" | "tools" | "checking";
const GITHUB_LEVELS_ORDER = ["read", "branch", "main", "release"];

export function judgeText(r: JudgeReason) {
  return {
    connection:
      "設定 › ツールの GitHub で、このリポジトリを登録していないか、段階の上限を超えています（CEOが設定を変えない限り使えません）",
    app: "設定 › ツールで、アプリ全体で止めている操作です（CEOが設定を変えない限り使えません）",
    tools: "設定 › ツールの「スキル・プラグイン・MCP」で、社員に使わせていません（CEOが設定を変えない限り使えません）",
    checking: "導入したあとの確認が済んでいないか、止まっています（確認のあとに、CEOが使う人を決めるまで使えません）",
    external: "設定 › 権限で、外部への送信を止めています（CEOが設定を変えない限り使えません）",
  }[r];
}

/**
 * 権限から、Claude Code に渡す道具・許可する道具・sandbox の要否・ブラウザでの確認と iOS での確認の可否を組み立てる。
 * コマンドの通信と待ち受け（ローカルサーバー）は、権限ではなくサンドボックスの選択で決める（Q117・Q124。v0.108）。
 * iOS での確認（Q119）は、その社員のローカルサーバーを開くため、起動のときに待ち受けを許すサンドボックスかどうかで絞る。
 * UltraCode（Q127）は workflow で返し、起動のときに Workflow の道具と --settings の項目を足す（Workflow は確認なしで許す）
 */
export function toolsFor(db: DatabaseSync, caps: Capability[]) {
  const tools = new Set<string>();
  const allowed = new Set<string>();
  let sandbox = false;
  let browser = false;
  let ios = false;
  let workflow = false;
  // どこから持たせた権限でも、アプリ全体で止めているものは渡さない（設定 › 権限・ツール）
  const app = appCapabilities(db);
  const external = externalAllowed(db);
  for (const c of caps) {
    if (!app.includes(c)) continue;
    if (c === "web" && !external) continue;
    if (c === "web") {
      for (const t of ["WebSearch", "WebFetch"]) {
        tools.add(t);
        allowed.add(t);
      }
    } else if (c === "command") {
      // コマンドは サンドボックスの中で動かす（サンドボックスなしを選んだプロジェクトを除く。Q124）
      tools.add("Bash");
      sandbox = true;
    } else if (c === "browser") {
      // Chrome は sandbox の中では起動できないため、AIDC の道具（check_in_browser）が外で起動する
      browser = true;
    } else if (c === "ios") {
      // シミュレーターは sandbox の中では動かせないため、AIDC の道具（check_on_ios）が、別のサンドボックスで閉じ込めて動かす
      ios = true;
    } else if (c === "ultracode") {
      // Workflow の道具は起動のしかたと合わせて渡す（--tools・--allowedTools・--settings。packages/agent の buildArgs）
      workflow = true;
    }
  }
  return { tools: [...tools], allowed: [...allowed], sandbox, browser, ios: ios && sandbox, workflow };
}
