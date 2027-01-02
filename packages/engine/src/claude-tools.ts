import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  type ClaudeToolsRequest,
  type FoundMcp,
  type FoundPlugin,
  findPlugins,
  findSkills,
  mcpToolName,
  writeSkillPlugin,
} from "@aidc/agent";
import {
  type Capability,
  type CeoNotice,
  type ClaudeTool,
  type ClaudeToolsView,
  isOffKind,
  isToolCapability,
  mcpServerLabel,
  splitToolCapability,
  TOOL_KIND_LABEL,
  type ToolCapability,
  type ToolKind,
  toolCapability,
} from "@aidc/shared";
import { addHistory, type Ctx } from "./ops.ts";
import type { ExternalMode } from "./permissions.ts";
import { settingValue } from "./setting-values.ts";
import { settingsOf, updateSettings } from "./settings.ts";
import { pluginNote } from "./tool-files.ts";
import { confirmedDirs } from "./tool-gate.ts";
import { toolUsers } from "./tool-users.ts";
import { all, newId, now, OperationError, one, realOf, run, tx } from "./util.ts";

// スキル・プラグイン・MCP（要件 Q125、技術検証 M18 t4・M27 t4）：CEOが Claude Code に入れたものを社員に使わせる。
// スキルとプラグインは、Claude Code と同じく初めから全員が使え、使わせないものを会社全体・役割・社員で外す。
// MCP（コネクタを含む）は、選んだものだけを会社全体・役割・社員・プロジェクトで使わせる。
// AIDC は名前だけを扱い、MCP の設定や合言葉は読まない。<種類>:* は、その種類で会社全体が使わせてよいものすべて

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

/** 会社全体で社員に使わせてよい MCP（設定 › ツール） */
export const companyTools = (db: DatabaseSync) => toolList(settingValue(db, "access.claudeTools"));
/** 会社全体で社員に使わせないスキルとプラグイン */
export const companyToolsOff = (db: DatabaseSync) => toolList(settingValue(db, "access.claudeToolsOff"));

const listed = (list: readonly ToolCapability[], kind: ToolKind, name: string) =>
  list.includes(toolCapability(kind, name)) || list.includes(toolCapability(kind, "*"));

/**
 * 道具を会社全体で使わせてよいか。スキルとプラグインは、外していなければ使える。
 * mcp:* は、使わせてよい MCP が1つでもあれば使える
 */
export function toolAllowed(db: DatabaseSync, c: ToolCapability): boolean {
  const t = splitToolCapability(c);
  if (!t) return false;
  if (isOffKind(t.kind)) return !listed(companyToolsOff(db), t.kind, t.name);
  const company = companyTools(db);
  return t.name === "*"
    ? company.some((x) => splitToolCapability(x)?.kind === t.kind)
    : listed(company, t.kind, t.name);
}

/**
 * 初めから使えるスキルとプラグイン。off は役割と社員で外したもの。その人だけが外しているものがなければ <種類>:*、
 * あれば残りを1つずつ返す（後から入れたものは、社員を動かす前に探し直すので漏れない）
 */
export function defaultTools(db: DatabaseSync, off: readonly ToolCapability[]): ToolCapability[] {
  const company = companyToolsOff(db);
  return (["skill", "plugin"] as const).flatMap((kind) => {
    const names = all<{ name: string }>(
      db,
      "SELECT name FROM claude_tools WHERE kind = ? AND present = 1 ORDER BY name",
      kind,
    )
      .map((r) => r.name)
      .filter((n) => !listed(company, kind, n));
    const mine = names.filter((n) => !listed(off, kind, n));
    if (names.length && mine.length === names.length) return [toolCapability(kind, "*")];
    return mine.map((n) => toolCapability(kind, n));
  });
}

/** その権限をもう持っているか（<種類>:* は、会社全体で使わせてよいものすべてを含む） */
export function hasCapability(db: DatabaseSync, have: readonly Capability[], c: Capability): boolean {
  if (have.includes(c)) return true;
  const t = splitToolCapability(c);
  return t !== undefined && isToolCapability(c) && have.includes(toolCapability(t.kind, "*")) && toolAllowed(db, c);
}

