// 検証の出力を試験用の応答（packages/agent/fixtures）に移す。
// 利用者の環境に依存する値（ホームの場所・一時フォルダ・利用者のスキルやプラグインの一覧）を置き換える。
// 使い方：node spikes/m1/to-fixture.mjs <out の名前 または .jsonl の絶対パス> <場面の名前（例：basic、m2-flow/misaki-01）>

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [src, key] = process.argv.slice(2);
if (!src || !/^[a-z0-9-]+(\/[a-z0-9-]+)?$/.test(key ?? ""))
  throw new Error("使い方：to-fixture.mjs <out の名前> <場面の名前>");
const from = src.startsWith("/") ? src : join(here, "out", `${src}.jsonl`);
const home = homedir();
// ファイルの一覧（ls -l の持ち主）などに出る、このPCのユーザー名とホスト名
const literal = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const user = literal(userInfo().username);
const host = literal(hostname().replace(/\.local$/, ""));
const lines = readFileSync(from, "utf8")
  .split("\n")
  .filter(Boolean)
  .map((l) => {
    const m = JSON.parse(l);
    if (m.type === "system" && m.subtype === "init") {
      for (const k of ["slash_commands", "terminal_slash_commands", "skills", "plugins"]) if (k in m) m[k] = [];
      delete m.memory_paths;
      // 利用者の claude.ai のコネクタの名前（再生では、許可していない MCP として作業を止めてしまう）
      if (Array.isArray(m.mcp_servers)) m.mcp_servers = m.mcp_servers.filter((x) => !x.name?.startsWith("claude.ai "));
      delete m.messaging_socket_path;
    }
    if (m.type === "system" && m.subtype === "commands_changed") m.commands = [];
    // 画面の写し（base64 の画像）は大きく、再生では使わないため省く
    for (const c of Array.isArray(m.message?.content) ? m.message.content : []) {
      for (const b of Array.isArray(c.content) ? c.content : []) {
        if (b.type === "image" && b.source?.data) b.source.data = "";
      }
    }
    if (m.tool_use_result?.file?.base64) m.tool_use_result.file.base64 = "";
    return (
      JSON.stringify(m)
        .replaceAll(home, "/Users/user")
        .replace(new RegExp(`\\b${user}\\b`, "g"), "user")
        .replace(new RegExp(`\\b${host}\\b`, "g"), "host")
        // 相談役の get_permissions が返す、利用者の Claude Code にあるスキル・プラグイン・MCP の名前
        .replace(/(スキル|プラグイン|MCP)：(?:skill|plugin|mcp):.*?(?=\\n|")/g, "$1：なし")
        .replace(/\/(private\/)?var\/folders\/[^/"]+\/[^/"]+\/T/g, "/tmp")
    );
  });
const text = `${lines.join("\n")}\n`;
// 個人を指さないアドレス（社員の commit の作者 <ID>@aidc.invalid など、.invalid は使われないことが決まっている名前）は通す
const emails =
  text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g)?.filter((e) => !e.endsWith("@anthropic.com") && !e.endsWith(".invalid")) ??
  [];
if (emails.length) throw new Error("メールアドレスらしき値が含まれています");
const to = join(here, "..", "..", "packages", "agent", "fixtures", `${key}.jsonl`);
mkdirSync(dirname(to), { recursive: true });
writeFileSync(to, text);
console.log(`${key}.jsonl: ${lines.length} 行`);
