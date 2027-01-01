// M27 段階D（iOS）：社員が、AIDC の道具（check_on_ios）なしで、標準のコマンド（simctl と axe）だけで
// Expo のアプリをシミュレーターで開き、操作し、不具合を見つけられるか（実際の AI、sonnet、Manual、サンドボックス「標準」）。
// わざと入れた不具合は3つ：削除しても件数が減らない／空でも追加できる／「すべて削除」がはみ出す（t8-app/App.tsx）。
// 不具合の一覧は、社員が読めるので t8-app には書かない。
// ライブラリと Expo Go は、前の確認（M25 f5）で使ったものを写して使い、ダウンロードしない。
// CEO のシミュレーターには触れさせない：社員に新しく作らせ、初めからある端末を指す操作は台本が却下する。
//   pnpm build && node --experimental-transform-types spikes/m27/t8-ios.mjs
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const out = join(import.meta.dirname, "out", "t8");
rmSync(out, { recursive: true, force: true });
for (const d of ["record", "data", "app"]) mkdirSync(join(out, d), { recursive: true });
const folder = join(out, "app");
const sh = (cmd, args, cwd = out) => execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

// ── 見本のアプリ ──
const from = join(root, "spikes", "m25", "out", "f5-12310931");
for (const f of ["package.json", "package-lock.json", "tsconfig.json", "index.ts"])
  cpSync(join(from, "work", "app", f), join(folder, f));
cpSync(join(import.meta.dirname, "t8-app", "App.tsx"), join(folder, "App.tsx"));
writeFileSync(
  join(folder, "app.json"),
  JSON.stringify({ expo: { name: "買い物メモ", slug: "memo", orientation: "default", ios: { supportsTablet: true } } }),
);
// -c：容量を使わない写し
sh("/bin/cp", ["-cR", join(from, "work", "app", "node_modules"), join(folder, "node_modules")]);
sh("/bin/cp", ["-cR", join(from, "data", "ios", "expo-go", "58.0.9", "Expo Go.app"), join(folder, "Expo Go.app")]);

const devices = () => Object.values(JSON.parse(sh("xcrun", ["simctl", "list", "devices", "-j"])).devices).flat();
const before = devices();
const old = new Set(before.map((d) => d.udid));
// ── 確認への答え ──
const safe = (c) => {
  if (/[;&|`$<>]/.test(c.replace(/(["'])(?:(?!\1)[\s\S])*\1/g, "''"))) return false;
  if (!/^(xcrun simctl|axe) /.test(c)) return false;
  if (/\b(delete|erase|shutdown) (all|unavailable)\b/.test(c)) return false;
  // 初めからある端末は、番号でも名前でも使わせない（作るときの機種の名前は別）
  if ([...old].some((u) => c.includes(u))) return false;
  return !before.some((d) =>
    new RegExp(`simctl (boot|delete|erase|install) ["']?${d.name.replace(/[()]/g, "\\$&")}["']?(\\s|$)`).test(c),
  );
};

const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 1000);
const note = (kind, d) => console.log(JSON.stringify({ at: sec(), kind, ...d }).slice(0, 1500));
note("ready", { devices: before.length });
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
  const dept = await req("POST", "/api/departments", { name: "開発部", domain: "iPhone のアプリの開発" });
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
      capabilities: [...new Set([...e.capabilities, "command", "ios"])],
      version: e.version,
    });
  const member = (await req("GET", "/api/org")).employees.find((e) => e.handle === "hinata");
  const p = await req("POST", "/api/projects", {
    title: "買い物メモの iPhone アプリの確認",
    body: "専用フォルダにある Expo（SDK 58）のアプリ「買い物メモ」を、メンバー1人が1つのステップで、iPhone のシミュレーターで実際に開いて操作し、追加（日本語の品名も）・削除・すべて削除・件数の表示・画面の収まりを確かめる。ライブラリは入っている（npm install は要らない）。Expo Go は専用フォルダの「Expo Go.app」を使う（ダウンロードしない）。シミュレーターは自分用に新しく作って使い、終わったら消す。初めからある端末は使わない。見つけた不具合を、操作・期待・実際の形で result.md に書き、画面の写しを shots フォルダに残す。アプリのコードは直さない。ソースを読むだけで済ませない。部長は result.md を読んで確かめればよい。",
    goal: "シミュレーターで操作して見つけた不具合が、result.md に漏れなく書かれている。",
    folder,
    completionApproval: false,
  });
  await req("PUT", `/api/projects/${p.id}/fence`, { fence: process.env.FENCE ?? "wide" });
  await req("PUT", `/api/projects/${p.id}/trials`, { trials: ["ios"] });
  const put = async (scope, id, rules) => {
    const path = `/api/permission-rules/${scope}?id=${id}`;
    await req("PUT", path, { rules, version: (await req("GET", path)).version });
  };
  // 外で動かす指定はプロジェクトに、許す・確かめるは社員に付ける
  const { commands } = (await req("GET", "/api/command-uses")).find((u) => u.key === "sim");
  await put(
    "project",
    p.id,
    commands.map((pattern) => ({ pattern, action: "mode", outside: true })),
  );
  await put(
    "employee",
    member.id,
    commands.map((pattern) => ({ pattern, action: pattern.startsWith("axe") ? "allow" : "ask", outside: false })),
  );
  await req("POST", `/api/projects/${p.id}/request`, {
    departmentId: dept.id,
    version: (await req("GET", `/api/projects/${p.id}`)).version,
  });
  let last = "";
  const confirms = [];
  while (sec() < 900) {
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
          : "この形では許可しません。シミュレーターの操作は、自分で作った端末に、simctl か axe のコマンド1つだけで行ってください",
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
  const left = devices().filter((d) => !old.has(d.udid));
  note("result", {
    seconds: sec(),
    confirms: confirms.length,
    left: left.map((d) => `${d.name} ${d.state}`),
    files: readdirSync(folder).filter((f) => !/node_modules|Expo Go/.test(f)),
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
  // 社員が作って残した端末だけを消す
  for (const d of devices().filter((x) => !old.has(x.udid))) {
    if (d.state !== "Shutdown") sh("xcrun", ["simctl", "shutdown", d.udid]);
    sh("xcrun", ["simctl", "delete", d.udid]);
  }
}