export function toolLabel(c: string): string | undefined {
  const t = splitToolCapability(c);
  if (!t) return undefined;
  const kind = TOOL_KIND_LABEL[t.kind];
  return t.name === "*" ? `${kind}（許可したものすべて）` : `${kind}「${t.name}」`;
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
interface Found {
  kind: ToolKind;
  name: string;
  source: string;
  description: string;
  url: string;
  /** プラグインの中の MCP の名前（分からなければ undefined で、前に覚えたものを残す） */
  servers?: string[];
}

const rowsOf = (db: DatabaseSync) =>
  all<Row>(db, "SELECT kind, name, source, description, url, present, reviewed FROM claude_tools ORDER BY kind, name");

/**
 * 見つけた道具を記録する。kinds に挙げた種類だけを、いまの結果に合わせる（見つからなくなったものは present = 0）。
 * MCP は `claude mcp list` が要るため、スキルとプラグインとは別に探す
 */
function record(ctx: Ctx, kinds: ToolKind[], found: Found[]) {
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
        `INSERT INTO claude_tools (kind, name, source, description, url, servers, present, last_seen)
         VALUES (?, ?, ?, ?, ?, coalesce(?, '[]'), 1, ?)
           ON CONFLICT (kind, name) DO UPDATE SET source = excluded.source, description = excluded.description,
             url = excluded.url, servers = coalesce(?, servers), present = 1, last_seen = excluded.last_seen`,
        f.kind,
        f.name,
        f.source,
        f.description,
        f.url,
        f.servers ? JSON.stringify(f.servers) : null,
        at,
        f.servers ? JSON.stringify(f.servers) : null,
      );
  });
}

/**
 * スキルとプラグインを探し直す（一覧を開くたびと、社員を動かす前に行う）。
 * plugins は Claude Code に聞いた結果。分からなければ、入れた場所の記録のファイルから探す
 */
export function scanLocalTools(ctx: Ctx, o: { home?: string; plugins?: FoundPlugin[] } = {}): FoundPlugin[] {
  const plugins = o.plugins ?? findPlugins(o.home);
  record(
    ctx,
    ["skill", "plugin"],
    [
      ...findSkills(o.home).map((s) => ({
        kind: "skill" as const,
        name: s.name,
        source: s.source,
        description: s.description,
        url: "",
      })),
      ...plugins.map((p) => ({
        kind: "plugin" as const,
        name: p.id,
        source: p.id.endsWith("@synced") ? "claude.ai" : "",
        description: pluginNote(p.dir),
        url: "",
        servers: p.servers,
      })),
    ],
  );
  return plugins;
}

