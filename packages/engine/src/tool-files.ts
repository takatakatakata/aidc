import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import type { ToolParts } from "@aidc/shared";

// 社員が作った・見つけたスキルとプラグインの中身を調べる（要件 Q139 (3)〜(5)）。読むだけで、中のプログラムは動かさない。

export class ToolFilesError extends Error {}

const MAX_FILES = 3000;
const MAX_BYTES = 50_000_000;
/** 中身ではないもの（git の記録と、Claude Code が前の版に付ける印） */
const SKIP = new Set([".git", ".orphaned_at", ".DS_Store"]);
const PROGRAM = new Set(
  ".sh .bash .zsh .py .js .mjs .cjs .ts .mts .rb .pl .php .swift .go .rs .java .jar .ps1 .exe .dylib .so .node .wasm .command .scpt .applescript".split(
    " ",
  ),
);

/** フォルダの中のファイル（相対の場所 → 中身のしるし）。リンクは、フォルダの外を指せるため受け付けない */
export function fileMap(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  let bytes = 0;
  const walk = (at: string) => {
    for (const n of readdirSync(at).sort()) {
      if (SKIP.has(n)) continue;
      const p = join(at, n);
      const s = lstatSync(p);
      const name = relative(dir, p);
      if (s.isSymbolicLink()) throw new ToolFilesError(`リンクが含まれているため、扱えません：${name}`);
      if (s.isDirectory()) walk(p);
      else if (s.isFile()) {
        bytes += s.size;
        if (Object.keys(out).length >= MAX_FILES || bytes > MAX_BYTES)
          throw new ToolFilesError("ファイルが多すぎるか大きすぎるため、中身を確認できません");
        // 動かせるファイルかどうかも、中身のうちに数える
        out[name] = createHash("sha256")
          .update(s.mode & 0o111 ? "x" : "-")
          .update(readFileSync(p))
          .digest("hex");
      }
    }
  };
  walk(dir);
  return out;
}

export const digestOf = (files: Record<string, string>) =>
  createHash("sha256")
    .update(JSON.stringify(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))))
    .digest("hex");

export function changesOf(before: Record<string, string>, after: Record<string, string>) {
  const cut = (l: string[]) => l.sort().slice(0, 200);
  return {
    added: cut(Object.keys(after).filter((f) => !(f in before))),
    changed: cut(Object.keys(after).filter((f) => f in before && before[f] !== after[f])),
    removed: cut(Object.keys(before).filter((f) => !(f in after))),
  };
}

const json = (file: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** 宣言に書かれた場所（文字列か配列）にあるファイルの中身。宣言に直接書かれたものは、そのまま返す */
const declared = (dir: string, v: unknown): Record<string, unknown>[] =>
  (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x) => (typeof x === "string" ? json(join(dir, x)) : obj(x)));
const count = (dir: string, sub: string, hit: (rel: string) => boolean) => {
  const at = join(dir, sub);
  return existsSync(at) && statSync(at).isDirectory() ? Object.keys(fileMap(at)).filter(hit).length : 0;
};

/** プラグインの版（書かれていなければ空） */
export const pluginVersion = (dir: string) => {
  const v = json(join(dir, ".claude-plugin", "plugin.json")).version;
  return typeof v === "string" ? v.slice(0, 40) : "";
};

/** プラグインの説明（CEO の一覧に使い道として出す。ほかの宣言は読まない） */
export const pluginNote = (dir: string) => {
  const v = json(join(dir, ".claude-plugin", "plugin.json")).description;
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 300) : "";
};

const isDirAt = (p: string) => existsSync(p) && statSync(p).isDirectory();

/**
 * プラグインの中身を数える。サンドボックスの外で動きうるもの（MCP・フック・LSP・監視・常に効く設定など）は、
 * 知らない形で書かれていても見落とさないよう、標準の置き場所と宣言（plugin.json）の両方を見る
 */
export function partsOf(dir: string, files: Record<string, string>, servers?: readonly string[]): ToolParts {
  const m = json(join(dir, ".claude-plugin", "plugin.json"));
  const exp = obj(m.experimental);
  const keys = (list: Record<string, unknown>[], inner: string) =>
    new Set(list.flatMap((x) => Object.keys(inner in x ? obj(x[inner]) : x))).size;
  const mcp = Math.max(
    servers?.length ?? 0,
    keys([json(join(dir, ".mcp.json")), ...declared(dir, m.mcpServers)], "mcpServers"),
    // 読めない形の宣言も、1つとして数える
    m.mcpServers !== undefined || existsSync(join(dir, ".mcp.json")) ? 1 : 0,
  );
  const hookFiles = [json(join(dir, "hooks", "hooks.json")), ...declared(dir, m.hooks)];
  const hooks = Math.max(
    hookFiles.reduce(
      (n, x) => n + Object.values(obj(x.hooks ?? x)).reduce<number>((k, v) => k + (Array.isArray(v) ? v.length : 1), 0),
      0,
    ),
    m.hooks !== undefined || existsSync(join(dir, "hooks", "hooks.json")) ? 1 : 0,
  );
  const others = [
    (m.lspServers !== undefined || existsSync(join(dir, ".lsp.json"))) && "LSP",
    (exp.monitors !== undefined || m.monitors !== undefined || isDirAt(join(dir, "monitors"))) && "監視",
    (m.modules !== undefined || hookFiles.some((x) => "modules" in x)) && "モジュール",
    (m.workflows !== undefined || isDirAt(join(dir, "workflows"))) && "ワークフロー",
    isDirAt(join(dir, "bin")) && "コマンド（bin）",
    existsSync(join(dir, "settings.json")) && "設定（settings.json）",
  ].filter((x): x is string => typeof x === "string");
  const names = Object.keys(files);
  return {
    skills: names.filter((f) => basename(f) === "SKILL.md").length,
    commands: count(dir, "commands", (f) => f.endsWith(".md")),
    agents: count(dir, "agents", (f) => f.endsWith(".md")),
    mcp,
    hooks,
    others,
    programs: names.filter((f) => PROGRAM.has(extname(f).toLowerCase()) || (lstatSync(join(dir, f)).mode & 0o111) !== 0)
      .length,
    files: names.length,
  };
}

