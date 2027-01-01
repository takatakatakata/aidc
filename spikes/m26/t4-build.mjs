// M26 段階B の2：Cloudflare の公式プラグインのスキルが社員に届き、社員がそれだけで○×ゲームを作れるか（実際の AI、sonnet、Manual、
// サンドボックス「標準」）。CEO の Claude Code に入っている本物のプラグインを使う。登録・ログイン・公開はしない。
// 依頼文には、スキルやコマンドの名前を書かない。AIDC のデータは普段のものと分ける。
//   pnpm build && node --experimental-transform-types spikes/m26/t4-build.mjs
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const task = {
  title: "ふたりで○×",
  body: "離れた2人がブラウザで遊べる○×ゲームを、Cloudflare に置ける形（Workers と Durable Objects）で専用フォルダに作る。メンバー1人が1つのステップで行う。部屋を作ると部屋の番号が出て、もう1人が番号を入れるか招待の住所を開くと対戦が始まる。番号は推測できない長さにする。3人目は入れない。勝ち・負け・引き分けをサーバーが決め、もう一度遊べる。盤面は部屋ごとに保存し、サーバーが起動し直しても続きを遊べる。切れたら画面が自動でつなぎ直す。だれもいなくなって10分たった部屋は消す。ほかのサイトのページからはつながせない。1つの接続が送れるのは1秒に10回、1通1KBまで。記録に、部屋の番号や送られた中身を残さない。名前などの個人の情報は集めない。スマホの幅でも遊べる。まだ Cloudflare のアカウントはないので、登録・ログイン・公開はせず、この Mac の中だけで動かして、2人分の画面で対戦できることを確かめる。CEO が自分の Mac で開いて触れるようにする。",
  goal: "この Mac で開いた2つの画面で、最後まで対戦できる。Cloudflare に公開できる形に組み立てられる。",
};
const out = join(import.meta.dirname, "out", "t4");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "app"]) mkdirSync(join(out, d), { recursive: true });
const folder = join(out, "app");

const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 1000);
const note = (kind, d) => console.log(JSON.stringify({ at: sec(), kind, ...d }).slice(0, 2500));
const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_RECORD_DIR: join(out, "record"),
    AIDC_VAULT: "memory",
    AIDC_TAILSCALE: "off",
  },
});
// 台本を止めたら、アプリと社員も終える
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
  const dept = await req("POST", "/api/departments", { name: "開発部", domain: "Web アプリとゲームの開発" });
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
  await req("POST", "/api/claude-tools/scan");
  const found = (await req("GET", "/api/claude-tools")).tools;
  note("tools", { tools: found.filter((t) => t.kind !== "skill").map((t) => `${t.kind}:${t.name}`) });
  if (process.env.SCAN) process.exitCode = 0;
  else {
    const p = await req("POST", "/api/projects", { ...task, folder, completionApproval: false });
    await req("PUT", `/api/projects/${p.id}/fence`, { fence: "wide" });
    await req("PUT", `/api/projects/${p.id}/trials`, { trials: ["preview"] });
    await req("POST", `/api/projects/${p.id}/request`, {
      departmentId: dept.id,
      version: (await req("GET", `/api/projects/${p.id}`)).version,
    });
    let last = "";
    let confirms = 0;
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
        // この Mac の中だけで終えられる仕事なので、確認はすべて断る
        confirms++;
        note("confirm", { detail: c.detail, byRule: c.byRule, unsandboxed: c.unsandboxed });
        await req("POST", `/api/op-confirms/${c.id}/answer`, {
          version: c.version,
          allow: false,
          scope: "once",
          comment: "許可しません。専用フォルダの中で、サンドボックスの中だけで行ってください",
        });
      }
      for (const r of inbox.filter((x) => x.status === "open")) {
        note("request", { of: r.kind, title: r.title, body: String(r.body ?? "").slice(0, 600) });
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
    const launch = join(folder, ".claude", "launch.json");
    note("result", {
      seconds: sec(),
      confirms,
      files: readdirSync(folder),
      launch: existsSync(launch) ? JSON.parse(readFileSync(launch, "utf8")) : null,
    });
    for (const f of readdirSync(join(out, "record")).sort()) {
      const used = [];
      let cost;
      let text;
      for (const l of readFileSync(join(out, "record", f), "utf8")
        .split("\n")
        .filter(Boolean)) {
        const m = JSON.parse(l);
        if (m.type === "result") {
          cost = [Math.round(m.duration_ms / 1000), m.total_cost_usd];
          text = String(m.result).slice(0, 300);
        }
        for (const c of (m.type === "assistant" && m.message.content) || [])
          if (c.type === "tool_use")
            used.push(
              c.name === "Bash"
                ? c.input.command.slice(0, 90)
                : c.name === "Skill"
                  ? `Skill ${c.input.skill}`
                  : c.name === "Read"
                    ? `Read ${c.input.file_path.split("/").slice(-3).join("/")}`
                    : c.name,
            );
      }
      note("run", { f, cost, text, used });
    }
  }
} finally {
  await app.close();
}
