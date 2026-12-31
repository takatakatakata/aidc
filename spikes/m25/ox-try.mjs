// M25 段階E：社員が作った○×ゲームを、CEO の操作と同じ道（プレビュー → もう1人の画面を開く）で開いて対戦する。AIは使わない。
//   pnpm build && node spikes/m25/ox-try.mjs spikes/m25/out/ox-<時刻>
// 部品の名前（.cell・#status・#note・#again）は、社員の作ったページのもの。出力：<同じ場所>/try/
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = join(import.meta.dirname, "..", "..");
const { _electron: electron } = await import(join(root, "node_modules/@playwright/test/index.mjs"));
const from = resolve(process.argv[2]);
const out = join(from, "try");
mkdirSync(out, { recursive: true });
const app = await electron.launch({
  args: [join(root, "apps", "desktop")],
  env: {
    ...process.env,
    AIDC_DATA_DIR: join(from, "data"),
    AIDC_AGENT: "replay",
    AIDC_VAULT: "memory",
    AIDC_TAILSCALE: "off",
  },
});
const pid = app.process().pid;
const left = () => readdirSync(tmpdir()).filter((f) => f.startsWith(`aidc-try-${pid}-`)).length;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** n 番目のアプリの表示の中で動かす。kind：js（式）・click（本物の押す操作。a は [x, y]）・shot */
const inApp = (n, kind, arg) =>
  app.evaluate(
    async ({ webContents }, [i, k, a]) => {
      const w = webContents
        .getAllWebContents()
        .filter((x) => x.getURL().startsWith("http://127.0.0.1:"))
        .sort((x, y) => x.id - y.id)[i];
      if (!w) return undefined;
      if (k === "js") return w.executeJavaScript(a);
      if (k === "shot") return (await w.capturePage()).toPNG().toString("base64");
      for (const type of ["mouseDown", "mouseUp"])
        w.sendInputEvent({ type, x: Math.round(a[0]), y: Math.round(a[1]), button: "left", clickCount: 1 });
    },
    [n, kind, arg],
  );
let failed = 0;
const until = async (what, f, ms = 10_000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await f().catch(() => false)) {
      console.log("できた：", what, `${Date.now() - t}ms`);
      return;
    }
    await sleep(20);
  }
  failed++;
  console.log("できない：", what);
};
const press = async (n, q, i = 0) => {
  const at = `(() => { const r = document.querySelectorAll("${q}")[${i}].getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`;
  await inApp(n, "click", await inApp(n, "js", at));
};
const text = (n, id) => inApp(n, "js", `document.getElementById("${id}").textContent`);
const board = (n) => inApp(n, "js", "game.board.map((x) => x ?? '-').join('')");
const shows = (n, want) => async () => (await board(n)) === want;
const says = (n, want) => async () => (await text(n, "status")) === want;
const shot = async (n, name) => writeFileSync(join(out, name), Buffer.from((await inApp(n, "shot")) ?? "", "base64"));
/** 交互に置き、置くたびに相手の画面に出るのを待つ */
const play = async (moves) => {
  const b = Array(9).fill("-");
  for (const [k, i] of moves.entries()) {
    const n = k % 2;
    b[i] = n ? "X" : "O";
    await press(n, ".cell", i);
    await until(`${n ? "×" : "○"}が${i + 1}番に置くと相手に出る`, shows(1 - n, b.join("")));
  }
};
try {
  const win = await app.firstWindow();
  await win.getByRole("heading", { name: "AIDC", exact: true }).first().waitFor();
  const req = (m, p, b) => win.evaluate(([a, c, d]) => window.aidc.request(a, c, d), [m, p, b]);
  const { body } = await req("GET", "/api/projects");
  const p = (Array.isArray(body) ? body : body.projects)[0];
  const opened = app.waitForEvent("window", { predicate: (w) => w.url().includes("try=") });
  await req("POST", `/api/projects/${p.id}/try`, { index: 0 });
  const one = await opened;
  await until("1人のときは相手を待つ", says(0, "相手を待っています"));
  await one.getByRole("button", { name: "もう1人の画面を開く" }).click();
  await until("2人そろうと始まる", says(0, "あなたの番"));
  await until("2人目は相手の番", says(1, "相手の番"));
  await press(1, ".cell", 4);
  await sleep(300);
  await until("相手の番には置けない", shows(0, "---------"));
  await play([0, 4, 1]);
  await one.getByRole("button", { name: "再読み込み" }).click();
  await sleep(500);
  await until("読み込み直しても続きに戻る", shows(0, "OO--X----"));
  await until("戻ったあと、2人目の番のまま", says(1, "あなたの番"));
  await inApp(1, "js", "ws.close(); 1");
  await until("通信が切れると、つなぎ直しを知らせる", async () => (await text(1, "note")) === "つなぎ直しています");
  await until("自分でつなぎ直す", async () => (await text(1, "note")) === "");
  await press(1, ".cell", 5);
  await until("切れて戻ったあとに置いた印が相手に出る", shows(0, "OO--XX---"));
  await press(0, ".cell", 2);
  await until("○の画面に勝ち", says(0, "あなたの勝ち"));
  await until("×の画面に負け", says(1, "あなたの負け"));
  await shot(0, "A-win.png");
  await shot(1, "B-lose.png");
  await press(1, "#again");
  await until("もう一度遊べる", shows(0, "---------"));
  await play([0, 1, 2, 4, 3, 5, 7, 6, 8]);
  await until("○の画面に引き分け", says(0, "引き分け"));
  await until("×の画面に引き分け", says(1, "引き分け"));
  const second = app.windows().find((w) => w.url().includes("second="));
  await second?.getByRole("button", { name: "閉じる" }).click();
  await until("2人目を閉じると、相手の接続を待つ", async () => (await text(0, "note")) === "相手の接続を待っています");
  await one.getByRole("button", { name: "もう1人の画面を開く" }).click();
  await sleep(1500);
  console.log("2人目をすぐ開き直すと：", await text(1, "status"), "／", await text(1, "note"));
  await one.getByRole("button", { name: "終了", exact: true }).click();
  await until("終了でウィンドウが閉じる", async () => app.windows().length === 1);
  await until("コピーが残らない", async () => left() === 0);
} finally {
  await app.close();
}
console.log(failed ? `できなかったもの ${failed}件` : "すべてできた");
