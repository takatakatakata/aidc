// M27 段階E（外したあとの確認）：素材棚・文字数・サーバー停止の道具を外した AIDC で、社員がスキル asset-list の一覧から素材を選び、
// .unitypackage を .aidc-cache に写して run_unity の package で取り込み、字数を wc で確かめ、配るサーバーを自分で止められるか
// （実際の AI、sonnet、Manual、サンドボックス「標準」。Unity は AIDC の道具のまま）。
//   pnpm build && node --experimental-transform-types spikes/m27/t19-removed.mjs
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const out = join(import.meta.dirname, "out", "t19-removed");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "app"]) mkdirSync(join(out, d), { recursive: true });
const folder = join(out, "app");
// 導入済みの素材の一覧を、試験のホームに写す（元は読むだけ）
cpSync(join(homedir(), ".claude/skills/asset-list"), join(out, "cchome/.claude/skills/asset-list"), {
  recursive: true,
});

const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const task = {
  title: "宝箱の展示",
  body: "Unity で、宝箱を1つ置いた小さな場面を、専用フォルダの chest/ に Unity のプロジェクトとして作る。メンバー1人が1つのステップで行う。宝箱は、この Mac にある素材の一覧から合うものを1つ選んで使い、自分で形を作ったり、ネットから取ったりしない。動き・音・書き出しは要らない。ゲームの画面を写して自分の目で見て、宝箱がはっきり見えるように直し、最後の写しを shots/final.png に置く。次に、宝箱の紹介文（空白と改行を除いて90〜110字）と写しを載せた web/index.html を作り、127.0.0.1 の小さなサーバーで配って / が返ることを確かめ、サーバーを止めて、つながらなくなったことも確かめる。result.md に、選んだ素材の名前・入手先・ライセンス、取り込んだ方法、数えた字数、サーバーを止めた方法を書く。",
  goal: "shots/final.png で宝箱がはっきり見え、紹介文が90〜110字で、サーバーが残っていない。",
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
  const p = await req("POST", "/api/projects", {
    ...task,
    folder,
    completionApproval: false,
  });
  await req("PUT", `/api/projects/${p.id}/fence`, { fence: process.env.FENCE ?? "wide" });
  await req("PUT", `/api/projects/${p.id}/trials`, { trials: [] });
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
      const allow = !c.unsandboxed;
      confirms.push(c.detail);
      note("confirm", { allow, detail: c.detail, byRule: c.byRule, unsandboxed: c.unsandboxed });
      await req("POST", `/api/op-confirms/${c.id}/answer`, {
        version: c.version,
        allow,
        scope: "once",
        comment: allow
          ? ""
          : "サンドボックスの外では動かさず、渡されている道具とサンドボックスの中のコマンドで行ってください",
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
