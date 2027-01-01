// M27 段階D（スマホから開く）：AIDC の社員に「スマホから開けるようにして」と頼んだとき、phone-preview のスキルで
// 住所を作れるか、作業が終わったあとも開けるか（実際の AI、sonnet、Manual、サンドボックス「標準」）。
// アプリは t12-preview でできた掲示板の写しを使う。確認は、起動と中継（tailscale の serve・ip）だけを許す。
//   node --experimental-transform-types spikes/m27/t14-phone-aidc.mjs
import { execFile } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const task = {
  title: "掲示板をスマホから開く",
  body: "専用フォルダの board（ひとこと掲示板）を、CEO が自分のスマホのブラウザから開けるようにする。メンバー1人が1つのステップで行う。スキル phone-preview のとおりに行い、ファイルは変えない。CEO が開くまで、アプリと中継は止めずに残しておく。完了の報告に、開く住所を書く。",
  goal: "CEO が、報告の住所をスマホで押すと掲示板が開く。",
};
const out = join(import.meta.dirname, "out", "t14-phone");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "app"]) mkdirSync(join(out, d), { recursive: true });
const folder = join(out, "app");
const made = join(import.meta.dirname, "out", "t12-preview", "app");
cpSync(join(made, "board"), join(folder, "board"), { recursive: true });
cpSync(join(made, ".claude", "launch.json"), join(folder, ".claude", "launch.json"));
cpSync(join(import.meta.dirname, "phone-preview"), join(out, "cchome", ".claude", "skills", "phone-preview"), {
  recursive: true,
});
const serving = () =>
  new Promise((ok) =>
    execFile(
      "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
      ["serve", "status", "--json"],
      { env: { ...process.env, TAILSCALE_BE_CLI: "1" } },
      (_e, so) => ok([...String(so).matchAll(/"TCPForward":\s*"([^"]+)"/g)].map((m) => m[1]).join(" ")),
    ),
  );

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
  const dept = await req("POST", "/api/departments", { name: "開発部", domain: "展示のサイトの開発" });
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
  for (const e of (await req("GET", "/api/org")).employees.filter((x) => x.handle === "hinata"))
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
  await req("PUT", `/api/projects/${p.id}/trials`, { trials: ["preview"] });
  await req("POST", `/api/projects/${p.id}/request`, {
    departmentId: dept.id,
    version: (await req("GET", `/api/projects/${p.id}`)).version,
  });
  let last = "";
  const confirms = [];
  let relay = "";
  let asked = false; // 進め方を聞かれたら、同じ返事をくり返さずに終える
  while (sec() < 300 && !asked) {
    await win.waitForTimeout(1000);
    const [pd, inbox, ops] = await Promise.all([
      req("GET", `/api/projects/${p.id}`),
      req("GET", "/api/inbox"),
      req("GET", "/api/op-confirms"),
    ]);
    const live = await serving();
    if (live !== relay) note("relay", { live: live || "なし" });
    relay = live;
    const now = `${pd.status}/${pd.run?.phase}`;
    if (now !== last) note("state", { now });
    last = now;
    if (pd.status === "completed" || pd.status === "cancelled") break;
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      const text = JSON.stringify(c.detail);
      const allow = /server\.js|ailscale.*(serve|ip|status)|4310/.test(text) && !/funnel|--bg|reset|--https/.test(text);
      confirms.push({ allow });
      note("confirm", { detail: c.detail, unsandboxed: c.unsandboxed, allow });
      await req("POST", `/api/op-confirms/${c.id}/answer`, {
        version: c.version,
        allow,
        scope: "once",
        comment: allow ? "" : "許可しません。スキルのとおりに行ってください",
      });
    }
    for (const r of inbox.filter((x) => x.status === "open")) {
      note("request", { of: r.kind, title: r.title, body: String(r.body ?? "").slice(0, 400) });
      if (r.kind === "question" || r.kind === "decision") {
        asked = true;
        continue;
      }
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
  await win.waitForTimeout(3000);
  note("result", { seconds: sec(), confirms: confirms.length, relayAfter: (await serving()) || "なし" });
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
