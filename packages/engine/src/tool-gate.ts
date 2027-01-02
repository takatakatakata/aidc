import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { ToolAudience, ToolCapability, ToolInstallStatus } from "@aidc/shared";
import { all, one } from "./util.ts";

// スキル・プラグイン・MCP を、だれが使えるか（要件 Q125・Q139 (6)・(7)）。社員が足したものは、確認が済むまで、確認する社員だけが
// そのプロジェクトの間だけ使える。使う人を決めたあとは、CEO が自分で入れて使う人を決めたものと同じに扱う。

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

/** 社員が足したもの（入っているものだけ） */
export const gatedTools = (db: DatabaseSync) =>
  all<GateRow>(
    db,
    `SELECT id, capability, status, audience, run_id, tester_id, dir, version FROM tool_installs
      WHERE status IN ('checking', 'checked', 'using', 'held') ORDER BY created_at`,
  );

/** 使う人を決めたもの：社員が足したものと、CEO が自分で入れて使う人を決めたもの（id は空） */
export function gatesOf(db: DatabaseSync): GateRow[] {
  const staff = gatedTools(db);
  const own = all<{ capability: ToolCapability; audience: string }>(
    db,
    "SELECT capability, audience FROM tool_audiences ORDER BY capability",
  );
  return [
    ...staff,
    ...own
      .filter((o) => !staff.some((g) => g.capability === o.capability))
      .map((o) => ({ ...o, id: "", status: "using" as const, run_id: null, tester_id: null, dir: "", version: "" })),
  ];
}

export const gateOf = (db: DatabaseSync, c: string) => gatesOf(db).find((g) => g.capability === c);

/** granted は、このプロジェクトの間だけ使えるよう CEO が認めたか、役割か社員に付けた MCP か */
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

/** 社員に渡す場所。社員が足したものは、確かめた版のフォルダを使う（プラグインの id かスキルの名前 → 場所。Q139 (8)） */
export const confirmedDirs = (db: DatabaseSync, kind: "plugin" | "skill"): Map<string, string> =>
  new Map(
    gatedTools(db)
      .filter((g) => g.capability.startsWith(`${kind}:`) && g.dir && existsSync(g.dir))
      .map((g) => [g.capability.slice(kind.length + 1), g.dir]),
  );
