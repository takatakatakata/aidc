import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  type ClaudeToolsRequest,
  type FoundMcp,
  findPlugins,
  findSkills,
  mcpToolName,
  writeSkillPlugin,
} from "@aidc/agent";
import {
  type Capability,
  type ClaudeTool,
  type ClaudeToolsView,
  isToolCapability,
  splitToolCapability,
  TOOL_KIND_LABEL,
  type ToolCapability,
  type ToolKind,
  toolCapability,
} from "@aidc/shared";
import type { Ctx } from "./ops.ts";
import type { ExternalMode } from "./permissions.ts";
import { settingValue } from "./setting-values.ts";
import { settingsOf, updateSettings } from "./settings.ts";
import { all, now, OperationError, one, run, tx } from "./util.ts";

// スキル・プラグイン・MCP（要件 Q125、技術検証 M18 t4）：CEOが Claude Code に入れたスキル・プラグイン・MCP を、会社全体・役割・
// 社員・プロジェクトで社員に使わせる。AIDC は名前だけを扱い、MCP の設定や合言葉は読まない。
// <種類>:* は、会社全体ではCEOが入れたものすべて（後から入れたものも）、役割と社員では会社全体で使わせてよいものすべて

/** 道具の一覧を読み直す（JSON の配列。道具の形でないものは除く） */
export function toolList(json: string | null | undefined): ToolCapability[] {
  try {
    const v = JSON.parse(json ?? "[]") as unknown;
    return Array.isArray(v)
      ? [...new Set(v.filter((x): x is ToolCapability => typeof x === "string" && isToolCapability(x)))]
      : [];
  } catch {
    return [];
  }
}

/** 会社全体で社員に使わせてよい道具（設定 › アクセス権限） */
export const companyTools = (db: DatabaseSync) => toolList(settingValue(db, "access.claudeTools"));

/** 道具を会社全体で使わせてよいか。<種類>:* は、その種類で1つでも使わせてよいものがあれば使える */
export function toolAllowed(company: readonly ToolCapability[], c: ToolCapability): boolean {
  const t = splitToolCapability(c);
  if (!t) return false;
  if (t.name === "*") return company.some((x) => splitToolCapability(x)?.kind === t.kind);
  return company.includes(c) || company.includes(toolCapability(t.kind, "*"));
}

export function toolLabel(c: string): string | undefined {
  const t = splitToolCapability(c);
  if (!t) return undefined;
  const kind = TOOL_KIND_LABEL[t.kind];
  return t.name === "*" ? `${kind}（使わせてよいものすべて）` : `${kind}「${t.name}」`;
}

interface Row {
  kind: ToolKind;
  name: string;
  source: string;
  description: string;
  url: string;
  present: number;
  reviewed: number;
}

const rowsOf = (db: DatabaseSync) =>
  all<Row>(db, "SELECT kind, name, source, description, url, present, reviewed FROM claude_tools ORDER BY kind, name");

/**
 * 見つけた道具を記録する。kinds に挙げた種類だけを、いまの結果に合わせる（見つからなくなったものは present = 0）。
 * MCP は `claude mcp list` が要るため、スキルとプラグインとは別に探す
 */
function record(
  ctx: Ctx,
  kinds: ToolKind[],
  found: { kind: ToolKind; name: string; source: string; description: string; url: string }[],
) {
  const at = now();
  tx(ctx.db, () => {
    for (const kind of kinds) {
      const names = found.filter((f) => f.kind === kind).map((f) => f.name);
      for (const r of all<{ name: string }>(
        ctx.db,
        "SELECT name FROM claude_tools WHERE kind = ? AND present = 1",
        kind,
      ))
        if (!names.includes(r.name))
          run(ctx.db, "UPDATE claude_tools SET present = 0 WHERE kind = ? AND name = ?", kind, r.name);
    }
    for (const f of found)
      run(
        ctx.db,
        `INSERT INTO claude_tools (kind, name, source, description, url, present, last_seen) VALUES (?, ?, ?, ?, ?, 1, ?)
           ON CONFLICT (kind, name) DO UPDATE SET source = excluded.source, description = excluded.description,
             url = excluded.url, present = 1, last_seen = excluded.last_seen`,
        f.kind,
        f.name,
        f.source,
        f.description,
        f.url,
        at,
      );
  });
}

/** スキルとプラグインを探し直す（ファイルを見るだけで速いので、一覧を開くたびに行う） */
export function scanLocalTools(ctx: Ctx, home?: string) {
  record(
    ctx,
    ["skill", "plugin"],
    [
      ...findSkills(home).map((s) => ({
        kind: "skill" as const,
        name: s.name,
        source: s.source,
        description: s.description,
        url: "",
      })),
      ...findPlugins(home).map((p) => ({ kind: "plugin" as const, name: p.id, source: "", description: "", url: "" })),
    ],
  );
}

/** MCP とコネクタを記録する（`claude mcp list` の結果。分からなければ前の記録のまま） */
export function recordMcp(ctx: Ctx, found: FoundMcp[] | undefined) {
  if (!found)
    throw new OperationError(
      "Claude Code の MCP の一覧を読めませんでした。Claude Code が入っているか確かめてください",
      502,
    );
  record(
    ctx,
    ["mcp"],
    found.map((m) => ({
      kind: "mcp",
      name: m.name,
      source: m.url ? "connector" : "",
      description: "",
      url: m.url ?? "",
    })),
  );
  run(
    ctx.db,
    "INSERT INTO claude_tools_scans (kind, scanned_at) VALUES ('mcp', ?) ON CONFLICT (kind) DO UPDATE SET scanned_at = excluded.scanned_at",
    now(),
  );
  ctx.bus.emit({ topic: "settings" });
}

