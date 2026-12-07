import type { DatabaseSync } from "node:sqlite";
import type { ApplicationData, Capability } from "@aidc/shared";
import { all, one } from "./util.ts";

// 権限（要件「役割・役職ごとの判断と執行権限」「操作の決裁」「外部ツール・サービスの利用申請」、T2）。
// 部署の許可範囲が上限で、部長はその中で自分の決裁範囲のものをメンバーに委任できる。範囲外はCEOの決裁による。
// 実行に渡す Claude Code の道具は、ここで決めた権限からだけ組み立てる（渡していない道具は使えない）。

/** 部署の許可範囲の既定（部署の管理で変えられるようにするのは M4） */
export const DEFAULT_DEPT_ALLOWED: Capability[] = ["web", "command"];
/** 部長の決裁範囲の既定 */
export const DEFAULT_MANAGER_RANGE: Capability[] = ["web"];

export function capabilityLabel(c: string) {
  if (c === "web") return "Web検索・閲覧";
  if (c === "command") return "コマンド実行（砂場の中）";
  if (c.startsWith("service:")) return `外部サービス「${c.slice(8)}」`;
  return c;
}

/** 道具の入力の文字列を権限に直す。分からないものは undefined */
export function parseCapability(v: unknown): Capability | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  if (s === "web" || s === "command") return s;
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
): { ok: true } | { ok: false; reason: "dept" | "range" | "application" } {
  if (c.startsWith("service:")) {
    const name = serviceKey(c.slice(8));
    return approvedServices(db, runId).some((a) => serviceKey(a.service) === name)
      ? { ok: true }
      : { ok: false, reason: "application" };
  }
  if (!deptAllowed(db, departmentId).includes(c)) return { ok: false, reason: "dept" };
  if (!managerRange(db, departmentId).includes(c)) return { ok: false, reason: "range" };
  return { ok: true };
}

export function judgeText(r: "dept" | "range" | "application") {
  return {
    dept: "部署の許可範囲の外です（許可範囲の拡大はCEOの決裁が要ります）",
    range: "部長の決裁範囲の外です（CEOの決裁が要ります）",
    application: "利用申請が承認されていません（submit_application でCEOに申請します）",
  }[r];
}

/** 部長自身が使える権限：部署の許可範囲と決裁範囲の両方にあるもの（コマンド実行は除く）と、承認済みの外部サービス */
export function managerCapabilities(db: DatabaseSync, runId: string, departmentId: string): Capability[] {
  const range = managerRange(db, departmentId);
  const base = deptAllowed(db, departmentId).filter((c) => c !== "command" && range.includes(c));
  return [...base, ...approvedServices(db, runId).map((a): Capability => `service:${a.service}`)];
}

/** 権限から、Claude Code に渡す道具・許可する道具・砂場の要否を組み立てる */
export function toolsFor(db: DatabaseSync, runId: string, caps: Capability[]) {
  const tools = new Set<string>();
  const allowed = new Set<string>();
  let sandbox = false;
  for (const c of caps) {
    if (c === "web") {
      for (const t of ["WebSearch", "WebFetch"]) {
        tools.add(t);
        allowed.add(t);
      }
    } else if (c === "command") {
      // コマンドは砂場の中でだけ動かす（作業フォルダの外への書き込みと外部への通信を止める。T2）
      tools.add("Bash");
      sandbox = true;
    } else {
      const app = approvedServices(db, runId).find((a) => serviceKey(a.service) === serviceKey(c.slice(8)));
      for (const d of app?.domains ?? []) {
        tools.add("WebFetch");
        allowed.add(`WebFetch(domain:${d})`);
      }
    }
  }
  return { tools: [...tools], allowed: [...allowed], sandbox };
}
