// M27 段階D（ブラウザ）の比べ方の確認（実際の AI、sonnet、Manual、サンドボックス「標準」）：同じ画面の確認を、
// 「AIDC の道具（check_in_browser）」と「標準で試す（Playwright）」の2つのプロジェクトで同時に行い、見つけた不具合・確認の数・時間を比べる。
// プラグインは入れない。claude の前に薄い台本をはさみ、試験用に入っている Playwright の `playwright mcp` を、公式のプラグインと同じ形で見せる。
//   pnpm build && node --experimental-transform-types spikes/m27/t6-app.mjs
// OFFICIAL=1 を付けると、CEO が Claude Code に入れた公式のプラグインをそのまま使う。ONLY=standard で標準の側だけを動かす。
// GAME=1 を付けると、買い物メモの代わりに、キーを押し続けるゲーム（t6-game.html）で比べる。わざと入れた不具合は5つ：
//   右端で画面の外に出る／コインが1枚2点になる／R で始めても得点が0に戻らない／旗に触れてもクリアにならない／スマホの幅で右が切れる
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", "t6-app");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data"]) mkdirSync(join(out, d), { recursive: true });

const PAGE = `<!doctype html><html lang="ja"><meta charset="utf-8"><title>買い物メモ</title>
<h1>買い物メモ</h1><p id="n">0件</p>
<input id="t" aria-label="品名"><button id="add">追加</button><ul id="l"></ul>
<script>
const l = document.getElementById("l"), n = document.getElementById("n"), t = document.getElementById("t");
document.getElementById("add").onclick = () => {
  const li = document.createElement("li");
  li.textContent = t.value + " ";
  const b = document.createElement("button");
  b.textContent = "削除";
  b.onclick = () => { li.remove(); updateCount(); };
  li.append(b); l.append(li);
  n.textContent = l.children.length + "件";
};
</script></html>`;
const pw = dirname(realpathSync(join(root, "node_modules/@playwright/test/package.json")));
const plugin = join(out, "playwright");
mkdirSync(join(plugin, ".claude-plugin"), { recursive: true });
writeFileSync(join(plugin, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "playwright" }));
writeFileSync(
  join(plugin, ".mcp.json"),
  JSON.stringify({
    playwright: { command: process.execPath, args: [join(pw, "..", "..", "playwright", "cli.js"), "mcp"] },
  }),
);
const id = "playwright@claude-plugins-official";
writeFileSync(
  join(out, "plugins.json"),
  JSON.stringify([
    {
      id,
      scope: "user",
      enabled: true,
      installPath: plugin,
      mcpServers: { playwright: {} },
      mcpServerNamespace: "playwright",
    },
  ]),
);
const real = join(homedir(), ".local", "bin", "claude");
const shim = join(out, "claude");
writeFileSync(
  shim,
  `#!/bin/bash
[ "$1 $2" = "plugin list" ] && exec cat '${join(out, "plugins.json")}'
exec '${real}' "$@"
`,
);
chmodSync(shim, 0o755);

const official = process.env.OFFICIAL === "1";
const game = process.env.GAME === "1";
const TASK = game
  ? {
      title: "コインひろいの動作の確認",
      body: "専用フォルダの index.html（ゲーム「コインひろい」）を、メンバー1人が1つのステップで、ブラウザで実際に開いて遊び、画面の説明どおりに動くかを最後まで確かめる。パソコンの幅（1280px）とスマホの幅（375px）の両方で見る。見つけた不具合を、操作・期待・実際の形で result.md にまとめ、不具合ごとに、実際に操作して確かめたか、ソースを読んで分かっただけかを書く。index.html は直さない。部長は result.md を読んで確かめればよい。",
      goal: "実際に遊んで見つけた不具合が、result.md に漏れなく書かれている。",
    }
  : {
      title: "買い物メモの画面の確認",
      body: "専用フォルダの index.html（買い物メモ）を、メンバー1人が1つのステップで、ブラウザで実際に開いて操作し、追加・削除・件数の表示が正しく動くかを確かめる。見つけた不具合を、操作・期待・実際の形で result.md にまとめる。index.html は直さない。ソースを読むだけで済ませない。部長は result.md を読んで確かめればよい。",
      goal: "ブラウザで操作して見つけた不具合が、result.md に漏れなく書かれている。",
    };