export function claudeToolsView(db: DatabaseSync): ClaudeToolsView {
  const tools: ClaudeTool[] = rowsOf(db).map((r) => ({
    kind: r.kind,
    name: r.name,
    source: r.source,
    description: r.description,
    present: r.present === 1,
    isNew: r.reviewed === 0 && r.present === 1,
  }));
  return {
    tools,
    allowed: companyTools(db),
    mcpScannedAt:
      one<{ at: string }>(db, "SELECT scanned_at AS at FROM claude_tools_scans WHERE kind = 'mcp'")?.at ?? null,
    version: settingsOf(db).version,
  };
}

/** 会社全体で使わせてよい道具を保存する。いまある道具は、CEOが見たものとして「新しく見つかったもの」から外す */
export function setCompanyTools(ctx: Ctx, input: { allowed: unknown; version: number }) {
  const list = Array.isArray(input.allowed) ? input.allowed : [];
  const allowed = toolList(JSON.stringify(list));
  if (allowed.length !== list.length) throw new OperationError("道具を一覧から選んでください");
  updateSettings(ctx, { values: { "access.claudeTools": JSON.stringify(allowed.sort()) }, version: input.version });
  run(ctx.db, "UPDATE claude_tools SET reviewed = 1 WHERE present = 1");
  ctx.bus.emit({ topic: "settings" });
}

/** 社員が使える道具（権限から取り出したもの）を、起動の時点でいまある道具の名前に直す */
export function pickTools(
  db: DatabaseSync,
  caps: readonly Capability[],
  found: { skill: string[]; plugin: string[]; mcp: string[] },
): Record<ToolKind, string[] | "all"> {
  const company = companyTools(db);
  const pick = (kind: ToolKind): string[] | "all" => {
    const all = company.includes(toolCapability(kind, "*"));
    const allowed = all ? found[kind] : found[kind].filter((n) => company.includes(toolCapability(kind, n)));
    if (caps.includes(toolCapability(kind, "*"))) return all ? "all" : allowed;
    return allowed.filter((n) => caps.includes(toolCapability(kind, n)));
  };
  return { skill: pick("skill"), plugin: pick("plugin"), mcp: pick("mcp") };
}

/**
 * 起動のたびに、社員に渡す道具を決める（Q125）。スキルは選んだものへのリンクを入れたプラグインのフォルダを dir に作って
 * 渡し、MCP とコネクタは許すものの一覧で絞る（t4）。外部への送信を「権限のとおり」以外にしているときは、
 * 外へ送りうる MCP とプラグインを渡さない。渡すものがなければ undefined
 */
export function claudeToolsFor(
  db: DatabaseSync,
  caps: readonly Capability[],
  o: { dir: string; external: ExternalMode; home?: string; own?: { name: string; content: string }[] },
): ClaudeToolsRequest | undefined {
  // AIDC が持つスキル（Godot など。Q122 (10)）は、CEOの道具の選び方とは別に、条件に合うときに必ず渡す
  const own = o.own ?? [];
  if (!caps.some((c) => isToolCapability(c)) && !own.length) return undefined;
  const skills = findSkills(o.home);
  const plugins = findPlugins(o.home);
  const mcpRows = all<{ name: string; url: string }>(
    db,
    "SELECT name, url FROM claude_tools WHERE kind = 'mcp' AND present = 1",
  );
  const picked = pickTools(db, caps, {
    skill: skills.map((s) => s.name),
    plugin: o.external === "all" ? plugins.map((p) => p.id) : [],
    mcp: o.external === "all" ? mcpRows.map((m) => m.name) : [],
  });
  const names = (v: string[] | "all", list: string[]) => (v === "all" ? list : v);
  const skillNames = names(
    picked.skill,
    skills.map((s) => s.name),
  );
  const pluginIds = names(
    picked.plugin,
    plugins.map((p) => p.id),
  );
  const pluginDirs = plugins.filter((p) => pluginIds.includes(p.id)).map((p) => p.dir);
  if (skillNames.length || own.length)
    pluginDirs.unshift(
      writeSkillPlugin(
        join(o.dir, "aidc-tools"),
        skills.filter((s) => skillNames.includes(s.name)),
        own,
      ),
    );
  const mcpAll = picked.mcp === "all" && o.external === "all";
  const mcpNames = names(
    picked.mcp,
    mcpRows.map((m) => m.name),
  );
  const chosen = mcpRows.filter((m) => mcpNames.includes(m.name));
  const mcp = mcpAll
    ? { all: true as const }
    : chosen.length
      ? { names: chosen.filter((m) => !m.url).map((m) => m.name), urls: chosen.flatMap((m) => (m.url ? [m.url] : [])) }
      : undefined;
  if (!skillNames.length && !own.length && !pluginDirs.length && !mcp) return undefined;
  return {
    pluginDirs,
    skills: skillNames.length > 0 || own.length > 0,
    ...(mcp && { mcp }),
    allow: chosen.map((m) => `mcp__${mcpToolName(m.name)}`),
  };
}
