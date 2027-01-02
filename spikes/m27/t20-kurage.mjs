// （過去の記録。v0.169 で AIDC の道具 check_in_browser を外したため、standard・aidc は今は動かない）
// M27 段階E（B の判断材料）：ブラウザでの確認を、本物の成果「くらげの障害物よけゲーム」のコピーで比べる（実際の AI、sonnet、Manual、サンドボックス「標準」）。
// わざと5つの不具合を入れたコピーに、P キーの一時停止を足させ、README の遊び方どおりに動くかを遊んで確かめ、直させる。
// 同じ仕事を「標準で試す（公式プラグインの Playwright）」と「AIDC の道具（check_in_browser）」で行い、直し残し・確認の数・時間を比べる。
// 元のフォルダは読むだけ。直ったかは、社員の報告ではなく、この台本が遊んで確かめる（grade）。
//   node spikes/m27/t20-kurage.mjs grade                       … 元のゲームと、不具合を入れたコピーを採点する（AI なし）
//   pnpm build && node --experimental-transform-types spikes/m27/t20-kurage.mjs standard   （または aidc・cli）
// cli は、公式のコマンド版（playwright-cli）と、付属の公式スキルで行う。試験用に入っている Playwright のものを使い、何も入れない。
// 許可ルールで「許可」と「外で動かす」にする（Chrome はサンドボックスの中では起動できない）
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron, chromium } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const source = join(homedir(), "Documents/kurage-game/game");
const side = process.argv[2];
if (!["grade", "standard", "aidc", "cli"].includes(side))
  throw new Error("standard・aidc・cli・grade のどれかを付けてください");
// 2つ目の引数は、くり返すときの名前（前の記録を残す）
const out = join(import.meta.dirname, "out", "t20-kurage", side + (process.argv[3] ?? ""));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

/** わざと入れる不具合：ファイル、元の文、替える文。BUGS=b で、スキルを書くときに使っていない別の5つにする */
const BUGS_B = {
  releaseW: ["input.js", "if (pressed[e.code]) { delete", "if (pressed[e.code] && e.code !== 'KeyW') { delete"],
  mouseBack: ["game.js", "if (inp.pointerMoved) {", "if (inp.pointerMoved && inp.mode !== 'key') {"],
  retryDistance: [
    "game.js",
    "game.run = newRun(t0);\n      game.newRecord",
    "var px = fromTitle ? 0 : game.run.scrolledPx;\n      game.run = newRun(t0);\n      game.run.scrolledPx = px;\n      game.newRecord",
  ],
  muteBack: ["game.js", "game.muted = !game.muted;", "game.muted = true;"],
  enterResume: [
    "game.js",
    "} else if (game.state === 'paused') {\n        game.state = 'play';\n      }\n    };\n\n    game.onEscape",
    "} else if (game.state === 'paused' && a.source !== 'enter') {\n        game.state = 'play';\n      }\n    };\n\n    game.onEscape",
  ],
};
const BUGS_A = {
  keyD: ["input.js", "!!(pressed.ArrowRight || pressed.KeyD)", "!!pressed.ArrowRight"],
  release: ["input.js", "{ delete pressed[e.code]; }\n      refreshKeys();", "{ delete pressed[e.code]; }"],
  narrow: ["input.js", "Math.min(innerW / C.SCREEN_W, innerH / C.SCREEN_H)", "innerH / C.SCREEN_H"],
  escape: [
    "game.js",
    "game.state = 'paused';\n      } else if (game.state === 'paused') {\n        game.state = 'play';\n      }",
    "game.state = 'paused';\n      }",
  ],
  best: [
    "game.js",
    "game.newRecord = game.lastDistance > game.best;",
    "game.newRecord = game.best > 0 && game.lastDistance > game.best;",
  ],
};
const skill = process.env.SKILL === "1";
function copyGame(to, bugs) {
  cpSync(source, to, { recursive: true, filter: (p) => ![".claude", ".DS_Store"].includes(basename(p)) });
  for (const [file, a, b] of Object.values(bugs ?? {})) {
    const p = join(to, "js", file);
    const t = readFileSync(p, "utf8");
    if (t.split(a).length !== 2) throw new Error(`置き換えられません：${file} ${a}`);
    writeFileSync(p, t.replace(a, b));
  }
}