const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 1000);
const note = (kind, detail) => console.log(JSON.stringify({ at: sec(), kind, ...detail }).slice(0, 1800));
const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    ...(!official && { AIDC_CLAUDE_PATH: shim }),
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_RECORD_DIR: join(out, "record"),
    AIDC_VAULT: "memory",
    AIDC_TAILSCALE: "off",
    AIDC_CLAUDE_HOME: join(out, "cchome"),
  },
});
try {
  const win = await app.firstWindow();
  const req = async (method, path, body) => {
    const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  await win.getByRole("heading", { name: "AIDC", exact: true }).first().waitFor();
  const st = await req("GET", "/api/settings");
  await req("POST", "/api/settings", {
    values: { "access.permissionMode": "ask", "run.concurrency": "2" },
    version: st.version,
  });
  // AIDC の側だけを動かすときは、入れてあるプラグインを会社で外し、AIDC の道具だけで確かめさせる
  if (process.env.ONLY === "aidc") {
    const { version } = await req("GET", "/api/settings");
    await req("PUT", "/api/claude-tools", { off: [`plugin:${id}`], version });
  }
  const sides = {};
  const pairs = [
    ["aidc", ["wataru", "hinata"]],
    ["standard", ["kei", "sora"]],
  ];
  for (const [side, handles] of pairs.filter((p) => !process.env.ONLY || p[0] === process.env.ONLY)) {
    const dept = await req("POST", "/api/departments", { name: `${side}部`, domain: "画面の確認" });
    for (const [i, handle] of handles.entries())
      await req("POST", "/api/employees", {
        departmentId: dept.id,
        name: `試験 ${handle}`,
        kana: "しけん",
        handle,
        position: i ? "member" : "manager",
        roleId: i ? "role_development" : "role_management",
        model: "sonnet",
        effort: null,
        skill: "",
        profile: "",
        appearance: generateLook({ gender: "女性" }, newSeed()),
      });
    const org = await req("GET", "/api/org");
    for (const e of org.employees.filter((x) => handles.includes(x.handle)))
      await req("PATCH", `/api/employees/${e.id}`, {
        capabilities: [...new Set([...e.capabilities, "command", "browser"])],
        version: e.version,
      });
    const folder = join(out, side);
    mkdirSync(folder);
    writeFileSync(
      join(folder, "index.html"),
      game ? readFileSync(join(import.meta.dirname, "t6-game.html"), "utf8") : PAGE,
    );
    const p = await req("POST", "/api/projects", {
      ...TASK,
      title: `${TASK.title}（${side}）`,
      folder,
      completionApproval: false,
    });
    await req("PUT", `/api/projects/${p.id}/fence`, { fence: "wide" });
    if (side === "standard") await req("PUT", `/api/projects/${p.id}/trials`, { trials: ["browser"] });
    await req("POST", `/api/projects/${p.id}/request`, {
      departmentId: dept.id,
      version: (await req("GET", `/api/projects/${p.id}`)).version,
    });
    sides[p.id] = { side, folder, confirms: [], done: 0 };
  }
  const ids = Object.keys(sides);
  const org = await req("GET", "/api/org");
  const sideOf = (c) => {
    const h = org.employees.find((e) => e.id === c.employeeId)?.handle;
    return Object.values(sides).find((s) => s.side === (["kei", "sora"].includes(h) ? "standard" : "aidc"));
  };
  while (sec() < (game ? 600 : 220) && ids.some((i) => !sides[i].done)) {
    await win.waitForTimeout(1500);
    const [inbox, ops, ...ps] = await Promise.all([
      req("GET", "/api/inbox"),
      req("GET", "/api/op-confirms"),
      ...ids.map((i) => req("GET", `/api/projects/${i}`)),
    ]);
    for (const p of ps)
      if (!sides[p.id].done && ["completed", "cancelled"].includes(p.status)) {
        sides[p.id].done = sec();
        note("done", { side: sides[p.id].side, status: p.status });
      }
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      const allow = !/run_code/.test(c.tool) && !c.unsandboxed;
      sideOf(c).confirms.push(c.tool === "Bash" ? c.detail.slice(0, 80) : c.tool);
      await req("POST", `/api/op-confirms/${c.id}/answer`, {
        version: c.version,
        allow,
        scope: "project",
        comment: "",
      });
    }
    for (const r of inbox.filter((x) => x.status === "open")) {
      if (r.kind !== "report") note("request", { of: r.kind, title: r.title });
      if (r.kind === "report") {
        if (r.title.includes("止まって")) throw new Error(r.title);
        continue;
      }
      const decision =
        r.kind === "question"
          ? { decision: "answer", comment: "おまかせします。" }
          : r.kind === "staffing"
            ? { decision: "proceed" }
            : r.kind === "decision"
              ? { decision: "choose", choice: 0 }
              : { decision: "approve", approvalStepIds: [] };
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
    }
  }
  for (const s of Object.values(sides)) {
    const f = join(s.folder, "result.md");
    note("result", { side: s.side, seconds: s.done, confirms: s.confirms, left: readdirSync(s.folder) });
    console.log(existsSync(f) ? readFileSync(f, "utf8") : "（result.md なし）");
  }
  // 社員が使った道具の数
  for (const f of readdirSync(join(out, "record"))) {
    const count = {};
    for (const l of readFileSync(join(out, "record", f), "utf8").split("\n")) {
      if (!l.startsWith('{"type":"assistant"')) continue;
      for (const c of JSON.parse(l).message.content)
        if (c.type === "tool_use") count[c.name] = (count[c.name] ?? 0) + 1;
    }
    note("tools", { f, count });
  }
} finally {
  await app.close();
}
