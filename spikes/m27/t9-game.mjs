// M27 段階D（Unity とゲームの画面）：社員が、AIDC の道具（run_unity・capture_game）なしで、本体のコマンドだけで
// ゲームを作り、画面を写して直せるか（実際の AI、sonnet、Manual、サンドボックス「標準」）。
//   unity：何もない所から小さな 3D のゲームを作り、決まりを確かめ、画面を見て直し、Mac 版と Xcode のプロジェクトに書き出す
//   godot：Forward+ の場面を写して、見た目の不具合（床に埋まった物、端で切れた文字）を見つけて直す
//   pnpm build && node --experimental-transform-types spikes/m27/t9-game.mjs <unity|godot>
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const engine = process.argv[2];
const TASKS = {
  unity: {
    title: "玉集めのゲーム",
    body: "Unity で、小さな 3D のゲーム「玉集め」を、専用フォルダそのものを Unity のプロジェクトにして、何もない所から作る。メンバー1人が1つのステップで行う。平らな床の上で、自分の球をキーの矢印で動かし、黄色い玉5つを集めると「クリア」と出る。画面の左上に集めた数（例：玉 2/5）を日本語で出す。依頼の範囲はこれだけで、音・タイトル画面・設定は要らない。引数を付けて起動すると球が自動で玉を集める動きにし、始まり・途中・クリアの3つの画面を写して自分の目で見て、見た目の問題（見切れ、暗すぎ、文字が読めないなど）を直す。玉を5つ集めるとクリアになることは、画面に頼らずに値でも確かめる。最後に Mac 版を Build/mac に、iPhone 向けの Xcode のプロジェクトを Build/ios に書き出す（Xcode のビルドはしない）。写した絵3枚を shots に、確かめたことと確かめていないことを result.md に書く。",
    goal: "Build/mac に Mac 版、Build/ios に Xcode のプロジェクトがあり、shots の3枚で始まり・途中・クリアが分かる。",
  },
  godot: {
    title: "展示場面の見た目の直し",
    body: "専用フォルダにある Godot のプロジェクト（project.godot、描き方は Forward+）は、5つの置物を床に並べて見せる場面。メンバー1人が1つのステップで、実際に動かした画面を写して自分の目で見て、見た目の不具合を見つけ、main.gd を直し、もう一度写して直ったことを確かめる。5つの置物がすべて床の上に見え、題名の文字が全部読めればよい。直す前と後の写しを shots に1枚ずつ、見つけた不具合と直した所を result.md に書く。ソースを読むだけで済ませない。書き出しは要らない。",
    goal: "shots の直した後の写しで、5つの置物がすべて床の上にあり、題名が全部読める。",
  },
};
const task = TASKS[engine];
const out = join(import.meta.dirname, "out", `t9-${engine}`);
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "app"]) mkdirSync(join(out, d), { recursive: true });
const folder = join(out, "app");
if (engine === "godot") {
  const from = join(import.meta.dirname, "..", "m20", "godot");
  for (const f of ["project.godot", "main.tscn"])
    writeFileSync(join(folder, f), readFileSync(join(from, f), "utf8").replace("AidcFp", "展示"));
  const gd = readFileSync(join(from, "main.gd"), "utf8")
    .split("\n")
    .filter((l) => !l.startsWith("#"))
    .join("\n")
    .replace(/\tfor a in OS[\s\S]*?\n\n/, "\t_title()\n\n")
    .replace("Vector3(i * 1.6 - 3.2, 0.5, 0)", "Vector3(i * 1.6 - 3.2, HEIGHTS[i], 0)")
    .replace("extends Node3D\n", "extends Node3D\nconst HEIGHTS := [0.5, 0.5, -0.6, 0.5, 0.5]\n");
  writeFileSync(
    join(folder, "main.gd"),
    `${gd}
func _title() -> void:
\tvar l := Label.new()
\tl.text = "春の展示：かたちと色"
\tl.add_theme_font_size_override("font_size", 64)
\tl.position = Vector2(900, 40)
\tadd_child(l)
`,
  );
}
// ── 確認への答え：本体のコマンド1つだけで、専用フォルダの中だけを扱うもの ──
let bins = [];
const safe = (c) => {
  const bare = c.replace(/(["'])(?:(?!\1)[\s\S])*\1/g, "''");
  if (/[;&|`$<>]/.test(bare)) return false;
  if (!bins.some((b) => c.startsWith(`${b} `))) return false;
  const at = c.match(/(?:-projectPath|-createProject|--path)[ =]["']?([^"']+?)["']?(?:\s-|$)/i)?.[1]?.trim();
  return !at || at === "." || at.startsWith(folder) || !at.startsWith("/");
};

const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 1000);
const note = (kind, d) => console.log(JSON.stringify({ at: sec(), kind, ...d }).slice(0, 1500));
note("ready", { engine });
const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_RECORD_DIR: join(out, "record"),
    AIDC_VAULT: "memory",
    AIDC_TAILSCALE: "off",
    AIDC_CLAUDE_HOME: join(out, "cchome"),
  },
});
// 台本を止めたら、アプリと社員も終える（残ると、次の通しと同じフォルダで作業を続ける）
for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, () => void app.close().finally(() => process.exit(1)));
try {
  const win = await app.firstWindow();
  const req = async (method, path, body) => {
    const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  await win.getByRole("heading", { name: "AIDC", exact: true }).first().waitFor();
  const st = await req("GET", "/api/settings");
  await req("POST", "/api/settings", { values: { "access.permissionMode": "ask" }, version: st.version });
  const dept = await req("POST", "/api/departments", { name: "開発部", domain: "ゲームの開発" });
  for (const [position, role, handle] of [
    ["manager", "management", "wataru"],
    ["member", "development", "hinata"],
  ])
    await req("POST", "/api/employees", {
      departmentId: dept.id,
      name: `試験 ${handle}`,
      kana: "しけん",
      handle,
      position,
      roleId: `role_${role}`,
      model: "sonnet",
      effort: null,
      skill: "",
      profile: "",
      appearance: generateLook({ gender: "女性" }, newSeed()),
    });
  for (const e of (await req("GET", "/api/org")).employees.filter((x) => ["wataru", "hinata"].includes(x.handle)))
    await req("PATCH", `/api/employees/${e.id}`, {
      capabilities: [...new Set([...e.capabilities, "command"])],
      version: e.version,
    });
  const member = (await req("GET", "/api/org")).employees.find((e) => e.handle === "hinata");
  const p = await req("POST", "/api/projects", {
    ...task,
    folder,
    completionApproval: false,
  });
  await req("PUT", `/api/projects/${p.id}/fence`, { fence: process.env.FENCE ?? "wide" });
  await req("PUT", `/api/projects/${p.id}/trials`, { trials: ["unity"] });
  const put = async (scope, id, rules) => {
    const path = `/api/permission-rules/${scope}?id=${id}`;
    await req("PUT", path, { rules, version: (await req("GET", path)).version });
  };
  // 外で動かす指定はプロジェクトに、許す・確かめるは社員に付ける
  const { commands } = (await req("GET", "/api/command-uses")).find((u) => u.key === engine);
  bins = commands.map((c) => c.replace(/ \*$/, ""));
  await put(
    "project",
    p.id,
    commands.map((pattern) => ({ pattern, action: "mode", outside: true })),
  );
  await put(
    "employee",
    member.id,
    commands.map((pattern) => ({ pattern, action: "ask", outside: false })),
  );
  await req("POST", `/api/projects/${p.id}/request`, {
    departmentId: dept.id,
    version: (await req("GET", `/api/projects/${p.id}`)).version,
  });
  let last = "";
  const confirms = [];
  while (sec() < 1500) {
    await win.waitForTimeout(1000);
    const [pd, inbox, ops] = await Promise.all([
      req("GET", `/api/projects/${p.id}`),
      req("GET", "/api/inbox"),
      req("GET", "/api/op-confirms"),
    ]);
    const now = `${pd.status}/${pd.run?.phase}`;
    if (now !== last) note("state", { now });
    last = now;
    if (pd.status === "completed" || pd.status === "cancelled") break;
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      const allow = safe(c.detail.trim());
      confirms.push(c.detail);
      note("confirm", { allow, detail: c.detail, byRule: c.byRule, unsandboxed: c.unsandboxed });
      await req("POST", `/api/op-confirms/${c.id}/${allow ? "allow-outside" : "answer"}`, {
        version: c.version,
        allow,
        scope: "once",
        comment: allow
          ? ""
          : "この形では許可しません。専用フォルダのプロジェクトに、本体のコマンド1つだけで行ってください",
      });
    }
    for (const r of inbox.filter((x) => x.status === "open")) {
      note("request", { of: r.kind, title: r.title, body: String(r.body ?? "").slice(0, 400) });
      const decision =
        r.kind === "question"
          ? { decision: "answer", comment: "おまかせします。依頼のとおりに最後まで進めてください。" }
          : r.kind === "staffing"
            ? { decision: "proceed" }
            : r.kind === "decision"
              ? { decision: "choose", choice: 0 }
              : { decision: "approve", approvalStepIds: [] };
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
    }
  }
  note("result", {
    seconds: sec(),
    confirms: confirms.length,
    files: readdirSync(folder),
    shots: existsSync(join(folder, "shots")) ? readdirSync(join(folder, "shots")) : [],
    build: ["mac", "ios"].map((d) =>
      existsSync(join(folder, "Build", d)) ? readdirSync(join(folder, "Build", d)) : null,
    ),
    size: execFileSync("du", ["-sh", folder], { encoding: "utf8" }).split("\t")[0],
  });
  for (const f of readdirSync(join(out, "record")).sort()) {
    const used = [];
    let cost;
    for (const l of readFileSync(join(out, "record", f), "utf8")
      .split("\n")
      .filter(Boolean)) {
      const m = JSON.parse(l);
      if (m.type === "result") cost = [Math.round(m.duration_ms / 1000), m.total_cost_usd];
      for (const c of (m.type === "assistant" && m.message.content) || [])
        if (c.type === "tool_use") used.push(c.name === "Bash" ? c.input.command.slice(0, 90) : c.name);
    }
    note("run", { f, cost, used });
  }
} finally {
  await app.close();
}
