import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// CEOが Claude Code に入れた道具（要件 Q125、技術検証 M18 t4）。名前と置き場だけを扱い、MCP の設定やつなぐための
// 合言葉は読まない。スキルは SKILL.md の説明だけ、プラグインは入れた場所だけを読む

export interface FoundSkill {
  name: string;
  /** personal 自分で入れたもの／claude.ai claude.ai から同期したもの */
  source: "personal" | "claude.ai";
  description: string;
  dir: string;
}
export interface FoundPlugin {
  /** <名前>@<マーケットプレイス>（claude.ai から同期したものは <名前>@synced） */
  id: string;
  dir: string;
  /** 中の MCP の、Claude Code での名前（plugin:<プラグイン>:<名前>）。分からなければ undefined */
  servers?: string[];
}
export interface FoundMcp {
  name: string;
  /** claude.ai のコネクタだけ（許すものの一覧に名前では載らず、URL で載せる。t4）。問い合わせの部分は持たない */
  url?: string;
}

/** Claude Code の設定を探すホームフォルダ（試験では AIDC_CLAUDE_HOME で差し替える） */
export const claudeHome = () => process.env.AIDC_CLAUDE_HOME || homedir();

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** SKILL.md の先頭の説明（description）。読めなければ空 */
function skillDescription(file: string): string {
  try {
    const text = readFileSync(file, "utf8").slice(0, 8000);
    const front = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
    const line = /^description:\s*(.*)$/m.exec(front)?.[1] ?? "";
    return line
      .replace(/^["']|["']$/g, "")
      .trim()
      .slice(0, 300);
  } catch {
    return "";
  }
}

const dirs = (dir: string) => {
  try {
    return readdirSync(dir).filter((n) => {
      try {
        return statSync(join(dir, n)).isDirectory();
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
};

/** CEOのスキル（~/.claude/skills と、claude.ai から同期したもの）。同じ名前なら自分で入れたものを使う */
export function findSkills(home = claudeHome()): FoundSkill[] {
  const root = join(home, ".claude", "skills");
  const out = new Map<string, FoundSkill>();
  for (const n of dirs(root)) {
    const file = join(root, n, "SKILL.md");
    if (n === "synced" || !NAME.test(n) || !existsSync(file)) continue;
    out.set(n, { name: n, source: "personal", description: skillDescription(file), dir: join(root, n) });
  }
  // 同期したものは synced/<入れ物>/<名前>/SKILL.md に置かれる
  const synced = join(root, "synced");
  for (const bucket of dirs(synced))
    for (const n of dirs(join(synced, bucket))) {
      const file = join(synced, bucket, n, "SKILL.md");
      if (out.has(n) || !NAME.test(n) || !existsSync(file)) continue;
      out.set(n, { name: n, source: "claude.ai", description: skillDescription(file), dir: join(synced, bucket, n) });
    }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** CEOが入れたプラグイン（~/.claude/plugins/installed_plugins.json の、利用者の範囲のもの） */
export function findPlugins(home = claudeHome()): FoundPlugin[] {
  try {
    const j = JSON.parse(readFileSync(join(home, ".claude", "plugins", "installed_plugins.json"), "utf8")) as {
      plugins?: Record<string, { scope?: string; installPath?: string }[] | { installPath?: string }>;
    };
    return Object.entries(j.plugins ?? {})
      .flatMap(([id, v]) => {
        const list = Array.isArray(v) ? v : [v];
        const hit = list.find((x) => (x as { scope?: string }).scope !== "project" && x.installPath);
        return hit?.installPath && existsSync(hit.installPath) ? [{ id, dir: hit.installPath }] : [];
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}

/**
 * `claude plugin list --json` の出力から、使えるプラグインの名前・置き場・中の MCP の名前を取り出す（claude.ai から同期したものも
 * 出る。技術検証 M27 t4）。MCP の中身（住所・合言葉の入りうる所）は読まない。組み込みのもの、プロジェクトの範囲のもの、
 * 無効にしたものは除く。形が違えば undefined
 */
export function parsePluginList(json: string): FoundPlugin[] | undefined {
  try {
    const list = JSON.parse(json) as unknown;
    if (!Array.isArray(list)) return undefined;
    return list
      .flatMap((x): FoundPlugin[] => {
        const p = (x ?? {}) as Record<string, unknown>;
        if (typeof p.id !== "string" || typeof p.installPath !== "string" || p.enabled !== true) return [];
        if (p.id.endsWith("@builtin") || p.scope === "project" || p.scope === "local") return [];
        const ns = typeof p.mcpServerNamespace === "string" ? p.mcpServerNamespace : p.id.replace(/@.*$/, "");
        const servers = p.mcpServers && typeof p.mcpServers === "object" ? Object.keys(p.mcpServers) : [];
        return [{ id: p.id, dir: p.installPath, servers: servers.map((n) => `plugin:${ns}:${n}`) }];
      })
      .sort((a, b) => a.id.localeCompare(b.id));
  } catch {
    return undefined;
  }
}

/**
 * `claude mcp list` の出力から、MCP とコネクタの名前を取り出す。コマンドの引数や URL の問い合わせの部分には合言葉が
 * 入りうるため持たない（コネクタは URL の問い合わせより前だけを持つ）
 */
export function parseMcpList(text: string): FoundMcp[] {
  const out: FoundMcp[] = [];
  for (const line of text.split("\n")) {
    const m = /^(.+?): (\S+).* - \S+ .*$/.exec(line.trim());
    if (!m?.[1] || !m[2]) continue;
    const name = m[1].trim();
    if (name.length > 100 || out.some((x) => x.name === name)) continue;
    const connector = name.startsWith("claude.ai ") && /^https:\/\//.test(m[2]);
    out.push(connector ? { name, url: m[2].replace(/[?#].*$/, "") } : { name });
  }
  return out;
}

/** 道具の名前（mcp__<名前>__…）に使われる形に直す */
export const mcpToolName = (name: string) => name.replace(/[^A-Za-z0-9_-]/g, "_");

/** 社員に渡すスキルを入れたプラグインの名前。社員からは aidc-tools:<名前> と見える */
export const SKILL_PLUGIN = "aidc-tools";

/**
 * 選んだスキルだけを入れたプラグインのフォルダを作る（スキルのフォルダへのリンクだけを置く。t4）。
 * 前の中身は消して作り直す
 */
export function writeSkillPlugin(
  dir: string,
  skills: FoundSkill[],
  own: ({ name: string } & ({ content: string } | { dir: string }))[] = [],
): string {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, ".claude-plugin"), { recursive: true });
  mkdirSync(join(dir, "skills"));
  writeFileSync(
    join(dir, ".claude-plugin", "plugin.json"),
    JSON.stringify({ name: SKILL_PLUGIN, version: "1.0.0", description: "CEOが社員に使わせるスキル（AIDC）" }),
  );
  const mine = new Set(own.map((s) => s.name));
  for (const s of skills) if (!mine.has(s.name)) symlinkSync(s.dir, join(dir, "skills", s.name));
  // AIDC が持つスキル（Godot など。Q122 (10)）は、中身をそのまま書く
  for (const s of own) {
    // 試すスキルの下書きは、作業の途中で書き換わらないよう写しを置く（要件 Q139 (3)）
    if ("dir" in s) {
      cpSync(s.dir, join(dir, "skills", s.name), { recursive: true });
      continue;
    }
    mkdirSync(join(dir, "skills", s.name));
    writeFileSync(join(dir, "skills", s.name, "SKILL.md"), s.content);
  }
  return dir;
}
