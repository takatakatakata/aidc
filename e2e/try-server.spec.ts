import { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

// サーバーが要るアプリのプレビュー（Q122 (13)）：サーバーも一緒に動かし、2人分の画面で互いの発言が見え、落ちたら示し、残さない

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

/** 部品を使わない小さなチャット。/crash で落ちる */
const SERVER = `
const http = require("node:http"), crypto = require("node:crypto");
const all = new Set();
http.createServer((q, r) => {
  if (q.url === "/crash") { console.error("部屋の一覧を読めません"); process.exit(1); }
  r.setHeader("content-type", "text/html; charset=utf-8");
  r.end(\`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>ひろば</title>
<body style="font:16px sans-serif;padding:16px"><h1>ひろば</h1><p id="log"></p>
<script>
window.before = localStorage.getItem("name"); localStorage.setItem("name", "x");
const ws = new WebSocket("ws://" + location.host + "/ws");
ws.onopen = () => { window.ready = true; };
ws.onmessage = (e) => { log.textContent += e.data + "/"; };
window.say = (t) => ws.send(t);
</script>\`);
}).on("upgrade", (q, s) => {
  s.write("HTTP/1.1 101 Switching Protocols\\r\\nupgrade: websocket\\r\\nconnection: Upgrade\\r\\nsec-websocket-accept: " +
    crypto.createHash("sha1").update(q.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64") + "\\r\\n\\r\\n");
  all.add(s); s.on("close", () => all.delete(s)); s.on("error", () => {});
  s.on("data", (d) => {
    if ((d[0] & 15) !== 1) return;
    const n = d[1] & 127, m = d.subarray(2, 6), t = Buffer.from(d.subarray(6, 6 + n).map((b, i) => b ^ m[i % 4]));
    for (const x of all) x.write(Buffer.concat([Buffer.from([0x81, n]), t]));
  });
}).listen(process.env.PORT, "127.0.0.1");
`;

test("サーバー付きプレビュー：2人分の画面で互いの発言が見え、落ちたら理由を示して部長に送れ、終えると残さない", async () => {
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-srv-"));
  const folder = mkdtempSync(join(tmpdir(), "aidc-e2e-srv-app-"));
  mkdirSync(join(folder, "chat", "node_modules"), { recursive: true });
  writeFileSync(join(folder, "chat", "server.js"), SERVER);
  writeFileSync(
    join(folder, "chat", "package.json"),
    JSON.stringify({ name: "ひろば", scripts: { start: "node server.js" }, dependencies: { ws: "8" } }),
  );
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample", AIDC_VAULT: "memory" },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  /** 動かしているアプリの、開いた順の番号の画面の中で式を動かす */
  const inApp = <T>(n: number, js: string) =>
    app.evaluate(
      ({ webContents }, [i, code]) =>
        webContents
          .getAllWebContents()
          .filter((w) => w.getURL().startsWith("http://127.0.0.1:"))
          .sort((a, b) => a.id - b.id)
          [i]?.executeJavaScript(code),
      [n, js] as const,
    ) as Promise<T>;
  const log = (n: number) => inApp<string>(n, "document.getElementById('log').textContent");
  /** 窓の数（重ねたアプリの表示は数えない） */
  const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  const pid = app.process().pid;
  const left = () => readdirSync(tmpdir()).filter((f) => f.startsWith(`aidc-try-${pid}-`));
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();
    const org = await api<{ departments: { id: string; name: string }[] }>(win, "GET", "/api/org");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "みんなのひろば",
      body: "チャットを作る",
      goal: "話せる",
      folder,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, {
      departmentId: org.departments.find((d) => d.name === "企画部")?.id,
      version: p.version,
    });
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    db.prepare("UPDATE project_runs SET phase = 'completion_review' WHERE project_id = ?").run(p.id);

    await toolbar(win).getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
    await win.getByRole("dialog", { name: "プロジェクト" }).getByRole("button", { name: "みんなのひろば" }).click();
    const sec = win.getByRole("region", { name: "プレビュー" });
    await expect(sec).toContainText("サーバーが要るアプリ");
    await shot(win, "srv-1-detail.png");

    const start = async () => {
      const opened = app.waitForEvent("window", { predicate: (w) => w.url().includes("try=") });
      await sec.getByRole("button", { name: "プレビュー", exact: true }).click();
      const w = await opened;
      await expect.poll(() => inApp(0, "window.ready"), { timeout: 30_000 }).toBe(true);
      return w;
    };
    const one = await start();
    const opened = app.waitForEvent("window", { predicate: (w) => w.url().includes("second=") });
    await one.getByRole("button", { name: "もう1人の画面を開く" }).click();
    const two = await opened;
    await expect.poll(() => inApp(1, "window.ready")).toBe(true);
    await expect(two.getByRole("button", { name: "もう1人の画面を開く" })).toHaveCount(0);

    // 互いの発言が見える。保存したものは相手に見えない
    await inApp(0, "say('A')");
    await expect.poll(() => log(1)).toBe("A/");
    await inApp(1, "say('B')");
    await expect.poll(() => log(0)).toBe("A/B/");
    expect(await inApp(1, "window.before")).toBeNull();
    await shot(one, "srv-2-one.png");
    await shot(two, "srv-3-two.png");
    // 窓は、同じ場所に重ならない
    const at = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .filter((w) => w.getTitle().startsWith("プレビュー"))
        .map((w) => ({ title: w.getTitle(), ...w.getBounds() })),
    );
    expect(at.map((w) => w.title).sort()).toEqual(["プレビュー（2人目）：ひろば", "プレビュー：ひろば"].sort());
    expect(at[0]?.x === at[1]?.x && at[0]?.y === at[1]?.y).toBe(false);

    // もう1人の画面だけを閉じても、動き続ける。開き直すと、保存したものは空から始まる
    await two.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect.poll(() => windows()).toBe(2);
    await inApp(0, "say('C')");
    await expect.poll(() => log(0)).toBe("A/B/C/");
    await one.getByRole("button", { name: "もう1人の画面を開く" }).click();
    await expect.poll(() => inApp(1, "window.ready")).toBe(true);
    expect(await inApp(1, "window.before")).toBeNull();

    // サーバーが落ちると、もう1人の画面は閉じ、理由と出力が出て、部長に送れる
    await inApp(0, "void fetch('/crash').catch(() => {})");
    const down = one.getByRole("main");
    await expect(down.getByRole("alert")).toContainText("途中で動かなくなりました");
    await expect.poll(() => windows()).toBe(2);
    await expect.poll(() => left()).toEqual([]);
    await down.getByText("サーバーの出力", { exact: true }).click();
    await expect(down).toContainText("部屋の一覧を読めません");
    await shot(one, "srv-4-down.png");
    await down.getByRole("button", { name: "部長に送信" }).click();
    await expect(down).toContainText("部長に送信しました");
    const sent = db.prepare("SELECT body FROM messages ORDER BY rowid DESC LIMIT 1").get() as { body: string };
    expect(sent.body).toContain("部屋の一覧を読めません");

    // 窓を閉じても、理由は AIDC の画面に残る。もう一度動かせる
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.getTitle().startsWith("プレビュー"))
        ?.close(),
    );
    await expect(sec.getByRole("alert")).toContainText("途中で動かなくなりました");
    await shot(win, "srv-5-main-down.png");
    const again = await start();
    expect(await log(0)).toBe("");
    await again.getByRole("button", { name: "終了", exact: true }).click();
    await expect.poll(() => windows()).toBe(1);
    await expect.poll(() => left()).toEqual([]);
    db.close();
  } finally {
    await app.close();
  }
});
