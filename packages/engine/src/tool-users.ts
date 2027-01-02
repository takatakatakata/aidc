import type { DatabaseSync } from "node:sqlite";
import { isOffKind, splitToolCapability, type ToolAudience, type ToolCapability } from "@aidc/shared";
import { toolList } from "./claude-tools.ts";
import type { Ctx } from "./ops.ts";
import { audienceOf, gatesOf, NOBODY } from "./tool-gate.ts";
import { all, run } from "./util.ts";

// スキル・プラグイン・MCP の使う人（要件 Q125・Q139 (7)）。入れた人にかかわらず同じ形で決めて、同じ形で示す。
// MCP の社員と役割は、人事の「役割と社員に付けた MCP」と同じ1つの設定にする（どちらから変えても両方に出る）。

const isMcp = (c: string) => c.startsWith("mcp:");

const roleRows = (db: DatabaseSync) =>
  all<{ id: string; tools: string; tools_off: string }>(
    db,
    "SELECT id, tools, tools_off FROM roles WHERE deleted_at IS NULL AND position IN ('manager', 'member')",
  ).map((r) => ({ id: r.id, tools: toolList(r.tools), off: toolList(r.tools_off) }));
const staffRows = (db: DatabaseSync) =>
  all<{ id: string; role_id: string | null; capabilities: string; tools_off: string }>(
    db,
    "SELECT id, role_id, capabilities, tools_off FROM employees WHERE status = 'active' AND position IN ('manager', 'member') ORDER BY created_at",
  ).map((e) => ({
    id: e.id,
    roleId: e.role_id,
    // 道具のほかの権限も混ざっているので、そのまま残して入れ替える
    caps: JSON.parse(e.capabilities || "[]") as string[],
    off: toolList(e.tools_off),
  }));

/**
 * 使う人を、社員と役割の設定に書き、tool_installs か tool_audiences に残す分を返す。
 * 1人ずつ選んだ社員は、その社員だけ外していた印も消す（残すと、選んでも使えない）
 */
export function applyAudience(ctx: Ctx, c: ToolCapability, a: ToolAudience): ToolAudience {
  const { db } = ctx;
  for (const e of staffRows(db))
    if (a.employees.includes(e.id) && e.off.includes(c))
      run(
        db,
        "UPDATE employees SET tools_off = ?, version = version + 1 WHERE id = ?",
        JSON.stringify(e.off.filter((x) => x !== c)),
        e.id,
      );
  // 全員にしたときは、付けてあったものを残す（選び直したときに元に戻せる）
  if (!isMcp(c) || a.all) return a;
  const next = (list: readonly string[], on: boolean) =>
    list.includes(c) === on ? undefined : JSON.stringify(on ? [...list, c] : list.filter((x) => x !== c));
  for (const r of roleRows(db)) {
    const v = next(r.tools, a.roles.includes(r.id));
    if (v) run(db, "UPDATE roles SET tools = ?, version = version + 1 WHERE id = ?", v, r.id);
  }
  for (const e of staffRows(db)) {
    const v = next(e.caps, a.employees.includes(e.id));
    if (v) run(db, "UPDATE employees SET capabilities = ?, version = version + 1 WHERE id = ?", v, e.id);
  }
  return { ...NOBODY, runs: a.runs };
}

/** いまの使う人。except は、選んだ中に入るが、役割か社員で外している人 */
export interface ToolUsers {
  audience: ToolAudience;
  except: string[];
}

/** 使う人を道具ごとに求める（一覧を出すときに、社員と役割を1回だけ読む） */
export function toolUsers(db: DatabaseSync): (c: ToolCapability) => ToolUsers {
  const roles = roleRows(db);
  const staff = staffRows(db);
  const gates = new Map(gatesOf(db).map((g) => [g.capability, g]));
  return (c) => {
    const gate = gates.get(c);
    const kind = splitToolCapability(c)?.kind ?? "mcp";
    const base = gate ? audienceOf(gate.audience) : { ...NOBODY, all: isOffKind(kind) };
    // 使う人を決めていない MCP は、「MCP（すべて）」を付けた人も使える
    const holds = (list: readonly string[]) => list.includes(c) || (!gate && list.includes("mcp:*"));
    const a: ToolAudience = isMcp(c)
      ? {
          ...base,
          roles: [...new Set([...base.roles, ...roles.filter((r) => holds(r.tools)).map((r) => r.id)])],
          employees: [...new Set([...base.employees, ...staff.filter((e) => holds(e.caps)).map((e) => e.id)])],
        }
      : base;
    const offOf = (e: (typeof staff)[number]) =>
      e.off.includes(c) || (isOffKind(kind) && !!roles.find((r) => r.id === e.roleId)?.off.includes(c));
    const out = staff.filter((e) => offOf(e)).map((e) => e.id);
    return {
      audience: { ...a, employees: a.employees.filter((id) => !out.includes(id)) },
      except: staff
        .filter((e) => out.includes(e.id) && (a.all || (e.roleId !== null && a.roles.includes(e.roleId))))
        .map((e) => e.id),
    };
  };
}
