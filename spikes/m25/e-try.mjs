// M25 段階E：社員が作ったチャットを、CEO の操作と同じ道（プレビュー → もう1人の画面を開く）で開き、2人分を試す。AIは使わない。
//   pnpm build && node spikes/m25/e-try.mjs spikes/m25/out/e-<時刻>
// 部品の id（name・text・log）は、社員の作ったページのもの。出力：<同じ場所>/try/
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
/** n 番目のアプリの表示の中で動かす。kind：js（式）・text（文字を入れる）・enter・shot */
const inApp = (n, kind, arg) =>
  app.evaluate(
    async ({ webContents }, [i, k, a]) => {
      const w = webContents
        .getAllWebContents()
        .filter((x) => x.getURL().startsWith("http://127.0.0.1:"))
        .sort((x, y) => x.id - y.id)[i];
      if (!w) return undefined;
      if (k === "js") return w.executeJavaScript(a);
      if (k === "text") return w.insertText(a);
      if (k === "shot") return (await w.capturePage()).toPNG().toString("base64");
      w.focus();
      for (const type of ["keyDown", "char", "keyUp"])
        w.sendInputEvent({ type, keyCode: type === "char" ? "\r" : "Enter" });
    },
    [n, kind, arg],
  );
const until = async (what, f, ms = 15_000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await f().catch(() => false)) {
      console.log("できた：", what, `${Date.now() - t}ms`);
      return true;
    }
    await sleep(20);
  }
  console.log("できない：", what);
  return false;
};
const say = async (n, box, text) => {
  await inApp(n, "js", `document.getElementById("${box}").focus()`);
  await inApp(n, "text", text);
  await inApp(n, "enter");
};
const sees = (n, text) => inApp(n, "js", `document.getElementById("log").innerText.includes(${JSON.stringify(text)})`);
const shot = async (n, name) => writeFileSync(join(out, name), Buffer.from((await inApp(n, "shot")) ?? "", "base64"));
try {
  const win = await app.firstWindow();
  await win.getByRole("heading", { name: "AIDC", exact: true }).first().waitFor();
  const req = (m, p, b) => win.evaluate(([a, c, d]) => window.aidc.request(a, c, d), [m, p, b]);
  const { body } = await req("GET", "/api/projects");
  const p = (Array.isArray(body) ? body : body.projects)[0];
  const opened = app.waitForEvent("window", { predicate: (w) => w.url().includes("try=") });
  const t0 = Date.now();
  await req("POST", `/api/projects/${p.id}/try`, { index: 0 });
  const one = await opened;
  await until("1人目の画面が開く", () => inApp(0, "js", "document.readyState === 'complete'"));
  console.log("押してから開くまで", Date.now() - t0, "ms");
  await one.getByRole("button", { name: "もう1人の画面を開く" }).click();
  await until("2人目の画面が開く", () => inApp(1, "js", "document.readyState === 'complete'"));
  await sleep(800);
  await say(0, "name", "さくら");
  await say(1, "name", "たろう");
  await sleep(500);
  await say(0, "text", "こんにちは、さくらです");
  await until("1人目の発言が2人目に出る", () => sees(1, "こんにちは、さくらです"));
  await say(1, "text", "たろうです。届きました");
  await until("2人目の発言が1人目に出る", () => sees(0, "たろうです。届きました"));
  await one.getByRole("button", { name: "再読み込み" }).click();
  await sleep(300);
  await until("読み込み直しても会話が残る", () => sees(0, "たろうです。届きました"));
  await say(0, "text", "戻りました");
  await until("読み込み直したあとも届く", () => sees(1, "戻りました"));
  await say(1, "text", "おかえりなさい");
  await until("読み込み直した側にも届く", () => sees(0, "おかえりなさい"));
  await shot(0, "A.png");
  await shot(1, "B.png");
  await one.getByRole("button", { name: "終了", exact: true }).click();
  await until("終了でウィンドウが閉じる", async () => (await app.windows()).length === 1);
  await until("コピーが残らない", async () => left() === 0);
} finally {
  await app.close();
}
