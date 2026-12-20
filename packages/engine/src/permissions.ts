import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  type ApplicationData,
  applicationType,
  type Capability,
  DEFAULT_CAPABILITIES,
  type EffectiveCapability,
  GITHUB_LEVEL_LABEL,
  githubCapability,
  isBasicCapability,
  isToolCapability,
  packageDomains,
  splitGithubCapability,
  stopsWithExternal,
  type ToolCapability,
} from "@aidc/shared";
import { companyTools, toolAllowed, toolLabel, toolList } from "./claude-tools.ts";
import { capGithub, githubEnabled, repoSetting } from "./connections.ts";
import { settingValue } from "./setting-values.ts";
import { all, one } from "./util.ts";

// 権限（要件 Q110「権限の持ち方」・Q111「権限が足りないとき」・Q114「外部への送信」、T2）。
// 権限は部長もメンバーも1人ずつ持ち、部署には持たせない（v0.98）。役職による例外もない。社員が使える権限は、社員の権限と
// プロジェクトの権限（申請で足した、その回の間だけ）を合わせたもので、アプリ全体の上限（設定 › アクセス権限）と
// 外部への送信のスイッチを越えない。部長は権限を渡さず、足りないときはCEOに依頼する。
// 実行に渡す Claude Code の道具は、ここで決めた権限からだけ組み立てる（渡していない道具は使えない）。

/** 専用フォルダに選べる場所（設定 › アクセス権限）。登録がなければ空 */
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
  if (c === "web") return "Web検索・閲覧";
  if (c === "command") return "コマンド実行（sandbox の中）";
  if (c === "browser") return "ブラウザでの確認";
  if (c === "packages") return "ライブラリの取得";
  if (c === "ios") return "iOS での確認";
  if (c.startsWith("service:")) return `外部サービス「${c.slice(8)}」の閲覧`;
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
  if (s.startsWith("service:") && s.length > 8) return `service:${s.slice(8).trim()}`;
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

/** アプリ全体で実行できる操作（設定 › アクセス権限）。社員・プロジェクトの権限の上限 */
export function appCapabilities(db: DatabaseSync): Capability[] {
  return settingValue(db, "access.capabilities")
    .split(",")
    .flatMap((c) => parseCapability(c) ?? []);
}

/** 外部への送信（設定 › アクセス権限）：all 権限のとおり／read 読むだけにする／none すべて止める */
export type ExternalMode = "all" | "read" | "none";
export function externalMode(db: DatabaseSync): ExternalMode {
  const v = settingValue(db, "access.external");
  return v === "none" ? "none" : v === "read" ? "read" : "all";
}

/** 外部への送信をすべて止めていないか。止めていれば、Web検索・閲覧と外部サービスの閲覧も使わせない */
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

/** 役割に付く Claude Code の道具と、社員ごとに外した道具（Q125） */
export function roleTools(db: DatabaseSync, employeeId: string): { tools: ToolCapability[]; off: ToolCapability[] } {
  const r = one<{ tools: string | null; off: string }>(
    db,
    "SELECT r.tools, e.tools_off AS off FROM employees e LEFT JOIN roles r ON r.id = e.role_id AND r.deleted_at IS NULL WHERE e.id = ?",
    employeeId,
  );
  return { tools: toolList(r?.tools), off: toolList(r?.off) };
}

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

/** 回で承認された利用申請（外部サービスの閲覧。承認範囲の中でだけ使える） */
export function approvedServices(db: DatabaseSync, runId: string): ApplicationData[] {
  return all<{ data: string }>(
    db,
    "SELECT data FROM ceo_requests WHERE run_id = ? AND kind = 'application' AND status = 'approved' ORDER BY created_at",
    runId,
  )
    .map((r) => JSON.parse(r.data) as ApplicationData)
    .filter((a) => applicationType(a) === "service");
}

/** ライブラリの取得で通す場所：選んだ言語の置き場と、足した置き場（Q117・Q118） */
export function packageHosts(db: DatabaseSync): string[] {
  const added = settingValue(db, "access.packageHosts").split(",").filter(Boolean);
  return [...new Set([...packageDomains(settingValue(db, "access.packages")), ...added])];
}

