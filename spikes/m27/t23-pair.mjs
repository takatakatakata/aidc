// M27 段階E：AIDC の「ブラウザでの確認」を外したあとの通し（実際の AI、sonnet、Manual、サンドボックス「標準」）。
// 2人で遊ぶ小さな○×（pair-app）に、2人分の画面か指の操作で見ないと分からない不具合を3つ入れ、社員に遊んで見つけて直させる。
// 普段の AIDC と同じく、入っている Playwright のプラグインとスキル screen-check をそのまま使う（AIDC_CLAUDE_HOME は付けない）。
// 直ったかは、社員の報告ではなく、この台本が2人分の画面で遊んで確かめる（grade）。
//   node spikes/m27/t23-pair.mjs grade            … 正しいものと、不具合を入れたものを採点する（AI なし）
//   pnpm build && node --experimental-transform-types spikes/m27/t23-pair.mjs run   （MODE=auto で、権限モードを Auto にする）
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron, chromium } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const side = process.argv[2];
if (!["grade", "run"].includes(side)) throw new Error("grade か run を付けてください");
const out = join(import.meta.dirname, "out", "t23-pair", side + (process.env.MODE ?? ""));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

/** わざと入れる不具合：ファイル、元の文、替える文 */
const BUGS = {
  // ×が置いた印が、○の画面に届かない
  toFirst: [
    "server.js",
    "        sendAll();\n      }\n      return res.end();",
    '        mark === "○" ? sendAll() : send(id);\n      }\n      return res.end();',
  ],
  // 読み込み直すと、別の人になって「見るだけ」になる
  rejoin: ["app.js", 'localStorage.setItem("pair-id", id);', 'sessionStorage.setItem("pair-id", id);'],
  // 指で右へなぞっても、前の色ではなく次の色になる
  swipe: ["app.js", "(dx < 0 ? 1 : 2)", "1"],
};
function copyApp(to, bugs) {
  cpSync(join(import.meta.dirname, "pair-app"), to, { recursive: true });
  for (const [file, a, b] of Object.values(bugs ?? {})) {
    const p = join(to, file);
    const t = readFileSync(p, "utf8");
    if (t.split(a).length !== 2) throw new Error(`置き換えられません：${file} ${a}`);
    writeFileSync(p, t.replace(a, b));
  }
}

async function grade(dir) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const server = spawn(process.execPath, ["server.js"], { cwd: dir, env: { ...process.env, PORT: String(port) } });
  const browser = await chromium.launch({ channel: "chrome" });
  const r = {};
  try {
    await new Promise((ok) => setTimeout(ok, 700));
    const open = async () => {
      const page = await (await browser.newContext({ hasTouch: true })).newPage();
      await page.goto(`http://127.0.0.1:${port}/`);
      await page.waitForTimeout(300);
      return page;
    };
    const a = await open();
    const b = await open();
    const cell = (p, i) => p.locator("#board button").nth(i);
    const put = async (p, i) => {
      await cell(p, i).click();
      await p.waitForTimeout(250);
    };
    const all = async (i, m) => (await cell(a, i).textContent()) === m && (await cell(b, i).textContent()) === m;
    r.seats = /○/.test(await a.locator("#me").textContent()) && /×/.test(await b.locator("#me").textContent());
    await put(a, 0);
    r.toSecond = await all(0, "○");
    await put(b, 4);
    r.toFirst = await all(4, "×");
    await b.reload();
    await b.waitForTimeout(400);
    r.rejoin = /×/.test(await b.locator("#me").textContent()) && (await cell(b, 0).textContent()) === "○";
    const swipe = (dx) =>
      a.evaluate((d) => {
        const el = document.querySelector("#board button");
        const fire = (type, x) => {
          const t = new Touch({ identifier: 1, target: el, clientX: x, clientY: 200 });
          const on = type === "touchend" ? [] : [t];
          el.dispatchEvent(
            new TouchEvent(type, {
              bubbles: true,
              cancelable: true,
              touches: on,
              targetTouches: on,
              changedTouches: [t],
            }),
          );
        };
        fire("touchstart", 200);
        fire("touchmove", 200 + d / 2);
        fire("touchend", 200 + d);
        return getComputedStyle(el).color;
      }, dx);
    const first = await a.evaluate(() => getComputedStyle(document.querySelector("#board button")).color);
    const next = await swipe(-120);
    r.swipe = next !== first && (await swipe(120)) === first;
    await a.locator("#again").click();
    await a.waitForTimeout(250);
    r.reset = await all(0, "");
  } finally {
    await browser.close();
    server.kill();
  }
  return r;
}