/** MCP とコネクタを記録する（`claude mcp list` の結果。分からなければ前の記録のまま） */
export function recordMcp(ctx: Ctx, found: FoundMcp[] | undefined) {
  if (!found)
    throw new OperationError(
      "Claude Code の MCP の一覧を読めませんでした。Claude Code が入っているか確認してください",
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
  const users = toolUsers(db);
  const revisions = new Map(
    all<{ capability: string; revision: number }>(db, "SELECT capability, revision FROM tool_audiences").map((r) => [
      r.capability,
      r.revision,
    ]),
  );
  const tools: ClaudeTool[] = rowsOf(db).map((r) => ({
    kind: r.kind,
    name: r.name,
    source: r.source,
    description: r.description,
    present: r.present === 1,
    isNew: r.reviewed === 0 && r.present === 1,
    ...users(toolCapability(r.kind, r.name)),
    audienceRevision: revisions.get(toolCapability(r.kind, r.name)) ?? 0,
  }));
  return {
    tools,
    allowed: companyTools(db).filter((c) => c.startsWith("mcp:")),
    off: companyToolsOff(db),
    mcpScannedAt:
      one<{ at: string }>(db, "SELECT scanned_at AS at FROM claude_tools_scans WHERE kind = 'mcp'")?.at ?? null,
    version: settingsOf(db).version,
  };
}

/** 会社全体で使わせてよい MCP と、使わせないスキル・プラグインを保存する。いまある道具は、CEOが見たものとして「新規」から外す */
export function setCompanyTools(ctx: Ctx, input: { allowed: unknown; off?: unknown; version: number }) {
  const read = (v: unknown, off: boolean) => {
    const list = Array.isArray(v) ? v : [];
    const out = toolList(JSON.stringify(list));
    if (out.length !== list.length || out.some((c) => isOffKind(splitToolCapability(c)?.kind ?? "mcp") !== off))
      throw new OperationError("道具を一覧から選んでください");
    return JSON.stringify(out.sort());
  };
  updateSettings(ctx, {
    values: {
      "access.claudeTools": read(input.allowed, false),
      ...(input.off !== undefined && { "access.claudeToolsOff": read(input.off, true) }),
    },
    version: input.version,
  });
  run(ctx.db, "UPDATE claude_tools SET reviewed = 1 WHERE present = 1");
  ctx.bus.emit({ topic: "settings" });
}

/** AIDC から削除した道具を、一覧と会社全体の設定に残さない（同じ名前で入れ直したときに、前の設定が効かないように） */
export function forgetTool(ctx: Ctx, c: ToolCapability) {
  const t = splitToolCapability(c);
  if (!t) return;
  run(ctx.db, "DELETE FROM claude_tools WHERE kind = ? AND name = ?", t.kind, t.name);
  const key = isOffKind(t.kind) ? "access.claudeToolsOff" : "access.claudeTools";
  const list = isOffKind(t.kind) ? companyToolsOff(ctx.db) : companyTools(ctx.db);
  if (list.includes(c))
    updateSettings(ctx, {
      values: { [key]: JSON.stringify(list.filter((x) => x !== c)) },
      version: settingsOf(ctx.db).version,
    });
}

/** この Mac の Claude Code にある MCP の名前 */
export const mcpServerNames = (db: DatabaseSync) =>
  rowsOf(db)
    .filter((r) => r.kind === "mcp" && r.present === 1)
    .map((r) => r.name);

/** MCP を1つ、社員に付けられるように会社全体で許可する（相談役の案。ほかの「新規」の印は残す） */
export function allowCompanyMcp(ctx: Ctx, name: string) {
  const c = toolCapability("mcp", name);
  if (toolAllowed(ctx.db, c)) return;
  if (!one(ctx.db, "SELECT name FROM claude_tools WHERE kind = 'mcp' AND name = ? AND present = 1", name))
    throw new OperationError(`MCP「${mcpServerLabel(name)}」が見つかりません`, 404);
  updateSettings(ctx, {
    values: { "access.claudeTools": JSON.stringify([...companyTools(ctx.db), c].sort()) },
    version: settingsOf(ctx.db).version,
  });
  run(ctx.db, "UPDATE claude_tools SET reviewed = 1 WHERE kind = 'mcp' AND name = ?", name);
}

/** 社員が使える道具（権限から取り出したもの）を、起動の時点でいまある道具の名前に直す */
export function pickTools(
  db: DatabaseSync,
  caps: readonly Capability[],
  found: Record<ToolKind, string[]>,
): Record<ToolKind, string[]> {
  const pick = (kind: ToolKind) =>
    found[kind].filter(
      (n) => toolAllowed(db, toolCapability(kind, n)) && listed(caps.filter(isToolCapability), kind, n),
    );
  return { skill: pick("skill"), plugin: pick("plugin"), mcp: pick("mcp") };
}

export interface RunTools extends ClaudeToolsRequest {
  /** つながってよい MCP の名前（末尾が「:」なら、そのプラグインの中のもの）。undefined なら、どれでもよい（すべて許可） */
  expected?: string[];
}

/**
 * 起動のたびに、社員に渡す道具を決める（Q125）。スキルは選んだものへのリンクを入れたプラグインのフォルダを dir に作って
 * 渡す（t4）。プラグインは、中のスキル・MCP・フックをまとめて渡す。MCP は、使わせないものの名前を渡して止める。
 * 外部送信の制限を「権限に従う」以外にしているときは、外へ送りうる MCP とプラグインを渡さない。渡すものがなければ undefined
 */
export function claudeToolsFor(
  db: DatabaseSync,
  caps: readonly Capability[],
  o: {
    dir: string;
    external: ExternalMode;
    home?: string;
    own?: { name: string; content: string }[];
    /** この作業でだけ試すスキルの下書き（Q139 (3)） */
    drafts?: { name: string; dir: string }[];
    plugins?: FoundPlugin[];
  },
): RunTools | undefined {
  // AIDC が持つスキル（Godot など。Q122 (10)）は、CEOの道具の選び方とは別に、条件に合うときに必ず渡す
  const own = [...(o.own ?? []), ...(o.drafts ?? [])];
  if (!caps.some((c) => isToolCapability(c)) && !own.length) return undefined;
  const skills = findSkills(o.home);
  const plugins = o.plugins ?? findPlugins(o.home);
  const mcpRows = all<{ name: string; present: number }>(
    db,
    "SELECT name, present FROM claude_tools WHERE kind = 'mcp'",
  );
  const open = o.external === "all";
  const picked = pickTools(db, caps, {
    skill: skills.map((s) => s.name),
    plugin: open ? plugins.map((p) => p.id) : [],
    mcp: open ? mcpRows.filter((m) => m.present === 1).map((m) => m.name) : [],
  });
  const chosen = plugins.filter((p) => picked.plugin.includes(p.id));
  const confirmed = confirmedDirs(db, "plugin");
  const pluginDirs = chosen.map((p) => confirmed.get(p.id) ?? p.dir);
  // 社員が足したスキルは、~/.claude/skills のものではなく、確かめた版の写しを渡す（Q139 (8)）
  const checked = confirmedDirs(db, "skill");
  const fixed = picked.skill.flatMap((name) => {
    const dir = own.some((o) => o.name === name) ? undefined : checked.get(name);
    return dir ? [{ name, dir }] : [];
  });
  const linked = skills.filter((s) => picked.skill.includes(s.name));
  if (picked.skill.length || own.length)
    pluginDirs.unshift(writeSkillPlugin(join(o.dir, "aidc-tools"), linked, [...own, ...fixed]));
  const every = open && caps.includes("mcp:*") && companyTools(db).includes("mcp:*");
  // プラグインの中の MCP は、ほかの MCP と同じ読み込みが要る（--strict-mcp-config では読まれない。技術検証 M27 t4）
  const withMcp = every || picked.mcp.length > 0 || chosen.some((p) => p.servers?.length !== 0);
  if (!pluginDirs.length && !withMcp) return undefined;
  return {
    pluginDirs,
    skills: pluginDirs.length > 0,
    // スキルはリンクで渡すため、リンクの先も挙げる（標準の許可ルールは、リンクと先の両方が当たるときだけ効く）。
    // プラグインは skills の中だけにし、MCP の設定などは含めない
    readDirs: [
      ...new Set(
        [...pluginDirs.map((d) => join(d, "skills")), ...linked.map((s) => s.dir)].flatMap((d) => [d, realOf(d)]),
      ),
    ],
    ...(withMcp && {
      mcp: { denied: every ? [] : mcpRows.map((m) => m.name).filter((n) => !picked.mcp.includes(n)) },
    }),
    ...(!every && {
      expected: [
        ...picked.mcp,
        ...chosen.map((p) => `plugin:${p.servers?.[0]?.split(":")[1] ?? p.id.replace(/@.*$/, "")}:`),
      ],
    }),
  };
}

/** 許していないのにつながった MCP（前に調べたあとで足されたものなど） */
export function unexpectedServers(tools: RunTools | undefined, connected: readonly { name: string }[]): string[] {
  if (!tools?.mcp || !tools.expected) return [];
  const ok = tools.expected;
  return connected
    .map((s) => s.name)
    .filter((n) => n !== "aidc" && !ok.some((e) => e === n || (e.endsWith(":") && n.startsWith(e))));
}

/** 許していない MCP の操作か（始まったあとで遅れてつながったもの。使おうとした時点で断る） */
export const unexpectedMcpTool = (expected: readonly string[] | undefined, tool: string): boolean =>
  !!expected &&
  !expected.some((e) => tool.startsWith(e.endsWith(":") ? `mcp__${mcpToolName(e.slice(0, -1))}_` : prefixOf(e)));

/** 遅れてつながった許していない MCP を断ったとき：CEOに1回だけ知らせる。正しい名前は分からないため、一覧には足さない（Q125） */
export function foundLateMcp(ctx: Ctx, tool: string, who: { actorId: string; runId?: string; taskId?: string }) {
  const name = tool.split("__")[1] ?? tool;
  addNotice(
    ctx,
    "mcp-new",
    `まだ許可していない MCP（${name}）が見つかりました。社員には使わせていません。使わせるときは、設定 › ツールで「MCP を検索」を押してから許可します。`,
  );
  addHistory(ctx, { kind: "mcp_found", summary: `許可していない MCP の操作を断った：${tool}`, ...who });
  ctx.bus.emit({ topic: "settings" });
}

/** 許していない MCP を見つけたとき：一覧に「新規」として足し、CEOに1回だけ知らせる（Q125） */
export function foundNewMcp(ctx: Ctx, names: string[], who: { actorId: string; runId?: string; taskId?: string }) {
  for (const name of names)
    run(
      ctx.db,
      `INSERT INTO claude_tools (kind, name, present, last_seen) VALUES ('mcp', ?, 1, ?)
         ON CONFLICT (kind, name) DO UPDATE SET present = 1, last_seen = excluded.last_seen`,
      name,
      now(),
    );
  const list = names.map(mcpServerLabel).join("、");
  addNotice(
    ctx,
    "mcp-new",
    `まだ許可していない MCP（${list}）が見つかりました。社員には使わせていません。使わせるときは、設定 › ツールで許可します。`,
  );
  addHistory(ctx, {
    kind: "mcp_found",
    summary: `許可していない MCP が見つかったため、社員に渡さずに始め直した：${list}`,
    ...who,
  });
  ctx.bus.emit({ topic: "settings" });
}

// ── CEOへの1回だけのお知らせ ─────────────────────

export function notices(db: DatabaseSync): CeoNotice[] {
  return all<{ id: string; kind: string; body: string; created_at: string }>(
    db,
    "SELECT id, kind, body, created_at FROM notices WHERE closed_at IS NULL ORDER BY created_at DESC",
  ).map((n) => ({ id: n.id, kind: n.kind, body: n.body, createdAt: n.created_at }));
}

/** 同じ文のお知らせがまだ開いていれば、重ねて出さない */
export function addNotice(ctx: Ctx, kind: string, body: string) {
  if (one(ctx.db, "SELECT id FROM notices WHERE kind = ? AND body = ? AND closed_at IS NULL", kind, body)) return;
  run(
    ctx.db,
    "INSERT INTO notices (id, kind, body, created_at) VALUES (?, ?, ?, ?)",
    newId("notice"),
    kind,
    body,
    now(),
  );
  ctx.bus.emit({ topic: "inbox" });
}

export function closeNotice(ctx: Ctx, id: string) {
  run(ctx.db, "UPDATE notices SET closed_at = ? WHERE id = ? AND closed_at IS NULL", now(), id);
  ctx.bus.emit({ topic: "inbox" });
}

// ── MCP の操作の名前（Q135 (3)） ───────────────────

const prefixOf = (server: string) => `mcp__${mcpToolName(server)}__`;

/** MCP の道具の名前（mcp__<MCP>__<操作>）を、MCP の名前と操作に分ける */
export function splitMcpTool(db: DatabaseSync, tool: string): { server: string; op: string } {
  const servers = [
    ...all<{ name: string }>(db, "SELECT name FROM claude_tools WHERE kind = 'mcp'").map((r) => r.name),
    ...all<{ server: string }>(db, "SELECT DISTINCT server FROM mcp_tools").map((r) => r.server),
  ];
  const hit = servers.filter((s) => tool.startsWith(prefixOf(s))).sort((a, b) => b.length - a.length)[0];
  if (hit) return { server: hit, op: tool.slice(prefixOf(hit).length) };
  const [, server = "", ...op] = tool.split("__");
  return { server, op: op.join("__") };
}

export function mcpToolLabel(db: DatabaseSync, tool: string): string {
  const { server, op } = splitMcpTool(db, tool);
  return `MCP「${mcpServerLabel(server)}」の ${op}`;
}

/** 社員が使った MCP の操作の名前を覚える（遅れてつながった MCP は、起動の知らせでは覚えられないため） */
export function learnUsedMcpTool(db: DatabaseSync, tool: string) {
  const { server, op } = splitMcpTool(db, tool);
  if (!op || !one(db, "SELECT name FROM claude_tools WHERE kind = 'mcp' AND name = ?", server)) return;
  run(
    db,
    "INSERT INTO mcp_tools (server, tool, last_seen) VALUES (?, ?, ?) ON CONFLICT (server, tool) DO UPDATE SET last_seen = excluded.last_seen",
    server,
    op,
    now(),
  );
}

/** 社員の起動で見えた MCP の操作の名前を覚える。denied に当たるものは一覧に出ないため、消さずに残す */
export function learnMcpTools(
  db: DatabaseSync,
  servers: readonly { name: string; status: string }[],
  tools: readonly string[],
  denied: readonly string[],
) {
  const names = servers.map((s) => s.name).sort((a, b) => b.length - a.length);
  for (const s of servers) {
    if (s.name === "aidc" || s.status !== "connected") continue;
    const own = tools.filter((t) => names.find((n) => t.startsWith(prefixOf(n))) === s.name);
    if (!own.length) continue;
    const ops = own.map((t) => t.slice(prefixOf(s.name).length));
    tx(db, () => {
      for (const r of all<{ tool: string }>(db, "SELECT tool FROM mcp_tools WHERE server = ?", s.name))
        if (!ops.includes(r.tool) && !denied.includes(prefixOf(s.name) + r.tool))
          run(db, "DELETE FROM mcp_tools WHERE server = ? AND tool = ?", s.name, r.tool);
      for (const t of ops)
        run(
          db,
          "INSERT INTO mcp_tools (server, tool, last_seen) VALUES (?, ?, ?) ON CONFLICT (server, tool) DO UPDATE SET last_seen = excluded.last_seen",
          s.name,
          t,
          now(),
        );
    });
  }
}
