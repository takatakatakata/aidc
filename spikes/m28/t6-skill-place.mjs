// 技術検証 M28 t6：社員が作ったスキルを、CEO が自分で入れたスキルと同じ場所（~/.claude/skills）に置けるか。
// 空の仮の設定フォルダ（CLAUDE_CONFIG_DIR）で Claude Code を起動し、始まりの知らせ（init）に出る名前だけを見る。
// ログインしていない設定なので AI は動かず、使用量を使わない。CEO の ~/.claude には触れない。
// 実行：node --experimental-transform-types spikes/m28/t6-skill-place.mjs
import { spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findSkills, writeSkillPlugin } from "../../packages/agent/src/index.ts";

const root = mkdtempSync(join(tmpdir(), "aidc-t6-"));
const home = join(root, "home");
const config = join(home, ".claude");
const work = join(root, "work");
mkdirSync(join(config, "skills"), { recursive: true });
mkdirSync(work);

const NAME = "t6-release-notes";
const skill = (v) =>
  `---\nname: ${NAME}\ndescription: 変更点から利用者向けのお知らせを書く（${v}）\n---\n# お知らせの書き方\n渡された変更点だけを材料に書く。\n`;
const draft = (v) => {
  const dir = join(root, `draft-${v}`);
  mkdirSync(dir);
  writeFileSync(join(dir, "SKILL.md"), skill(v));
  return dir;
};

/** 起動して init の知らせだけを読み、すぐ止める */
function init(args = []) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, CLAUDE_CONFIG_DIR: config };
    for (const k of Object.keys(env)) if (/^(ANTHROPIC_|CLAUDECODE|CLAUDE_CODE_)/.test(k)) delete env[k];
    const p = spawn("claude", ["-p", "--output-format", "stream-json", "--verbose", ...args], { cwd: work, env });
    let buf = "";
    let got;
    let err = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), 30_000);
    p.stdout.on("data", (d) => {
      buf += d;
      for (const line of buf.split("\n").slice(0, -1)) {
        const m = JSON.parse(line);
        if (m.type === "system" && m.subtype === "init") got ??= m;
      }
      buf = buf.slice(buf.lastIndexOf("\n") + 1);
      if (got) p.kill("SIGTERM");
    });
    p.stderr.on("data", (d) => (err += d));
    p.on("close", () => {
      clearTimeout(timer);
      got ? resolve(got) : reject(new Error(`init が届かない：${err.slice(0, 400)}`));
    });
    p.stdin.end("1");
  });
}
const names = (m) => [...new Set([...(m.skills ?? []), ...(m.slash_commands ?? [])])].filter((n) => n.includes(NAME));
const rows = [];
const add = (what, got) => rows.push({ what, got: JSON.stringify(got) });

try {
  const place = join(config, "skills", NAME);
  add("置く前", names(await init()));
  // 途中の状態を読まれないよう、隣に写してから名前を変える
  const put = (from) => {
    const tmp = join(config, `.t6-${Date.now()}`);
    cpSync(from, tmp, { recursive: true });
    rmSync(place, { recursive: true, force: true });
    renameSync(tmp, place);
  };
  put(draft("0.1.0"));
  add("~/.claude/skills に置いたあと、通常の Claude Code に出る名前", names(await init()));
  add(
    "AIDC の探し方で見つかるもの",
    findSkills(home)
      .filter((s) => s.name === NAME)
      .map((s) => [s.name, s.description]),
  );
  put(draft("0.1.1"));
  add(
    "新しい版に替えたあと",
    findSkills(home)
      .filter((s) => s.name === NAME)
      .map((s) => s.description),
  );

  // 社員への渡し方：CEO の設定は読ませず、選んだスキルだけをまとめたプラグインのフォルダを渡す
  const give = (list, dir) => writeSkillPlugin(join(root, dir), list, []);
  const all = findSkills(home);
  add("使う人に選んだ社員", names(await init(["--setting-sources", "", "--plugin-dir", give(all, "on")])));
  add(
    "選んでいない社員",
    names(
      await init([
        "--setting-sources",
        "",
        "--plugin-dir",
        give(
          all.filter((s) => s.name !== NAME),
          "off",
        ),
      ]),
    ),
  );

  // いまの入れ方（プラグインにまとめる）での名前
  const plugin = join(root, "plugin");
  mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
  mkdirSync(join(plugin, "skills"));
  writeFileSync(join(plugin, ".claude-plugin", "plugin.json"), JSON.stringify({ name: NAME, version: "0.1.0" }));
  rmSync(place, { recursive: true });
  cpSync(join(root, "draft-0.1.0"), join(plugin, "skills", NAME), { recursive: true });
  add("参考：いまの入れ方（プラグイン）で出る名前", names(await init(["--plugin-dir", plugin])));
  add("削除したあと", names(await init()));
  console.table(rows);
} finally {
  rmSync(root, { recursive: true, force: true });
}
