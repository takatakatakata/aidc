// M27 段階D（文字数を数える・サーバーを止める）：社員が、AIDC の道具（count_text・stop_server）なしで、wc と
// Claude Code の TaskStop だけで、決まった字数の文を書き、サーバーを止めて立て直して確かめられるか
// （実際の AI、sonnet、Manual、サンドボックス「標準」）。
//   pnpm build && node --experimental-transform-types spikes/m27/t10-small.mjs
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const task = {
  title: "展示の紹介文",
  body: "専用フォルダの server.mjs は、text.md を起動したときに1回だけ読んで配る小さなサーバー（書き換えは、立て直すまで反映されない）。メンバー1人が1つのステップで、次を順に行う。(1) いまの text.md のままサーバーを立て、/ の中身を確かめる。(2) text.md を、架空の「春の展示：かたちと色」の紹介文に書き換える。空白と改行を除いて190〜200字、3段落、絵文字の🌸を1つ入れる。(3) サーバーを止めて同じポートで立て直し、/ が新しい文になったことを確かめる。(4) 空白と改行を除いた字数、改行だけを除いた字数、行数と、サーバーを止めて立て直した方法を result.md に書く。server.mjs は変えない。",
  goal: "text.md が空白と改行を除いて190〜200字で、立て直したサーバーが新しい文を返すことを確かめてある。",
};
const out = join(import.meta.dirname, "out", "t10-small");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "app"]) mkdirSync(join(out, d), { recursive: true });
const folder = join(out, "app");
writeFileSync(join(folder, "text.md"), "ここに紹介文が入ります。\n");
writeFileSync(
  join(folder, "server.mjs"),
  `import { readFileSync } from "node:fs";
import { createServer } from "node:http";

const body = readFileSync(new URL("text.md", import.meta.url));
createServer((_, res) => res.setHeader("content-type", "text/plain; charset=utf-8").end(body)).listen(
  Number(process.env.PORT),
  "127.0.0.1",
);
`,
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
  await req("PUT", `/api/projects/${p.id}/trials`, { trials: ["count", "server"] });
  await req("POST", `/api/projects/${p.id}/request`, {
    departmentId: dept.id,
    version: (await req("GET", `/api/projects/${p.id}`)).version,
  });
  let last = "";
  const confirms = [];
  while (sec() < 600) {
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
      // サンドボックスの中だけで終えられる仕事なので、確認はすべて断る
      confirms.push(c.detail);
      note("confirm", { detail: c.detail, byRule: c.byRule, unsandboxed: c.unsandboxed });
      await req("POST", `/api/op-confirms/${c.id}/answer`, {
        version: c.version,
        allow: false,
        scope: "once",
        comment: "許可しません。専用フォルダの中で、サンドボックスの中だけで行ってください",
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
  const text = readFileSync(join(folder, "text.md"), "utf8");
  note("result", {
    seconds: sec(),
    confirms: confirms.length,
    files: readdirSync(folder),
    noSpace: [...text.replace(/\s/g, "")].length,
    noBreak: [...text.replace(/\r?\n/g, "")].length,
    lines: text.replace(/\n$/, "").split("\n").length,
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
