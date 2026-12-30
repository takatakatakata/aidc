import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { openInbox, toolbar } from "./ui.ts";

// 権限プロンプト（Q123）：社員が範囲の外の操作をしようとして作業を区切った確認に、受信箱から答える。
// 「このプロジェクトでは今後も」で許すと決まりが残り、部長に続きの出来事が届く。決まりはプロジェクトの詳細で取り消せる。
// 社員の確認の道具は実際の AI でしか呼ばれないため、区切ったあとの確認を保存データに置いて試す

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

const api = <T>(win: Page, method: string, path: string, body?: unknown) =>
  win.evaluate(
    async ([m, p, b]) => {
      const w = window as unknown as {
        aidc: { request(m: string, p: string, b?: unknown): Promise<{ body: unknown }> };
      };
      return (await w.aidc.request(m as string, p as string, b)).body;
    },
    [method, path, body] as const,
  ) as Promise<T>;

test("権限プロンプトに受信箱から答え、今後も許可した操作をプロジェクトの詳細で取り消し、サンドボックスを選ぶ", async () => {
  test.setTimeout(60_000);
  const dataDir = mkdtempSync(join(tmpdir(), "aidc-e2e-op-"));
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample", AIDC_VAULT: "memory" },
  });
  const shot = async (page: Page, name: string) => {
    if (process.env.AIDC_SHOTS) await page.screenshot({ path: join(process.env.AIDC_SHOTS, name) });
  };
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
    const org = await api<{ departments: { id: string; name: string; managerId: string | null }[] }>(
      win,
      "GET",
      "/api/org",
    );
    const dept = org.departments[0];
    const p = await api<{ id: string; version: number }>(win, "POST", "/api/projects", {
      title: "Go の道具",
      body: "Go で道具を作る",
      goal: "動く",
      completionApproval: false,
    });
    await api(win, "POST", `/api/projects/${p.id}/request`, { departmentId: dept?.id, version: p.version });
    const db = new DatabaseSync(join(dataDir, "aidc.sqlite"));
    // 保存のときに秘密の値を伏せる関数（アプリの中では AIDC が用意する）
    db.function("aidc_mask", (v: unknown) => v as string);
    const run = db.prepare("SELECT id FROM project_runs WHERE project_id = ?").get(p.id) as { id: string };
    // 部長の実行を止めておく（再生する応答がないため）
    db.prepare("UPDATE project_runs SET phase = 'completed' WHERE id = ?").run(run.id);
    db.prepare(
      `INSERT INTO op_confirms (id, run_id, agent_run_id, employee_id, role, tool, op_key, label, detail, reason, unsandboxed, status)
       VALUES ('op-e2e', ?, 'ar-e2e', ?, 'manager', 'Bash', 'k1', 'サンドボックスの外でコマンドを実行する', 'brew install go', 'Go を入れて試験を動かすため', 1, 'paused')`,
    ).run(run.id, dept?.managerId ?? "");
    await win.reload();

    // 受信箱に確認が出て、対応待ちに数える
    await openInbox(win);
    const card = win.getByRole("article", { name: "権限プロンプト：サンドボックスの外でコマンドを実行する" });
    await expect(card).toContainText("brew install go");
    await expect(card).toContainText("Go を入れて試験を動かすため");
    await expect(card).toContainText("サンドボックスの外で動きます");
    await expect(card).toContainText("作業を区切っています");
    await shot(win, "op-1-inbox.png");
    await card.getByRole("radio", { name: /このプロジェクトでは今後も/ }).check();
    await card.getByRole("button", { name: "許可", exact: true }).click();
    // 答えたものは対応待ちから外れ、「すべて」で結果を示す
    await expect(card).toBeHidden();
    await win.getByRole("region", { name: "Message" }).getByRole("button", { name: "すべて" }).click();
    await expect(card).toContainText("許可しました（このプロジェクトでは今後も）");
    const ev = db
      .prepare("SELECT kind, body FROM manager_events WHERE run_id = ? AND kind = 'op_answered'")
      .get(run.id) as { body: string } | undefined;
    expect(ev?.body).toMatch(/許可しました/);

    // プロジェクトの詳細：許した操作を示し、取り消せる。権限モードを毎回聞くに変えられる
    await toolbar(win).getByRole("button", { name: "プロジェクト一覧", exact: true }).click();
    await win.getByRole("dialog", { name: "プロジェクト" }).getByRole("button", { name: "Go の道具" }).click();
    const sec = win.getByRole("region", { name: "権限プロンプト" });
    await expect(sec).toContainText("brew install go");
    await expect(sec).toContainText("CEOが操作を許可（このプロジェクトでは今後も）");
    await sec.scrollIntoViewIfNeeded();
    await shot(win, "op-2-project.png");
    await sec.getByRole("button", { name: /の許可の取り消し/ }).click();
    await expect(sec).toContainText("許した操作はありません");
    await sec.getByRole("button", { name: "Manual（毎回CEOに聞く）" }).click();
    await expect(sec.getByRole("button", { name: "Manual（毎回CEOに聞く）" })).toHaveAttribute("aria-pressed", "true");
    const mode = db.prepare("SELECT permission_mode FROM projects WHERE id = ?").get(p.id) as {
      permission_mode: string;
    };
    expect(mode.permission_mode).toBe("ask");

    // サンドボックス（Q124）：既定は「広い」。サンドボックスなしは守られなくなるものを確かめてから選ぶ
    const fenceOf = () => (db.prepare("SELECT fence FROM projects WHERE id = ?").get(p.id) as { fence: string }).fence;
    await expect(sec.getByRole("button", { name: "会社全体の既定（広い）" })).toHaveAttribute("aria-pressed", "true");
    await sec.getByRole("button", { name: "サンドボックスなし", exact: true }).click();
    const risk = sec.getByRole("region", { name: "このプロジェクトをサンドボックスなしにします" });
    await expect(risk).toContainText("AIDC の合言葉と保存データ");
    await expect(risk.getByRole("button", { name: "サンドボックスなしにする" })).toBeDisabled();
    await risk.scrollIntoViewIfNeeded();
    await shot(win, "op-3-fence-none.png");
    await risk.getByRole("checkbox", { name: "守られなくなるものを確認しました" }).check();
    await risk.getByRole("button", { name: "サンドボックスなしにする" }).click();
    await expect(sec.getByRole("button", { name: "サンドボックスなし", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(fenceOf()).toBe("none");
    await sec.getByRole("button", { name: "作業フォルダだけ", exact: true }).click();
    await expect(sec.getByRole("button", { name: "作業フォルダだけ", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(fenceOf()).toBe("standard");
    db.close();
  } finally {
    await app.close();
  }
});