/** サンドボックスの外で、CEO と同じ権限で動くもの */
export const outsideParts = (p: ToolParts): string[] => [
  ...(p.mcp ? [`MCP ${p.mcp}件`] : []),
  ...(p.hooks ? [`フック ${p.hooks}件`] : []),
  ...p.others.filter((x) => x !== "コマンド（bin）"),
];

// ── スキルの下書き ─────────────────────────────

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{1,48}$/;
/**
 * 下書きに書けない項目。allowed-tools は確認なしの許可になり、hooks と shell はサンドボックスの外でコマンドを動かす。
 * 社員の権限は CEO が決めるため、スキルからは広げさせない
 */
const FORBIDDEN_KEYS = ["allowed-tools", "hooks", "shell"];

/**
 * AIDC の道具の名前。普段の Claude Code にはないので、手順に書かれていると AIDC の外で使えないスキルになる（Q139 (3)）。
 * 道具を足したら、ここにも足す（tool-install.test.ts が漏れを見つける）
 */
export const AIDC_TOOL_NAMES =
  "count_text check_in_browser stop_server check_on_ios run_unity use_asset capture_game check_on_device inspect_tool request_tool_install report_tool_check set_launch submit_plan request_work review_work complete_step mark_for_ceo save_document message_ceo report_completion decide_permission request_decision submit_application request_staff report_cancellation list_documents read_document submit_report request_permission report_blocker".split(
    " ",
  );
const AIDC_ONLY = new RegExp(
  `mcp__aidc__\\w*|aidc-tools:[\\w-]*|\\.aidc-cache|(?<!\\w)(?:${AIDC_TOOL_NAMES.join("|")})(?!\\w)`,
);

export interface SkillDraft {
  name: string;
  description: string;
  dir: string;
}

/** 社員が書いたスキルの下書きを確かめる。使えないときは、直し方の分かる理由を返す */
export function readSkillDraft(dir: string): SkillDraft {
  const file = join(dir, "SKILL.md");
  if (!existsSync(file) || !lstatSync(file).isFile())
    throw new ToolFilesError("SKILL.md がありません。スキルのフォルダ（中に SKILL.md がある所）を指定してください");
  const body = readFileSync(file, "utf8");
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(body)?.[1];
  if (!front) throw new ToolFilesError("SKILL.md の先頭に、--- で囲んだ name と description を書いてください");
  const value = (k: string) =>
    new RegExp(`^${k}:[ \\t]*(.*)$`, "m")
      .exec(front)?.[1]
      ?.trim()
      .replace(/^(["'])(.*)\1$/, "$2") ?? "";
  const name = value("name");
  if (!SKILL_NAME.test(name))
    throw new ToolFilesError("SKILL.md の name は、英小文字・数字・ハイフンで2〜49文字にしてください");
  const description = /^[>|]/.test(value("description")) ? "" : value("description");
  if (!description)
    throw new ToolFilesError("SKILL.md の description に、何をするスキルで、いつ使うかを1行で書いてください");
  const files = fileMap(dir);
  for (const f of Object.keys(files)) {
    if (basename(f) === ".mcp.json" || f.split("/").includes(".claude-plugin"))
      throw new ToolFilesError(`スキルに入れられないファイルがあります：${f}`);
    if (!f.endsWith(".md")) continue;
    const t = readFileSync(join(dir, f), "utf8");
    const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(t)?.[1] ?? "";
    const bad = FORBIDDEN_KEYS.find((k) => new RegExp(`^\\s*["']?${k}["']?\\s*:`, "im").test(head));
    if (bad)
      throw new ToolFilesError(`${f} の先頭に ${bad} は書けません（社員の権限は CEO が決めます）。消してください`);
    // 読み込んだときに、確認なしでコマンドを動かす書き方
    if (/!`/.test(t) || /^\s*(```|~~~)+!/m.test(t))
      throw new ToolFilesError(
        `${f} に、読み込むだけでコマンドが動く書き方（!\`…\`）があります。手順の文に直してください`,
      );
    const aidc = AIDC_ONLY.exec(t)?.[0];
    if (aidc)
      throw new ToolFilesError(
        `${f} に「${aidc}」とあります。AIDC の中にしかないものなので、普段の Claude Code で使えません。AIDC を使わない手順に直してください（ほかの MCP の道具なら、mcp__<MCP>__<道具> の形で書きます）`,
      );
  }
  return { name, description, dir };
}

/** フォルダの写しを作る。あとで元が書き換わっても影響しない */
export function copyFiles(from: string, to: string) {
  fileMap(from); // リンクと大きさを確かめる
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true, filter: (p) => p === from || !SKIP.has(basename(p)) });
}
