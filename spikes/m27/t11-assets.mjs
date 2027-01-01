// M27 段階D（素材棚）：素材の一覧を普通のスキル（asset-list）にして、AIDC の素材棚と use_asset・run_unity なしで、
// 社員が素材を選び、本体のコマンドで取り込んで使えるか（実際の AI、sonnet、Manual、サンドボックス「標準」）。
// 一覧は、普段の AIDC の素材棚の登録を読んで作る（読むだけ）。この Mac の場所が入るため、Git に含めない out/ に置く。
//   node --experimental-transform-types spikes/m27/t11-assets.mjs list   … 一覧だけを作る
//   pnpm build && node --experimental-transform-types spikes/m27/t11-assets.mjs
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = join(import.meta.dirname, "..", "..");
const out = join(import.meta.dirname, "out", "t11-assets");
// 一覧だけを作るときは、前の通しの結果を残す
if (process.argv[2] !== "list") rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "app"]) mkdirSync(join(out, d), { recursive: true });
const folder = join(out, "app");

// ── 素材の一覧のスキル ──
const skill = join(out, "cchome", ".claude", "skills", "asset-list");
mkdirSync(skill, { recursive: true });
copyFileSync(join(import.meta.dirname, "asset-list", "SKILL.md"), join(skill, "SKILL.md"));
const shelf = new DatabaseSync(join(homedir(), "Library/Application Support/@aidc/desktop/aidc.sqlite"), {
  readOnly: true,
});
const rows = shelf.prepare("SELECT name, kind, path, source, license, memo, size FROM assets ORDER BY name").all();
shelf.close();
const store = join(homedir(), "Library/Unity/Asset Store-5.x");
// 分類は、Unity のダウンロード先のフォルダの名前（例：3D ModelsPropsWeapons）を読みやすく分ける
const kindOf = (r) =>
  r.path.startsWith(`${store}/`)
    ? r.path
        .slice(store.length + 1)
        .split("/")[1]
        .replace(/([a-z])([A-Z])/g, "$1 / $2")
    : "フォルダ";
const groups = Map.groupBy(rows, kindOf);
const mb = (n) => `${Math.max(0.1, n / 1e6).toFixed(n < 1e7 ? 1 : 0)}MB`;
writeFileSync(
  join(skill, "assets.md"),
  [
    "# 素材の一覧",
    "",
    ...[...groups]
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([k, list]) => [
        `## ${k}`,
        "",
        "| 名前 | 用途のメモ | 大きさ | 入手先 | ライセンス | 場所 |",
        "|---|---|---|---|---|---|",
        ...list.map(
          (r) =>
            `| ${r.name} | ${r.memo || "未記入"} | ${mb(r.size)} | ${r.source || "未記入"} | ${r.license || "未記入"} | \`${r.path}\` |`,
        ),
        "",
      ]),
  ].join("\n"),
);
console.log(
  JSON.stringify({
    kind: "list",
    assets: rows.length,
    groups: groups.size,
    missing: rows.filter((r) => !existsSync(r.path)).length,
  }),
);
if (process.argv[2] === "list") process.exit(0);

const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const task = {
  title: "冒険の道具展",
  body: "Unity で、小さな展示の場面を1つ、専用フォルダそのものを Unity のプロジェクトにして作る。メンバー1人が1つのステップで行う。台の上に、宝箱1つと、形の違う剣3本を並べ、画面の上に題名「冒険の道具展」を、丸みのある日本語の書体で出す。宝箱・剣・書体は、この Mac にある素材から合うものを選んで使い、自分で形を作ったり、ネットから取ったりしない。見本の場面など使わないものはプロジェクトに残さない。動き・音・書き出しは要らない。画面を写して自分の目で見て、見た目の問題（ピンク色、埋まり、見切れ、暗すぎなど）を直し、最後の写しを shots/final.png に置く。選んだ理由と確かめたことを result.md に、使った素材の名前・入手先・ライセンスを CREDITS.md に書く。",
  goal: "shots/final.png で、宝箱1つと剣3本と題名がはっきり見え、どの素材を使ったかが CREDITS.md で分かる。",
};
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
note("ready", {});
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
  const { commands } = (await req("GET", "/api/command-uses")).find((u) => u.key === "unity");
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
  while (sec() < 1200) {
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
  note("result", { seconds: sec(), confirms: confirms.length, files: readdirSync(folder) });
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
