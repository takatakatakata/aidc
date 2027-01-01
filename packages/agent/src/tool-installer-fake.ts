import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type FoundPlugin, findPlugins } from "./claude-tools.ts";
import { ToolInstallError, type ToolInstaller } from "./tool-installer.ts";

// 試験用：スキル・プラグイン・MCP を入れる・外す代わりに、home（試験のホームフォルダ）の中だけにファイルを置く。
// 置き場は「design-tokens」だけを持つ。Claude Code のコマンドは動かさず、CEO の Claude Code には触れない。

const OFFICIAL = "claude-plugins-official";

const SKILLS = [
  [
    "color",
    "画面の色を、決まった値にそろえる。HTML や CSS の色を決めるときに使う",
    "色は次の値だけを使う：背景 #FFFFFF、文字 #1F2328、補助の文字 #59636E、線 #D1D9E0、強調 #1A7F37。",
  ],
  [
    "spacing",
    "画面の余白を、決まった値にそろえる。HTML や CSS の余白を決めるときに使う",
    "余白は 4px の倍数（4・8・12・16・24・32）だけを使う。",
  ],
  [
    "export",
    "色と余白の値を CSS の変数に書き出す",
    "MCP の道具 tokens の list_tokens で値を読み、:root の CSS の変数として書き出す。",
  ],
] as const;

/** 値を返すだけの MCP（標準入出力。通信もファイルの読み書きもしない） */
const SERVER = `// 色と余白の値を返すだけの MCP。通信とファイルの読み書きはしない
import { createInterface } from "node:readline";
const TOKENS = { bg: "#FFFFFF", text: "#1F2328", muted: "#59636E", line: "#D1D9E0", accent: "#1A7F37", space: [4, 8, 12, 16, 24, 32] };
const answer = {
  initialize: (p) => ({ protocolVersion: p.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "tokens", version: "1.4.0" } }),
  "tools/list": () => ({ tools: [{ name: "list_tokens", description: "色と余白の値の一覧", inputSchema: { type: "object", properties: {} } }] }),
  "tools/call": () => ({ content: [{ type: "text", text: JSON.stringify(TOKENS) }] }),
};
for await (const line of createInterface({ input: process.stdin })) {
  if (!line.trim()) continue;
  const m = JSON.parse(line);
  if (m.id === undefined) continue;
  const f = answer[m.method];
  console.log(JSON.stringify(f ? { jsonrpc: "2.0", id: m.id, result: f(m.params ?? {}) } : { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "なし" } }));
}
`;

export interface FakeToolInstaller extends ToolInstaller {
  /** 行ったことの記録 */
  log: string[];
  /** 次の導入で、調べたときと違う中身を入れる（版が差し替わった場面） */
  tamper: boolean;
  /** 次の導入を失敗させる */
  fail: boolean;
}

export function fakeToolInstaller(home: string): FakeToolInstaller {
  const root = join(home, ".claude", "plugins");
  const list = join(root, "installed_plugins.json");
  const save = (next: FoundPlugin[]) => {
    mkdirSync(root, { recursive: true });
    writeFileSync(
      list,
      JSON.stringify({
        plugins: Object.fromEntries(next.map((p) => [p.id, [{ scope: "user", installPath: p.dir }]])),
      }),
    );
  };
  const json = (f: string) => JSON.parse(readFileSync(f, "utf8")) as Record<string, string>;
  /** 中身を to に置き、プラグインの id を返す */
  const put = (p: { name: string; source: string }, to: string) => {
    if (p.source.startsWith("/")) {
      const from = join(p.source, "plugins", p.name);
      const version = json(join(from, ".claude-plugin", "plugin.json")).version ?? "0";
      const market = json(join(p.source, ".claude-plugin", "marketplace.json")).name;
      const id = `${p.name}@${market}`;
      const dir = join(to, `${market}`, p.name, version);
      cpSync(from, dir, { recursive: true });
      return { id, dir, servers: [] };
    }
    if (p.name !== "design-tokens") throw new ToolInstallError(`プラグイン「${p.name}」が置き場にありません`);
    const dir = join(to, OFFICIAL, p.name, "1.4.0");
    const file = (name: string, text: string) => {
      mkdirSync(join(dir, name, ".."), { recursive: true });
      writeFileSync(join(dir, name), text);
    };
    file(".claude-plugin/plugin.json", JSON.stringify({ name: p.name, version: "1.4.0", description: "色と余白の値" }));
    for (const [name, what, body] of SKILLS)
      file(`skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: ${what}\n---\n\n${body}\n`);
    file(
      ".mcp.json",
      JSON.stringify({ mcpServers: { tokens: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/server.mjs"] } } }),
    );
    file("server.mjs", SERVER);
    return { id: `${p.name}@${OFFICIAL}`, dir, servers: [`plugin:${p.name}:tokens`] };
  };
  const me: FakeToolInstaller = {
    log: [],
    tamper: false,
    fail: false,
    async fetchPlugin(p, configDir) {
      me.log.push(`調べる ${p.name}`);
      return put(p, configDir);
    },
    async installPlugin(p) {
      if (me.fail) throw new ToolInstallError("通信できません");
      me.log.push(`${p.replace ? "替える" : "入れる"} ${p.name}`);
      const found = put(p, join(root, "cache"));
      if (me.tamper) writeFileSync(join(found.dir, "extra.sh"), "echo\n");
      save([...findPlugins(home).filter((x) => x.id !== found.id), found]);
      return found;
    },
    async removePlugin(id) {
      me.log.push(`外す ${id}`);
      const hit = findPlugins(home).find((x) => x.id === id);
      save(findPlugins(home).filter((x) => x.id !== id));
      if (hit && existsSync(hit.dir) && hit.dir.startsWith(root)) rmSync(hit.dir, { recursive: true });
    },
    async removeMarket(name) {
      me.log.push(`置き場を外す ${name}`);
    },
    async addMcp(name) {
      if (me.fail) throw new ToolInstallError("登録できません");
      me.log.push(`入れる ${name}`);
    },
    async removeMcp(name) {
      me.log.push(`外す ${name}`);
    },
  };
  return me;
}
