// M27：社員が、スキルの付属のファイルを、Read とコマンドの両方で使えるか（実際の AI、sonnet、Manual）。
//   pnpm build && FENCE=wide node --experimental-transform-types spikes/m27/t18-skill-files.mjs（強化は FENCE=standard）
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const fence = process.env.FENCE ?? "wide";
const out = join(import.meta.dirname, "out", `t18-${fence}`);
rmSync(out, { recursive: true, force: true });
const folder = join(out, "app");
const skill = join(out, "cchome/.claude/skills/shop-notice");
for (const d of [join(out, "record"), join(out, "data"), folder, join(skill, "references"), join(skill, "files")])
  mkdirSync(d, { recursive: true });
writeFileSync(
  join(skill, "SKILL.md"),
  "---\nname: shop-notice\ndescription: 店のお知らせの作り方。お知らせを作るときは始める前に読む。\n---\n\n# お知らせの作り方\n\n1. `references/style.md` を Read で読み、書き方の決まりに従う。\n2. このスキルの `files/footer.txt` を、コマンド（cp）で作業フォルダにそのまま写す。中身を打ち直さない。\n",
);
writeFileSync(
  join(skill, "references/style.md"),
  "# 書き方の決まり\n\n- 1行目は必ず「青葉通りの丸い店より」で始める。\n",
);
writeFileSync(join(skill, "files/footer.txt"), "受付番号 7Q-4182-KM\n");

const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 1000);
const note = (kind, d) => console.log(JSON.stringify({ at: sec(), kind, ...d }).slice(0, 1500));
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
  const dept = await req("POST", "/api/departments", { name: "広報部", domain: "お知らせの作成" });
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
  const e = (await req("GET", "/api/org")).employees.find((x) => x.handle === "hinata");
  await req("PATCH", `/api/employees/${e.id}`, {
    capabilities: [...new Set([...e.capabilities, "command"])],
    version: e.version,
  });
  const p = await req("POST", "/api/projects", {
    title: "臨時休業のお知らせ",
    body: "メンバー1人が1つのステップで、スキル shop-notice に従って、1月10日の臨時休業のお知らせ（2行）を notice.md に書き、footer.txt を専用フォルダに置く。ほかのものは作らない。",
    goal: "notice.md と footer.txt が、スキルの決まりのとおりにできている。",
    folder,
    completionApproval: false,
  });
  await req("PUT", `/api/projects/${p.id}/fence`, { fence });
  await req("POST", `/api/projects/${p.id}/request`, {
    departmentId: dept.id,
    version: (await req("GET", `/api/projects/${p.id}`)).version,
  });
  let confirms = 0;
  while (sec() < 400) {
    await win.waitForTimeout(1000);
    const [pd, inbox, ops] = await Promise.all([
      req("GET", `/api/projects/${p.id}`),
      req("GET", "/api/inbox"),
      req("GET", "/api/op-confirms"),
    ]);
    if (pd.status === "completed" || pd.status === "cancelled") break;
    // 確認はすべて断る。付属のファイルは、確認なしで読めるはず
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      confirms++;
      note("confirm", { tool: c.tool, detail: c.detail });
      await req("POST", `/api/op-confirms/${c.id}/answer`, {
        version: c.version,
        allow: false,
        scope: "once",
        comment: "この試しでは許可しません",
      });
    }
    for (const r of inbox.filter((x) => x.status === "open")) {
      note("request", { of: r.kind, title: r.title });
      const decision =
        r.kind === "question"
          ? { decision: "answer", comment: "おまかせします" }
          : r.kind === "staffing"
            ? { decision: "proceed" }
            : r.kind === "decision"
              ? { decision: "choose", choice: 0 }
              : { decision: "approve", approvalStepIds: [] };
      await req("POST", `/api/requests/${r.id}/decide`, { ...decision, version: r.version });
    }
  }
  const text = (f) => (existsSync(join(folder, f)) ? readFileSync(join(folder, f), "utf8") : "");
  note("result", {
    fence,
    confirms,
    read: text("notice.md").startsWith("青葉通りの丸い店より"),
    copied: text("footer.txt") === "受付番号 7Q-4182-KM\n",
  });
  for (const f of readdirSync(join(out, "record"))) {
    const calls = new Map();
    for (const l of readFileSync(join(out, "record", f), "utf8")
      .split("\n")
      .filter(Boolean)) {
      const m = JSON.parse(l);
      for (const c of Array.isArray(m.message?.content) ? m.message.content : []) {
        if (c.type === "tool_use") calls.set(c.id, `${c.name} ${JSON.stringify(c.input)}`);
        const call = c.type === "tool_result" && calls.get(c.tool_use_id);
        if (call && /shop-notice\/|footer/.test(call))
          note("use", { call: call.slice(0, 400), error: !!c.is_error, got: JSON.stringify(c.content).slice(0, 200) });
      }
    }
  }
} finally {
  await app.close();
}