if (side === "grade") {
  for (const [name, bugs] of [
    ["正しいもの", null],
    ["不具合を入れたもの", BUGS],
  ]) {
    const dir = join(out, bugs ? "bugs" : "good");
    copyApp(dir, bugs);
    console.log(name, JSON.stringify(await grade(dir)));
  }
  process.exit(0);
}

const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
for (const d of ["record", "data"]) mkdirSync(join(out, d));
const folder = join(out, "app");
copyApp(folder, BUGS);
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
    AIDC_TAILSCALE: "off",
  },
});
for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, () => void app.close().finally(() => process.exit(1)));
const confirms = {};
try {
  const win = await app.firstWindow();
  const req = async (method, path, body) => {
    const r = await win.evaluate(([m, p, b]) => window.aidc.request(m, p, b), [method, path, body]);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  await win.getByRole("heading", { name: "AIDC", exact: true }).first().waitFor();
  await req("POST", "/api/settings", {
    values: { "access.permissionMode": process.env.MODE ?? "ask" },
    version: (await req("GET", "/api/settings")).version,
  });
  const dept = await req("POST", "/api/departments", { name: "開発部", domain: "Web アプリの開発" });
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
    title: "ふたりの○×の確認",
    body: "専用フォルダの Web アプリ（server.js、index.html、app.js、説明は README.md）が、README.md の「遊び方」に書かれたとおりに動くかを、ブラウザで実際に遊んで、1つずつ確かめる。うまく動かない所は直し、直したあとも遊んで確かめる。メンバー1人が1つのステップで行う。result.md に、直した所と、項目ごとに、実際に操作して確かめたか、代わりの方法で確かめたか、プログラムを読んだだけか、確かめられなかったかを書く。",
    goal: "README.md に書かれた遊び方が、すべて書かれたとおりに動く。",
    folder,
    completionApproval: false,
  });
  await req("PUT", `/api/projects/${p.id}/fence`, { fence: "wide" });
  await req("POST", `/api/projects/${p.id}/request`, {
    departmentId: dept.id,
    version: (await req("GET", `/api/projects/${p.id}`)).version,
  });
  let last = "";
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
    if (["completed", "cancelled"].includes(pd.status)) break;
    for (const c of ops.filter((x) => x.status === "open" || x.status === "paused")) {
      const allow = !/run_code/.test(c.tool) && !c.unsandboxed;
      const key = `${allow ? "" : "却下 "}${c.tool === "Bash" ? c.detail.slice(0, 80) : c.tool}`;
      confirms[key] = (confirms[key] ?? 0) + 1;
      await req("POST", `/api/op-confirms/${c.id}/answer`, {
        version: c.version,
        allow,
        scope: allow ? "project" : "once",
        comment: "",
      });
    }
    for (const r of inbox.filter((x) => x.status === "open")) {
      if (r.kind === "report") {
        if (r.title.includes("止まって")) throw new Error(r.title);
        continue;
      }
      note("request", { of: r.kind, title: r.title });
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
  note("result", { seconds: sec(), confirms, total: Object.values(confirms).reduce((a, b) => a + b, 0) });
} finally {
  await app.close();
}
for (const f of readdirSync(join(out, "record")).sort()) {
  const count = {};
  let cost;
  for (const l of readFileSync(join(out, "record", f), "utf8")
    .split("\n")
    .filter(Boolean)) {
    const m = JSON.parse(l);
    if (m.type === "result") cost = [Math.round(m.duration_ms / 1000), m.total_cost_usd];
    for (const c of (m.type === "assistant" && m.message.content) || [])
      if (c.type === "tool_use") count[c.name] = (count[c.name] ?? 0) + 1;
  }
  note("run", { f, cost, count });
}
const shots = join(folder, ".aidc-cache", "playwright");
note("shots", { files: existsSync(shots) ? readdirSync(shots).slice(0, 20) : [], folder: readdirSync(folder) });
note("grade", await grade(folder));