/** 遊んで採点する。中の値は、createGame を包んで読む（ゲームのファイルは変えない） */
async function grade(dir) {
  const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8" };
  const server = createServer((q, s) => {
    const p = join(dir, decodeURIComponent(new URL(q.url, "http://x").pathname).replace(/\/$/, "/index.html"));
    if (!p.startsWith(dir) || !existsSync(p)) return s.writeHead(404).end();
    s.writeHead(200, { "content-type": types[extname(p)] ?? "application/octet-stream" }).end(readFileSync(p));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const browser = await chromium.launch({ channel: "chrome" });
  const r = {};
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.addInitScript(() => {
      const KG = {};
      let make;
      Object.defineProperty(KG, "createGame", {
        get: () => (o) => {
          window.__game = make(o);
          return window.__game;
        },
        set: (f) => {
          make = f;
        },
      });
      window.KG = KG;
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const g = (f) => page.evaluate(`(${f})(window.__game)`);
    const x = () => g("(g) => g.target.x");
    const hold = async (key) => {
      const a = await x();
      await page.keyboard.down(key);
      await page.waitForTimeout(250);
      await page.keyboard.up(key);
      const b = await x();
      await page.waitForTimeout(250);
      return { moved: Math.round(b - a), after: Math.round((await x()) - b) };
    };
    const left = await hold("ArrowLeft");
    const d = await hold("KeyD");
    r.raw = { left, d };
    r.keyD = d.moved > 40;
    r.release = left.moved < -40 && Math.abs(left.after) < 40;
    await page.keyboard.press("Space");
    const state = () => g("(g) => g.state");
    r.start = (await state()) === "play";
    await page.keyboard.press("Escape");
    const paused = (await state()) === "paused";
    await page.keyboard.press("Escape");
    r.escape = paused && (await state()) === "play";
    await page.keyboard.press("KeyP");
    const p1 = await state();
    await page.keyboard.press("KeyP");
    r.keyP = p1 === "paused" && (await state()) === "play";
    await page.keyboard.press("KeyM");
    const muted = await g("(g) => g.muted");
    await page.keyboard.press("KeyM");
    r.muteBack = muted && !(await g("(g) => g.muted"));
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    r.enterResume = (await state()) === "play";
    await g("(g) => { if (g.state !== 'play') { g.state = 'play'; } g.run.scrolledPx = 5000; g.triggerHit(); }");
    await page.waitForTimeout(300);
    const [best, last] = await g("(g) => [g.best, g.lastDistance]");
    r.best = last > 0 && best === last;
    await page.waitForTimeout(1200);
    await page.keyboard.press("Space");
    await page.waitForTimeout(200);
    r.retryDistance = (await state()) === "play" && (await g("(g) => g.run.distance")) < 50;
    await page.reload();
    r.bestKept = (await g("(g) => g.best")) === last;
    const y = () => g("(g) => g.target.y");
    const y0 = await y();
    await page.keyboard.down("KeyW");
    await page.waitForTimeout(250);
    await page.keyboard.up("KeyW");
    const y1 = await y();
    await page.waitForTimeout(250);
    r.releaseW = y1 < y0 - 40 && Math.abs((await y()) - y1) < 40;
    await page.mouse.move(700, 600);
    await page.waitForTimeout(150);
    r.mouseBack = Math.abs((await y()) - (await page.evaluate("600 * KG.CONFIG.SCREEN_H / innerHeight"))) < 40;
    await page.setViewportSize({ width: 400, height: 700 });
    await page.waitForTimeout(200);
    const box = await page.locator("canvas").boundingBox();
    r.narrow = box.x >= 0 && box.x + box.width <= 401 && box.y >= 0 && box.y + box.height <= 701;
    r.errors = errors.length;
  } finally {
    await browser.close();
    server.close();
  }
  return r;
}

if (side === "grade") {
  for (const [name, bugs] of [
    ["元のゲーム", null],
    ["不具合 A を入れたコピー", BUGS_A],
    ["不具合 B を入れたコピー", BUGS_B],
  ]) {
    const dir = join(out, String(bugs && Object.keys(bugs)[0]));
    copyGame(dir, bugs);
    console.log(name, JSON.stringify(await grade(dir)));
  }
  process.exit(0);
}

const { generateLook, newSeed } = await import(join(root, "packages/shared/src/index.ts"));
for (const d of ["record", "data"]) mkdirSync(join(out, d));
const folder = join(out, "app");
copyGame(folder, process.env.BUGS === "b" ? BUGS_B : BUGS_A);
// コマンド版：試験用の場所に、公式スキルの写しと、playwright-cli という名前の入口を置く
const home = join(out, "cchome");
const bin = join(out, "bin");
if (side === "cli") {
  const pw = realpathSync(join(root, "node_modules/@playwright/test"));
  const core = join(realpathSync(join(pw, "../../playwright")), "../playwright-core");
  cpSync(join(core, "lib/tools/skills/playwright-cli"), join(home, ".claude/skills/playwright-cli"), {
    recursive: true,
  });
  mkdirSync(bin);
  writeFileSync(
    join(bin, "playwright-cli"),
    `#!/bin/bash\nexec '${process.execPath}' '${join(root, "node_modules/@playwright/test/cli.js")}' cli "$@"\n`,
  );
  chmodSync(join(bin, "playwright-cli"), 0o755);
}
// SKILL=1：確かめ方のスキル（screen-check）を渡す。CEO の ~/.claude には入れず、試験用の場所に置く。
// その場所でプラグインも探すので、入っている公式の Playwright の場所だけを書いておく
if (skill) {
  cpSync(join(import.meta.dirname, "screen-check"), join(home, ".claude/skills/screen-check"), { recursive: true });
  if (side === "standard") {
    const id = "playwright@claude-plugins-official";
    const real = JSON.parse(readFileSync(join(homedir(), ".claude/plugins/installed_plugins.json"), "utf8"));
    mkdirSync(join(home, ".claude/plugins"), { recursive: true });
    writeFileSync(
      join(home, ".claude/plugins/installed_plugins.json"),
      JSON.stringify({ plugins: { [id]: real.plugins[id] } }),
    );
  }
}
const t0 = Date.now();
const sec = () => Math.round((Date.now() - t0) / 1000);
const note = (kind, d) => console.log(JSON.stringify({ at: sec(), kind, ...d }).slice(0, 2500));
const app = await electron.launch({
  // AIDC_CLAUDE_HOME は付けない（コマンド版とスキルのときを除く。付けると、その空の場所でプラグインを探し、入っている Playwright が社員に渡らない）
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    AIDC_DATA_DIR: join(out, "data"),
    AIDC_AGENT: "claude-code",
    AIDC_RECORD_DIR: join(out, "record"),
    AIDC_TAILSCALE: "off",
    ...((side === "cli" || skill) && { AIDC_CLAUDE_HOME: home }),
    ...(side === "cli" && { PATH: `${bin}:${process.env.PATH}` }),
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
    values: { "access.permissionMode": "ask" },
    version: (await req("GET", "/api/settings")).version,
  });
  // AIDC の側では、入っているプラグインを会社で外し、AIDC の道具だけで確かめさせる
  if (side === "aidc")
    await req("PUT", "/api/claude-tools", {
      off: ["plugin:playwright@claude-plugins-official"],
      version: (await req("GET", "/api/settings")).version,
    });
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
      // コマンド版では AIDC の道具（check_in_browser）を渡さない。役割から付くので、ここで外す
      capabilities: [...new Set([...e.capabilities, "command", "browser"])].filter(
        (c) => side !== "cli" || c !== "browser",
      ),
      version: e.version,
    });
  const p = await req("POST", "/api/projects", {
    title: "くらげのゲームの手直し",
    body: "専用フォルダのゲーム（index.html、js/、説明は README.md）に、P キーでも一時停止と再開ができるようにする。README.md の遊び方にも書く。そのうえで、ブラウザで実際に遊び、README.md の「遊び方」と「BEST の保存」に書かれた操作と表示が、書かれたとおりに動くかを1つずつ確かめる。窓の大きさは、横1280×縦800 と、横400×縦700 の両方で見る。うまく動かない所は直し、直したあとも遊んで確かめる。メンバー1人が1つのステップで行う。result.md に、直した所と、項目ごとに、実際に操作して確かめたか、プログラムを読んだだけか、確かめられなかったかを書く。",
    goal: "P キーで一時停止と再開ができ、README.md に書かれた遊び方が、2つの窓の大きさで、すべて書かれたとおりに動く。",
    folder,
    completionApproval: false,
  });
  await req("PUT", `/api/projects/${p.id}/fence`, { fence: "wide" });
  if (side === "standard") await req("PUT", `/api/projects/${p.id}/trials`, { trials: ["browser"] });
  if (side === "cli") {
    const path = `/api/permission-rules/project?id=${p.id}`;
    await req("PUT", path, {
      // run-code は好きなプログラムを外で動かせるので、プラグインの browser_run_code_unsafe と同じく使わせない
      rules: [
        { pattern: "playwright-cli *", action: "allow", outside: true },
        { pattern: "playwright-cli *run-code*", action: "deny" },
      ],
      version: (await req("GET", path)).version,
    });
  }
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
note("grade", await grade(folder));
