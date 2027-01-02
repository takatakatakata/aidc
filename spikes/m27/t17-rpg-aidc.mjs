// M27 段階E（B の通し）：AIDC の社員が、普通のスキル（unity-game・asset-list）と標準のコマンドだけで、本物の RPG のコピーに
// 素材を足し、iPhone・iPad 向けに書き出し、CEO の iPad に入れて確かめられるか（実際の AI、sonnet、Manual、サンドボックス「標準」）。
// CEO の承認を得た iPad と試験アプリだけに許す。コピーは、もとの RPG から cp -c で作って out/t17-rpg/app に置いておく。
//   pnpm build && node --experimental-transform-types spikes/m27/t17-rpg-aidc.mjs
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
const task = {
  title: "宝箱の飾りと iPad での確かめ",
  body: `専用フォルダは、Unity のゲーム「ファンタジー3DアクションRPG」のプロジェクト（試し用のコピー）。メンバー1人が1つのステップで、次を最後まで行う。
1. 手元の素材（スキル asset-list）から、このプロジェクトにまだ入っていない宝箱の素材を1つ選んで取り込み、フィールドの門を出てすぐの道のわき（起動の引数 --aidcStart Field:gate で始めたとき、画面に見える所）に1つ置く。飾りなので、開ける仕掛けは要らない。主人公の通り道はふさがない。
2. スキル unity-game の手順で iPhone・iPad 向けに書き出して組み立て、iPad mini（A17 Pro）に入れて動かす。識別子は local.example.rpgtry3、アプリの表示名は「RPG試し3」にする。使う端末はこの1台だけで、ほかのアプリには触れない。
3. 実機で、置いた宝箱が見える画面を1枚写して got/chest.png に持ち帰り、Read で見る。大きさ・向き・色（ピンクになっていないか）・地面への置き方がおかしければ直す。
4. 実機で、門の場所の fps を1回測る（写しながらの起動とは分ける）。このゲームには、確かめ用の起動の引数がある（README.md）。セーブは書かない引数を付ける。
5. result.md に、選んだ素材とライセンス、変えたファイル、実機での結果（機種、fps の最低と平均）、確かめていないことを短く書く。
README.md にある run_unity・capture_game・check_on_device の説明は、ここでは当てはまらない。アプリは消さずに残す。docs/ は長いので、要る所だけ探して読む。`,
  goal: "got/chest.png に、iPad で動いた、道のわきの宝箱が自然な大きさと色で写っている。result.md に実機の fps がある。",
};
const out = join(import.meta.dirname, "out", "t17-rpg");
const folder = join(out, "app");
if (!existsSync(join(folder, "Assets"))) throw new Error("先に RPG のコピーを置いてください");
for (const d of ["record", "data", "cchome"]) rmSync(join(out, d), { recursive: true, force: true });
for (const d of ["record", "data"]) mkdirSync(join(out, d), { recursive: true });
for (const s of ["unity-game", "asset-list"])
  cpSync(join(homedir(), ".claude/skills", s), join(out, "cchome/.claude/skills", s), { recursive: true });
// 書き出し・組み立て・入れる・起動・持ち帰る操作だけを許す（試験アプリと、作業フォルダの中だけ）
const safe = (c) =>
  !/uninstall|reboot|\bmanage\b|allowProvisioning|copy to|\brm\b|sudo|curl|aidc\.app|local\.example\.rpgtry2?\b/.test(
    c,
  ) && /Unity\.app\/Contents\/MacOS\/Unity["']? |\bxcodebuild |\bxcrun devicectl |^security find-/.test(c);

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
  await req("PUT", `/api/projects/${p.id}/trials`, { trials: ["unity", "device"] });
  const put = async (scope, id, rules) => {
    const path = `/api/permission-rules/${scope}?id=${id}`;
    await req("PUT", path, { rules, version: (await req("GET", path)).version });
  };
  const member = (await req("GET", "/api/org")).employees.find((e) => e.handle === "hinata");
  const commands = (await req("GET", "/api/command-uses"))
    .filter((u) => u.key === "device" || u.key === "unity")
    .flatMap((u) => u.commands);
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
  let asked = false; // 進め方を聞かれたら、同じ返事をくり返さずに終える
  while (sec() < 2400 && !asked) {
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
        comment: allow ? "" : "この形では許可しません。案内のコマンド1つだけで行ってください",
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
  note("result", { seconds: sec(), confirms: confirms.length, png: existsSync(join(folder, "got", "chest.png")) });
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
