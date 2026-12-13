import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { type ApplicationData, type Capability, isBasicCapability } from "@aidc/shared";
import { settingValue } from "./setting-values.ts";
import { all, one } from "./util.ts";

// 権限（要件「役割・役職ごとの判断と執行権限」「操作の決裁」「外部ツール・サービスの利用申請」、T2）。
// 部署の許可範囲が上限で、部長はその中で自分の決裁範囲のものをメンバーに委任できる。範囲外はCEOの決裁による。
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

/** 部署の許可範囲の既定（部署の管理で変えられるようにするのは M4） */
export const DEFAULT_DEPT_ALLOWED: Capability[] = ["web", "command", "browser"];
/** 部長の決裁範囲の既定 */
export const DEFAULT_MANAGER_RANGE: Capability[] = ["web", "browser"];

export function capabilityLabel(c: string) {
  if (c === "web") return "Web検索・閲覧";
  if (c === "command") return "コマンド実行（sandbox の中）";
  if (c === "browser") return "ブラウザでの確認";
  if (c.startsWith("service:")) return `外部サービス「${c.slice(8)}」`;
  return c;
}

/** 道具の入力の文字列を権限に直す。分からないものは undefined */
export function parseCapability(v: unknown): Capability | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (isBasicCapability(s)) return s;
  if (s.startsWith("service:") && s.length > 8) return `service:${s.slice(8).trim()}`;
  return undefined;
}

function parseList(json: string | null | undefined, fallback: Capability[]): Capability[] {
  if (json == null) return fallback;
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.flatMap((x) => parseCapability(x) ?? []) : fallback;
  } catch {
    return fallback;
  }
}

export const capabilityList = (json: string | null | undefined) => parseList(json, []);

/** アプリ全体で実行できる操作（設定 › アクセス権限）。部署の許可範囲の上限 */
export function appCapabilities(db: DatabaseSync): Capability[] {
  return settingValue(db, "access.capabilities")
    .split(",")
    .flatMap((c) => parseCapability(c) ?? []);
}

/** 外部サービスへの送信を許しているか（設定 › アクセス権限）。止めていれば、承認済みの利用申請も使わせない */
export function externalAllowed(db: DatabaseSync): boolean {
  return settingValue(db, "access.external") !== "none";
}

/** 部署の許可範囲 */
export function deptAllowed(db: DatabaseSync, departmentId: string): Capability[] {
  const d = one<{ allowed: string | null }>(db, "SELECT allowed FROM departments WHERE id = ?", departmentId);
  return parseList(d?.allowed, DEFAULT_DEPT_ALLOWED);
}

/** 部長の決裁範囲 */
export function managerRange(db: DatabaseSync, departmentId: string): Capability[] {
  const m = one<{ decision_range: string | null }>(
    db,
    "SELECT e.decision_range FROM departments d JOIN employees e ON e.id = d.manager_id WHERE d.id = ?",
    departmentId,
  );
  return parseList(m?.decision_range, DEFAULT_MANAGER_RANGE);
}

/** 回で承認された利用申請（承認範囲の中でだけ使える） */
export function approvedServices(db: DatabaseSync, runId: string): ApplicationData[] {
  return all<{ data: string }>(
    db,
    "SELECT data FROM ceo_requests WHERE run_id = ? AND kind = 'application' AND status = 'approved' ORDER BY created_at",
    runId,
  ).map((r) => JSON.parse(r.data) as ApplicationData);
}

const serviceKey = (name: string) => name.trim().toLowerCase();

/**
 * 部長がこの回でメンバーに委任できるか。
 * 承認済みの外部サービスは、部長の名義で承認された申請の範囲として委任できる
 */
export function judge(
  db: DatabaseSync,
  runId: string,
  departmentId: string,
  c: Capability,
): { ok: true } | { ok: false; reason: "app" | "external" | "dept" | "range" | "application" } {
  if (c.startsWith("service:")) {
    if (!externalAllowed(db)) return { ok: false, reason: "external" };
    const name = serviceKey(c.slice(8));
    return approvedServices(db, runId).some((a) => serviceKey(a.service) === name)
      ? { ok: true }
      : { ok: false, reason: "application" };
  }
  if (!appCapabilities(db).includes(c)) return { ok: false, reason: "app" };
  if (!deptAllowed(db, departmentId).includes(c)) return { ok: false, reason: "dept" };
  if (!managerRange(db, departmentId).includes(c)) return { ok: false, reason: "range" };
  return { ok: true };
}

export function judgeText(r: "app" | "external" | "dept" | "range" | "application") {
  return {
    app: "設定 › アクセス権限で、アプリ全体で止めている操作です（CEOが設定を変えない限り使えません）",
    external: "設定 › アクセス権限で、外部サービスへの送信を止めています（CEOが設定を変えない限り使えません）",
    dept: "部署の許可範囲の外です（許可範囲の拡大はCEOの決裁が要ります）",
    range: "部長の決裁範囲の外です（CEOの決裁が要ります）",
    application: "利用申請が承認されていません（submit_application でCEOに申請します）",
  }[r];
}

/** 部長自身が使える権限：部署の許可範囲と決裁範囲の両方にあるもの（コマンド実行は除く）と、承認済みの外部サービス */
export function managerCapabilities(db: DatabaseSync, runId: string, departmentId: string): Capability[] {
  const range = managerRange(db, departmentId);
  const app = appCapabilities(db);
  const base = deptAllowed(db, departmentId).filter((c) => c !== "command" && range.includes(c) && app.includes(c));
  const services = externalAllowed(db) ? approvedServices(db, runId) : [];
  return [...base, ...services.map((a): Capability => `service:${a.service}`)];
}

/** 権限から、Claude Code に渡す道具・許可する道具・sandbox の要否・ブラウザでの確認の可否を組み立てる */
export function toolsFor(db: DatabaseSync, runId: string, caps: Capability[]) {
  const tools = new Set<string>();
  const allowed = new Set<string>();
  let sandbox = false;
  let browser = false;
  // 委任や決裁で渡した権限でも、アプリ全体で止めているものは渡さない（設定 › アクセス権限）
  const app = appCapabilities(db);
  const external = externalAllowed(db);
  for (const c of caps) {
    if (c.startsWith("service:") ? !external : !app.includes(c)) continue;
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
    } else {
      const app = approvedServices(db, runId).find((a) => serviceKey(a.service) === serviceKey(c.slice(8)));
      for (const d of app?.domains ?? []) {
        tools.add("WebFetch");
        allowed.add(`WebFetch(domain:${d})`);
      }
    }
  }
  return { tools: [...tools], allowed: [...allowed], sandbox, browser };
}
