import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

// プレビュー（Q122）：社員の作ったアプリを分けた窓で動かし、外へ出さず、気づいたことを部長に送り、終えると残さない

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

test("プレビュー：分けた窓で開き、外へ出さず、部長に送り、終えると残さない", async () => {
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-try-"));
  const folder = mkdtempSync(join(tmpdir(), "aidc-e2e-try-game-"));
  const hits: string[] = [];
  const outside = createServer((q, r) => {
    hits.push(String(q.url));
    r.setHeader("access-control-allow-origin", "*");
    r.end("x");
  });
  await new Promise<void>((ok) => outside.listen(0, "127.0.0.1", ok));
  const out = `http://127.0.0.1:${(outside.address() as AddressInfo).port}`;
  mkdirSync(join(folder, "game"));
  writeFileSync(
    join(folder, "game", "index.html"),
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>くらげの冒険</title>
<body style="margin:0;background:#dfe9f5"><h1>くらげの冒険</h1><img src="${out}/img">
<script>
const R = { bridge: typeof window.aidc, require: typeof require, before: localStorage.getItem("best") };
localStorage.setItem("best", "42");
document.title = "AIDC 設定";
addEventListener("beforeunload", (e) => e.preventDefault());
(async () => {
  R.fetch = await fetch("${out}/fetch").then(() => "ok", () => "止められた");
  R.popup = window.open("${out}/popup") ? "開いた" : "止められた";
  const t = (p) => Promise.race([p, new Promise((ok) => setTimeout(() => ok("返事なし"), 4000))]);
  R.geo = await t(new Promise((ok) => navigator.geolocation.getCurrentPosition(() => ok("ok"), (e) => ok("断られた" + e.code))));
  R.mic = await t(navigator.mediaDevices.getUserMedia({ audio: true }).then(() => "ok", (e) => e.name));
  R.note = await t(Notification.requestPermission());
  R.done = true;
})();
window.R = R;
</script>`,
  );
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample", AIDC_VAULT: "memory" },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  /** 動かしているアプリの中で式を動かす */
  const inApp = <T>(js: string) =>
    app.evaluate(
      ({ webContents }, code) =>
        webContents
          .getAllWebContents()
          .find((w) => w.getURL().startsWith("http://127.0.0.1:"))
          ?.executeJavaScript(code),
      js,
    ) as Promise<T>;
  /** 残っている写し */
  const pid = app.process().pid;
  const left = () => readdirSync(tmpdir()).filter((f) => f.startsWith(`aidc-try-${pid}-`));
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("heading", { name: "AIDC" })).toBeVisible();
    const org = await api<{ departments: { id: string; name: string }[] }>(win, "GET", "/api/org");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "くらげのゲーム",
      body: "ゲームを作る",
      goal: "遊べる",
      folder,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, {
      departmentId: org.departments.find((d) => d.name === "企画部")?.id,
      version: p.version,
    });
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    const phase = (run: string, status: string) => {
      db.prepare("UPDATE project_runs SET phase = ? WHERE project_id = ?").run(run, p.id);
      db.prepare("UPDATE projects SET status = ? WHERE id = ?").run(status, p.id);
    };
    phase("completion_review", "requested");

    await toolbar(win).getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
    await win.getByRole("dialog", { name: "プロジェクト" }).getByRole("button", { name: "くらげのゲーム" }).click();
    const sec = win.getByRole("region", { name: "プレビュー" });
    await expect(sec).toContainText("くらげの冒険");
    await shot(win, "try-1-detail.png");

    const opened = app.waitForEvent("window", { predicate: (w) => w.url().includes("try=") });
    await sec.getByRole("button", { name: "プレビュー", exact: true }).click();
    const tw = await opened;
    await expect(sec).toContainText("別のウィンドウで動かしています");
    await expect.poll(() => inApp<boolean>("window.R && window.R.done"), { timeout: 20_000 }).toBe(true);
    const r = await inApp<Record<string, string | null>>("window.R");
    expect(r).toMatchObject({
      bridge: "undefined",
      require: "undefined",
      before: null,
      fetch: "止められた",
      popup: "止められた",
      geo: "断られた1",
      note: "denied",
    });
    // Chromium が音の機器を調べる途中で止まり、断る返事まで来ないことがある。使えないことだけを確かめる
    expect(["NotAllowedError", "返事なし"]).toContain(r.mic);
    expect(hits).toEqual([]);

    // 大きさを替える。窓の題はアプリに変えられない
    await tw.getByRole("button", { name: "iPhone" }).click();
    await expect.poll(() => inApp("[innerWidth, innerHeight]")).toEqual([393, 852]);
    await tw.getByRole("button", { name: "縦と横を替える" }).click();
    await expect.poll(() => inApp("[innerWidth, innerHeight]")).toEqual([852, 393]);
    await tw.getByRole("button", { name: "縦と横を替える" }).click();
    const titles = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.getTitle()));
    expect(titles).toContain("プレビュー：くらげの冒険");
    expect(titles).not.toContain("AIDC 設定");

    // 気づいたことを、画面の写しを添えて送る
    await tw.getByRole("button", { name: "部長に送信", exact: true }).click();
    const panel = tw.getByRole("complementary", { name: "気づいたことを部長に送信" });
    await expect(panel.getByRole("img", { name: "添えるスクリーンショット" })).toBeVisible();
    await panel.getByLabel("どこが、どうなっていてほしいか").fill("題を大きくしてほしい");
    await shot(tw, "try-2-panel.png");
    await panel.getByRole("button", { name: "部長に送信", exact: true }).click();
    await expect(panel).toContainText("部長に送信しました");
    expect(readdirSync(join(folder, ".aidc", "CEOの写し"))).toHaveLength(1);

    // 窓から終える。「離れますか」で止められず、写しは残らない
    await tw.getByRole("button", { name: "終了", exact: true }).click();
    await expect.poll(() => app.windows().length).toBe(1);
    await expect(sec.getByRole("button", { name: "プレビュー", exact: true })).toBeEnabled();
    await expect.poll(() => left()).toEqual([]);

    // もう一度開くと、アプリが保存したものが残っている。終わったプロジェクトでは部長に送れない
    phase("completed", "completed");
    const again = app.waitForEvent("window", { predicate: (w) => w.url().includes("try=") });
    await sec.getByRole("button", { name: "プレビュー", exact: true }).click();
    const tw2 = await again;
    await expect.poll(() => inApp("window.R && window.R.before")).toBe("42");
    await tw2.getByRole("button", { name: "部長に送信", exact: true }).click();
    await expect(tw2.getByRole("complementary")).toContainText("新しいプロジェクト");
    // 窓を閉じても終わる
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .find((w) => w.getTitle().startsWith("プレビュー"))
        ?.close(),
    );
    await expect(sec.getByRole("button", { name: "プレビュー", exact: true })).toBeEnabled();
    await expect.poll(() => left()).toEqual([]);
    expect(existsSync(join(folder, "game", "index.html"))).toBe(true);
    expect(hits).toEqual([]);
    db.close();
  } finally {
    outside.close();
    await app.close();
  }
});
