import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";

// スマホ幅の画面（M9）：PCで出したQRコードの URL をスマホに見立てたブラウザーで開き、登録・受信箱・下のタブ・
// 本人確認の求め方と、PCで先に対応した依頼の示し方を確かめる。Tailscale の代わりに aidc-phone.localhost を使う
// （AIDC_TAILSCALE=fake）。スマホの画面は、アプリの中に開くiPhoneの大きさの別のウィンドウ（別の保存領域）で見る。
// http のためパスキーでの確認そのものは通らない（単体試験と実機で確かめる）

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

type Bridge = { aidc: { request(m: string, p: string, b?: unknown): Promise<{ status: number; body: never }> } };
const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => (await (window as unknown as Bridge).aidc.request(m as string, p as string, b)).body,
    [method, path, body] as const,
  ) as Promise<T>;

test("スマホ幅：登録して受信箱から始まり、影響の大きい操作の前に本人確認を求め、PCで先に対応した依頼を示す", async () => {
  test.setTimeout(120_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-phone-"));
  const app = await electron.launch({
    args: [appDir],
    env: {
      ...process.env,
      AIDC_DATA_DIR: dataDir,
      AIDC_AGENT: "replay",
      AIDC_SEED: "sample",
      AIDC_REPLAY_SCENARIO: "m2-flow",
      AIDC_TAILSCALE: "fake",
    },
  });
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();

    // PCで依頼し、部長の計画書の確認を受信箱に届かせる
    const org = await api<{ departments: { id: string; name: string }[] }>(win, "GET", "/api/org");
    const dept = org.departments.find((d) => d.name === "企画部");
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "新人向けに『良い議事録の書き方』を1ページにまとめる",
      body: "要点・決定事項・宿題の書き分けが分かる手引きを作る",
      goal: "A4で1ページ",
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, { departmentId: dept?.id, version: p.version });

    // PCで登録用のQRコードを出す（画面のQRコードは読めないので、同じ使い捨てのURLをAPIで作る）
    await win.getByRole("navigation", { name: "ツールバー" }).getByRole("button", { name: "設定" }).click();
    await win.getByRole("tab", { name: "モバイル" }).click();
    await win.getByRole("button", { name: "端末を追加" }).click();
    await expect(win.locator(".pair-qr")).toBeVisible();
    const pairing = await api<{ url: string }>(win, "POST", "/api/devices/pairings");
    expect(pairing.url).toMatch(/^http:\/\/aidc-phone\.localhost:\d+\/#pair=/);

    const opened = app.waitForEvent("window");
    await app.evaluate(({ BrowserWindow }, url) => {
      const w = new BrowserWindow({ width: 393, height: 852, webPreferences: { partition: "phone" } });
      w.webContents.setUserAgent(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1",
      );
      void w.loadURL(url);
    }, pairing.url);
    const phone = await opened;
    await phone.waitForLoadState();
    // 画面の大きさもiPhoneにして開き直す（端末の種類は、登録するときの画面の短い辺で決まる）
    const cdp = await phone.context().newCDPSession(phone);
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 0,
      height: 0,
      deviceScaleFactor: 0,
      mobile: false,
      screenWidth: 393,
      screenHeight: 852,
    });
    await phone.reload();
    await phone.waitForLoadState();
    await phone.getByRole("button", { name: "登録を申し込む" }).click();
    await expect(phone.getByText("PCの許可を待っています")).toBeVisible();
    await win.getByRole("button", { name: "許可", exact: true }).click();

    // 受信箱から始まり、下のタブで切り替える。押せる場所は44px以上
    await expect(phone.getByText("件の対応待ち")).toBeVisible({ timeout: 30_000 });
    const tabs = phone.getByRole("navigation", { name: "画面の切り替え" });
    for (const name of ["受信箱", "Message", "プロジェクト", "人事", "設定"]) {
      const box = await tabs.getByRole("button", { name }).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
    await tabs.getByRole("button", { name: "プロジェクト" }).click();
    await expect(phone.getByText("新人向けに『良い議事録の書き方』を1ページにまとめる").first()).toBeVisible();
    // プロジェクトと社員の一覧は、1件を1つの行にして、状態を横に送らずに見せる（要件 Q132 (5)）
    await expect(phone.getByRole("table")).toHaveCount(0);
    await phone.evaluate(() => window.scrollTo(0, 9999));
    await tabs.getByRole("button", { name: "人事" }).click();
    await expect(phone.getByRole("button", { name: "新規雇用" })).toBeInViewport({ ratio: 1 });
    await expect(phone.getByRole("table")).toHaveCount(0);
    const row = phone.getByRole("button", { name: /高橋 美咲.*@misaki・部長・マネジメント/ });
    await expect(row.locator(".ph-st")).toBeInViewport({ ratio: 1 });
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await tabs.getByRole("button", { name: "設定" }).click();
    await expect(phone.getByRole("heading", { name: "この端末" })).toBeVisible();
    // 表示サイズ：標準で始まり、大きめにするとこの端末だけが大きくなって、開き直しても残る（要件 Q132 (5)）
    const tabHeight = async () => (await tabs.getByRole("button", { name: "設定" }).boundingBox())?.height ?? 0;
    const normal = await tabHeight();
    await expect(phone.getByRole("radio", { name: "標準" })).toBeChecked();
    await phone.getByRole("radio", { name: "大きめ" }).check();
    expect(await tabHeight()).toBeGreaterThan(normal);
    await phone.reload();
    await tabs.getByRole("button", { name: "設定" }).click();
    await expect(phone.getByRole("radio", { name: "大きめ" })).toBeChecked();
    expect(await win.evaluate(() => document.documentElement.classList.contains("large"))).toBe(false);
    await phone.getByRole("radio", { name: "標準" }).check();
    expect(await tabHeight()).toBe(normal);
    // 資料室は、一覧から1つずつ開く。業務履歴は、表にせず行にする
    await phone.getByRole("button", { name: /^資料室/ }).click();
    const lib = phone.getByRole("dialog", { name: "資料室" });
    await lib.getByRole("button", { name: /^会社/ }).click();
    await expect(phone.getByRole("dialog", { name: "会社" })).toBeVisible();
    await phone.getByRole("button", { name: "戻る", exact: true }).click();
    await lib.getByRole("button", { name: "戻る", exact: true }).click();
    await phone.getByRole("button", { name: /^業務履歴/ }).click();
    const hist = phone.getByRole("dialog", { name: "業務履歴", exact: true });
    await expect(hist.getByRole("table")).toHaveCount(0);
    await hist
      .getByRole("button", { name: /に依頼/ })
      .first()
      .click();
    const one = phone.getByRole("dialog", { name: /に依頼$/ });
    await expect(one).toBeVisible();
    await one.getByRole("button", { name: "戻る", exact: true }).click();
    await expect(one).toHaveCount(0);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await hist.getByRole("button", { name: "戻る", exact: true }).click();
    // PCでだけ行う設定は出さない
    const list = phone.locator(".ph-section", { has: phone.getByRole("heading", { name: "AIDC の設定" }) });
    await expect(list.getByRole("button")).toHaveText([/^緊急時の制限/, /^実行/, /^会社/, /^表示/, /^通知/, /^アプリ/]);
    // 1つずつ1画面で開く。左の目次は出さず、戻ると一覧に戻る
    await list.getByRole("button", { name: /^通知/ }).click();
    const notify = phone.getByRole("dialog", { name: "通知" });
    await expect(notify.getByRole("heading", { name: "通知方法" })).toBeVisible();
    await expect(notify.getByRole("tab")).toHaveCount(0);
    await expect(notify.getByRole("button", { name: "保存", exact: true })).toBeInViewport({ ratio: 1 });
    await phone.getByRole("button", { name: "戻る", exact: true }).click();
    await expect(list).toBeVisible();
    await tabs.getByRole("button", { name: "受信箱" }).click();

    // 計画書の確認が届いたら、スマホで承認しようとすると本人確認を求める。やめると操作は行わない
    const ask = phone.getByRole("article", { name: /^計画書の確認/ });
    await expect(ask).toBeVisible({ timeout: 60_000 });
    // 本文に広い表や長いパスがあっても、カードは画面からはみ出さない（隠れている続きの中身でも広がらない）
    const wide =
      "\n\n| 場面 | ファイル | 確認した内容 | 結果 |\n|---|---|---|---|\n| 平原 | `Assets/Resources/Characters/Hero/HeroSwordAttack.controller` | 戦いと買い物 | 問題なし |\n\n```\nxcodebuild -project Build/ios/Unity-iPhone.xcodeproj -scheme Unity-iPhone build\n```\n";
    const got = await api<{ body: string }[]>(win, "GET", "/api/inbox");
    await phone.route("**/api/inbox", (route) =>
      route.fulfill({ json: got.map((r) => ({ ...r, body: r.body + wide })) }),
    );
    await phone.reload();
    await expect(ask.locator(".ask-body table")).toHaveCount(1);
    const right = await ask.evaluate((el) => el.getBoundingClientRect().right - innerWidth);
    expect(right).toBeLessThanOrEqual(0);
    await phone.unroute("**/api/inbox");
    await phone.reload();
    await phone.getByRole("button", { name: "計画書を確認" }).click();
    await phone.getByRole("button", { name: /^承認/ }).click();
    const dialog = phone.getByRole("dialog", { name: "本人確認" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
    await expect(phone.getByText("本人確認をキャンセルしました。操作は行っていません")).toBeVisible();
    await phone.getByRole("button", { name: "戻る" }).click();

    // PCで先に承認すると、スマホの受信箱の依頼は対応した端末を示す
    const inbox = await api<{ id: string; kind: string; status: string; version: number }[]>(win, "GET", "/api/inbox");
    const req = inbox.find((r) => r.kind === "plan_review" && r.status === "open");
    await api(win, "POST", `/api/requests/${req?.id}/decide`, {
      decision: "approve",
      version: req?.version,
      approvalStepIds: [],
    });
    await expect(phone.getByRole("article", { name: /^計画書の確認/ })).toContainText("承認済み（PCで・", {
      timeout: 20_000,
    });

    // 作成の下書き（M8 から持ち越し）：PCで保存した下書きをスマホで開いて直すと、PCの古い版からの保存は断られ、
    // 「最新の内容を読み込む」でスマホの内容に読み込み直せる
    await win.getByRole("button", { name: "閉じる", exact: true }).click();
    await win
      .getByRole("navigation", { name: "ツールバー" })
      .getByRole("button", { name: "プロジェクトを作成" })
      .click();
    const form = win.getByRole("dialog", { name: "プロジェクトを作成" });
    await form.getByLabel("プロジェクト名").fill("PCで始めた下書き");
    await form.getByRole("button", { name: "下書きに保存" }).click();
    await expect(form.getByText(/に保存/).first()).toBeVisible();

    await tabs.getByRole("button", { name: "プロジェクト" }).click();
    await phone.getByRole("button", { name: "プロジェクトを作成" }).first().click();
    await phone.getByRole("button", { name: "PCで始めた下書き", exact: true }).click();
    await expect(phone.getByLabel("プロジェクト名")).toHaveValue("PCで始めた下書き");
    await phone.getByLabel("プロジェクト名").fill("スマホで直した下書き");
    await phone.getByRole("button", { name: "下書きに保存" }).click();
    await expect(phone.getByRole("button", { name: "スマホで直した下書き", exact: true })).toBeVisible();

    await form.getByRole("textbox", { name: "内容" }).fill("PCの続き");
    await form.getByRole("button", { name: "下書きに保存" }).click();
    await expect(form.getByText("ほかの端末でこの下書きが保存されています")).toBeVisible();
    await form.getByRole("button", { name: "最新の内容を読み込む" }).click();
    await expect(form.getByLabel("プロジェクト名")).toHaveValue("スマホで直した下書き");

    // 権限を広げる相談役の案は、スマホでは確認とキャンセルだけ（M28）
    const th = await api<{ id: string }>(win, "POST", "/api/advisor/threads");
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    // 保存のときに機密値を伏せる関数（アプリの中で用意しているもの）。ここでは何も伏せない
    db.function("aidc_mask", (v) => v);
    db.prepare("UPDATE advisor_threads SET title = '公開の許可' WHERE id = ?").run(th.id);
    const adv = db.prepare("SELECT id FROM employees WHERE position = 'advisor'").get() as { id: string };
    db.prepare("INSERT INTO proposals (id, thread_id, title, ops, created_at) VALUES ('prop_m', ?, ?, ?, ?)").run(
      th.id,
      "Cloudflare に公開できるようにする",
      JSON.stringify([
        {
          kind: "edit_rules",
          scope: "project",
          id: p.id,
          name: "新人向けに『良い議事録の書き方』を1ページにまとめる",
          version: "x",
          changes: [
            {
              label: "npx cf workers deployments create *",
              before: "なし",
              after: "許可・サンドボックスの外で動かす",
              code: true,
            },
          ],
          keeps: ["npx cf deploy --prebuilt *（確認）"],
          patch: { rules: [], mcp: [] },
          widens: true,
          notes: ["このプロジェクトの社員全員に効きます。"],
        },
      ]),
      new Date().toISOString(),
    );
    db.prepare(
      "INSERT INTO advisor_messages (id, thread_id, sender_id, kind, body, proposal_id, created_at, handled_at) VALUES ('am_m', ?, ?, 'proposal', '案です', 'prop_m', ?, '')",
    ).run(th.id, adv.id, new Date().toISOString());
    db.close();
    await phone.reload();
    await tabs.getByRole("button", { name: "Message" }).click();
    await phone
      .getByRole("button", { name: /^公開の許可/ })
      .first()
      .click();
    const proposal = phone.getByRole("article", { name: /^操作の案/ });
    await expect(proposal.getByText("権限を広げる案は、PC で実行します。")).toBeVisible();
    await expect(proposal.getByRole("button", { name: "確認して実行" })).toBeDisabled();
    expect(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    if (process.env.AIDC_SHOTS)
      await phone.screenshot({ path: join(process.env.AIDC_SHOTS, "phone-advisor-rule.png") });
    await proposal.getByRole("button", { name: "キャンセル" }).click();
    await expect(proposal.getByText(/に取り下げました/)).toBeVisible();

    // 写しを撮るときだけ：スマホ幅で、報告に添えた資料（CEO向けだけ出し、ほかを畳む）と、プロジェクトの資料のフォルダの表示
    const shots = process.env.AIDC_SHOTS;
    if (shots) {
      await form.getByRole("button", { name: "閉じる" }).first().click();
      await tabs.getByRole("button", { name: "Message" }).click();
      await phone
        .getByRole("button", { name: /企画部/ })
        .first()
        .click();
      const chips = phone.locator(".doc-chips").first();
      await expect(chips).toBeVisible({ timeout: 90_000 });
      await chips.scrollIntoViewIfNeeded();
      await phone.screenshot({ path: join(shots, "phone-message.png") });
      // Markdown のメッセージ（要件 Q130）
      await api(win, "POST", `/api/rooms/${dept?.id}/messages`, {
        body: "@misaki 確認の結果です。\n## 結果\n- **最後の試験**：269件で不合格0\n- 実機の最低は `50.4fps`\n\n| 目標 | 判定 | 根拠と、確かめていない所 |\n|---|---|---|\n| 止まらず遊べる | **見込み** | 自動の操作で2回クリア。人の手では確かめていない |",
      });
      const md = phone.locator(".m-text.md", { hasText: "確認の結果です。" });
      await expect(md.getByRole("table")).toBeVisible();
      await md.getByRole("table").evaluate((el) => el.scrollIntoView({ block: "center" }));
      await phone.screenshot({ path: join(shots, "phone-message-md.png") });
      await tabs.getByRole("button", { name: "プロジェクト" }).click();
      await phone.getByText("新人向けに『良い議事録の書き方』を1ページにまとめる").first().click();
      await phone.getByRole("tab", { name: "成果物" }).click();
      const crumbs = phone.getByRole("navigation", { name: "現在地" });
      await crumbs.scrollIntoViewIfNeeded();
      await phone.screenshot({ path: join(shots, "phone-docs.png") });
    }
  } finally {
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
