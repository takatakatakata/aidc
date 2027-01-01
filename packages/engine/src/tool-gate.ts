import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { ToolAudience, ToolCapability, ToolInstallStatus } from "@aidc/shared";
import { all, one } from "./util.ts";

// 社員が足したスキル・プラグイン・MCP を、だれが使えるか（要件 Q139 (6)・(7)）。CEO が自分で入れたものは対象にしない。
// 確認が済むまでは、確認する社員だけが、そのプロジェクトの間だけ使える。

export const NOBODY: ToolAudience = { all: false, runs: [], employees: [], roles: [] };

export function audienceOf(json: string): ToolAudience {
  const v = JSON.parse(json || "{}") as Partial<ToolAudience>;
  return { all: v.all === true, runs: v.runs ?? [], employees: v.employees ?? [], roles: v.roles ?? [] };
}

export interface GateRow {
  id: string;
  capability: ToolCapability;
  status: ToolInstallStatus;
  audience: string;
  run_id: string | null;
  tester_id: string | null;
  dir: string;
  version: string;
}

/** 使う人を絞っているもの（入っているものだけ） */
export const gatedTools = (db: DatabaseSync) =>
  all<GateRow>(
    db,
    `SELECT id, capability, status, audience, run_id, tester_id, dir, version FROM tool_installs
      WHERE status IN ('checking', 'checked', 'using', 'held') ORDER BY created_at`,
  );

export const gateOf = (db: DatabaseSync, c: string) => gatedTools(db).find((g) => g.capability === c);

/** granted は、このプロジェクトの間だけ使えるよう CEO が認めたか */
export function gateAllows(
  g: GateRow,
  who: { employeeId: string; roleId: string | null; runId?: string | null },
  granted = false,
): boolean {
  if (g.status === "held") return false;
  if (g.status !== "using") return g.tester_id === who.employeeId && !!who.runId && g.run_id === who.runId;
  const a = audienceOf(g.audience);
  return (
    a.all ||
    granted ||
    a.employees.includes(who.employeeId) ||
    (who.roleId !== null && a.roles.includes(who.roleId)) ||
    (!!who.runId && a.runs.includes(who.runId))
  );
}

export const roleIdOf = (db: DatabaseSync, employeeId: string) =>
  one<{ role_id: string | null }>(db, "SELECT role_id FROM employees WHERE id = ?", employeeId)?.role_id ?? null;

/** 社員に渡すプラグインの場所。社員が足したものは、確かめた版のフォルダを使う（プラグインの id → 場所。Q139 (8)） */
export const confirmedDirs = (db: DatabaseSync): Map<string, string> =>
  new Map(
    gatedTools(db)
      .filter((g) => g.capability.startsWith("plugin:") && g.dir && existsSync(g.dir))
      .map((g) => [g.capability.slice("plugin:".length), g.dir]),
  );