const serviceKey = (name: string) => name.trim().toLowerCase();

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
  add(ownCapabilities(db, o.employeeId), "employee");
  // 社員ごとに外した道具は、役割から付いたものと社員に足したものから外す（プロジェクトで足したものは外さない）
  for (const c of role.off) {
    const from = found.get(c);
    from?.delete("role");
    from?.delete("employee");
    if (from?.size === 0) found.delete(c);
  }
  if (o.runId) {
    add(runGrants(db, o.runId, o.employeeId), "project");
    add(
      approvedServices(db, o.runId).map((a): Capability => `service:${a.service}`),
      "project",
    );
  }
  add(o.extra ?? [], "project");
  const app = appCapabilities(db);
  const mode = externalMode(db);
  const company = companyTools(db);
  const order: CapabilitySource[] = ["role", "employee", "project"];
  // 接続の権限は、設定 › アクセス権限の GitHub の設定と外部への送信のスイッチで抑える（読むだけにするなら「読む」に下げる）
  const capped = new Map<Capability, Set<CapabilitySource>>();
  for (const [c, from] of found) {
    let use: Capability | undefined = c;
    if (splitGithubCapability(c)) use = capGithub(db, c, mode);
    else if (c.startsWith("service:")) use = mode !== "none" ? c : undefined;
    // Claude Code の道具は、会社全体で使わせてよいものだけ。MCP とプラグインは外へ送りうるため、外部への送信を
    // 「権限のとおり」にしているときだけ使える（Q125）
    else if (isToolCapability(c))
      use = toolAllowed(company, c) && (c.startsWith("skill:") || mode === "all") ? c : undefined;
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
  runId: string,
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
  if (c.startsWith("service:")) {
    if (!externalAllowed(db)) return { ok: false, reason: "external" };
    const name = serviceKey(c.slice(8));
    return approvedServices(db, runId).some((a) => serviceKey(a.service) === name)
      ? { ok: true }
      : { ok: false, reason: "application" };
  }
  // Claude Code の道具：会社全体で使わせてよいものだけ。MCP とプラグインは外部への送信が「権限のとおり」のときだけ（Q125）
  if (isToolCapability(c)) {
    if (!toolAllowed(companyTools(db), c)) return { ok: false, reason: "tools" };
    if (!c.startsWith("skill:") && externalMode(db) !== "all") return { ok: false, reason: "external" };
    return { ok: true };
  }
  if (!appCapabilities(db).includes(c)) return { ok: false, reason: "app" };
  if (stopsWithExternal(c) && !externalAllowed(db)) return { ok: false, reason: "external" };
  return { ok: true };
}

export type JudgeReason = "app" | "external" | "application" | "connection" | "tools";
const GITHUB_LEVELS_ORDER = ["read", "branch", "main", "release"];

export function judgeText(r: JudgeReason) {
  return {
    connection:
      "設定 › アクセス権限の GitHub で、このリポジトリを登録していないか、段階の上限を超えています（CEOが設定を変えない限り使えません）",
    app: "設定 › アクセス権限で、アプリ全体で止めている操作です（CEOが設定を変えない限り使えません）",
    tools:
      "設定 › アクセス権限の Claude Code の道具で、社員に使わせてよいものに入っていません（CEOが設定を変えない限り使えません）",
    external: "設定 › アクセス権限で、外部への送信を止めています（CEOが設定を変えない限り使えません）",
    application: "利用申請が承認されていません（submit_application でCEOに申請します）",
  }[r];
}

/**
 * 権限から、Claude Code に渡す道具・許可する道具・sandbox の要否・ブラウザでの確認の可否・コマンドの通信先を組み立てる。
 * ライブラリの取得（Q117）は、コマンド実行と合わせて持つときだけ、sandbox の通信先に選んだ言語のライブラリの置き場を渡し、
 * この Mac の中だけの待ち受け（手元のサーバー）を許す。待ち受けを許すと sandbox の中から 127.0.0.1 の他のサーバーにも
 * つながるため、手元のサーバーはライブラリの取得を持つ社員に限る（仮置き。開発計画の判断記録）。
 * iOS での確認（Q119）は、その社員の手元のサーバーを開くため、手元のサーバーを許すときだけ渡す
 */
export function toolsFor(db: DatabaseSync, runId: string, caps: Capability[]) {
  const tools = new Set<string>();
  const allowed = new Set<string>();
  let sandbox = false;
  let browser = false;
  let packages = false;
  let ios = false;
  // どこから持たせた権限でも、アプリ全体で止めているものは渡さない（設定 › アクセス権限）
  const app = appCapabilities(db);
  const external = externalAllowed(db);
  for (const c of caps) {
    if (c.startsWith("service:") ? !external : !app.includes(c)) continue;
    if (c === "web" && !external) continue;
    if (c === "web") {
      for (const t of ["WebSearch", "WebFetch"]) {
        tools.add(t);
        allowed.add(t);
      }
    } else if (c === "command") {
      // コマンドは sandbox の中でだけ動かす（作業フォルダの外への書き込みと外部への通信を止める。T2）
      tools.add("Bash");
      sandbox = true;
    } else if (c === "browser") {
      // Chrome は sandbox の中では起動できないため、AIDC の道具（check_in_browser）が外で起動する
      browser = true;
    } else if (c === "packages") {
      if (external) packages = true;
    } else if (c === "ios") {
      // シミュレーターは sandbox の中では動かせないため、AIDC の道具（check_on_ios）が、別の柵で閉じ込めて動かす
      ios = true;
    } else {
      const app = approvedServices(db, runId).find((a) => serviceKey(a.service) === serviceKey(c.slice(8)));
      for (const d of app?.domains ?? []) {
        tools.add("WebFetch");
        allowed.add(`WebFetch(domain:${d})`);
      }
    }
  }
  const network = sandbox && packages ? { allowedDomains: packageHosts(db), allowLocalBinding: true } : undefined;
  return { tools: [...tools], allowed: [...allowed], sandbox, browser, ios: ios && !!network, network };
}
