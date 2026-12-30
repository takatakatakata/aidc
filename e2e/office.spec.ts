import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron, expect, type Page, test } from "@playwright/test";
import { toolbar } from "./ui.ts";

// オフィスとMessage（M6）：社員を選ぶ、Message の浮動パネル、ツールバー、名前の札の設定

const appDir = join(import.meta.dirname, "..", "apps", "desktop");

async function launch(name: string) {
  const dataDir = mkdtempSync(join(tmpdir(), `aidc-e2e-${name}-`));
  const app = await electron.launch({
    args: [appDir],
    env: { ...process.env, AIDC_DATA_DIR: dataDir, AIDC_AGENT: "replay", AIDC_SEED: "sample" },
  });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1440, height: 900 });
  await expect(win.getByRole("button", { name: "高橋 美咲（部長）" })).toBeVisible();
  return {
    win,
    done: async () => {
      await app.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

const nameTag = (win: Page, name: string) => win.locator(".of-name", { hasText: name });

test("社員を選ぶと詳細を出し、全体に戻れる。CEOと部屋の札からは関連する画面を開ける", async () => {
  const { win, done } = await launch("office-select");
  try {
    await win.getByRole("button", { name: "高橋 美咲（部長）" }).click();
    const pop = win.getByRole("region", { name: "高橋 美咲の様子" });
    await expect(pop).toBeVisible();
    await expect(pop.getByText("今の行動")).toBeVisible();
    await expect(pop.getByText("モデル")).toBeVisible();
    // Esc で全体に戻る
    await win.keyboard.press("Escape");
    await expect(pop).toBeHidden();
    // 名前の部分を押すと社員の詳細を開く
    await win.getByRole("button", { name: "高橋 美咲（部長）" }).click();
    await pop.getByRole("button", { name: /高橋 美咲/ }).click();
    await expect(win.getByRole("dialog").getByText("@misaki").first()).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();
    await expect(pop).toBeHidden();

    // CEO：全体進捗を開ける
    await win.getByRole("button", { name: /^CEO（CEO）/ }).click();
    await win.getByRole("region", { name: "CEOの様子" }).getByRole("button", { name: "全体進捗を見る" }).click();
    await expect(win.getByRole("dialog", { name: "全体進捗" })).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();

    // 部屋の札：Message でその部署の部屋を開く。人事の窓口：社員台帳を開く
    await win.locator(".of-plaque", { hasText: "企画部" }).click();
    const msg = win.getByRole("region", { name: "Message" });
    await expect(msg.getByRole("button", { name: "企画部", exact: true })).toHaveAttribute("aria-current", "page");
    await win.getByRole("button", { name: "人事の窓口（社員台帳を開く）" }).click({ force: true });
    await expect(win.getByRole("dialog", { name: /人事/ })).toBeVisible();
  } finally {
    await done();
  }
});

test("Message は動かし・大きくし・しまえて、ツールバーから同じ部屋で出し直せる", async () => {
  const { win, done } = await launch("office-message");
  try {
    const tb = toolbar(win);
    // ツールバーの並び
    const names = await tb
      .getByRole("button")
      .evaluateAll((bs) => bs.map((b) => (b.textContent ?? "").trim() || (b.getAttribute("aria-label") ?? "")));
    expect(names.slice(0, 9)).toEqual([
      "プロジェクトを作成",
      "Message",
      "プロジェクト一覧",
      "部署",
      "全体進捗",
      "人事",
      "資料室",
      "設定",
      "使い方",
    ]);
    expect(names[9]).toContain("使用量");

    await tb.getByRole("button", { name: /^Message/ }).click();
    const msg = win.getByRole("region", { name: "Message" });
    await expect(msg).toBeVisible();
    await msg.getByRole("button", { name: "企画部", exact: true }).click();
    const before = await msg.boundingBox();
    // 見出しをつかんで左へ動かす
    const head = msg.locator(".msg-top");
    const h = await head.boundingBox();
    if (!before || !h) throw new Error("Message の位置が取れません");
    await win.mouse.move(h.x + 100, h.y + 20);
    await win.mouse.down();
    await win.mouse.move(h.x - 300, h.y + 60, { steps: 6 });
    await win.mouse.up();
    const moved = await msg.boundingBox();
    expect(moved?.x).toBeLessThan(before.x - 200);
    // 大きくする／元に戻す
    await msg.getByRole("button", { name: "Message を大きくする" }).click();
    expect((await msg.boundingBox())?.width).toBeGreaterThan(before.width);
    await msg.getByRole("button", { name: "Message を元の大きさに戻す" }).click();
    expect((await msg.boundingBox())?.width).toBe(before.width);
    // しまって出し直すと、同じ部屋を開いている
    await msg.getByRole("button", { name: "Message をしまう" }).click();
    await expect(msg).toBeHidden();
    await tb.getByRole("button", { name: /^Message/ }).click();
    await expect(msg.getByRole("button", { name: "企画部", exact: true })).toHaveAttribute("aria-current", "page");
    // ツールバーは Message より上に出る
    const z = await win.evaluate(() =>
      [".dock", ".msg"].map((s) => Number(getComputedStyle(document.querySelector(s) as Element).zIndex)),
    );
    expect(z[0]).toBeGreaterThan(z[1] ?? 0);

    // 全体進捗から業務履歴、部署から組織図
    await tb.getByRole("button", { name: "全体進捗" }).click();
    await win.getByRole("button", { name: "業務履歴を見る" }).click();
    await expect(win.getByRole("dialog", { name: "業務履歴" })).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();
    await tb.getByRole("button", { name: "部署" }).click();
    const chart = win.getByRole("region", { name: "組織図" });
    await expect(chart.getByRole("button", { name: /山本 大和/ })).toBeVisible();
    await chart.getByRole("button", { name: "企画部" }).click();
    await expect(win.getByRole("button", { name: "メンバーを追加" })).toBeVisible();
  } finally {
    await done();
  }
});

test("名前の札は、設定で「マウスを当てたとき」にすると、当てた社員と選んだ社員だけに出る", async () => {
  const { win, done } = await launch("office-names");
  try {
    await expect(nameTag(win, "小林 蓮")).toBeVisible();
    await toolbar(win).getByRole("button", { name: "設定" }).click();
    await win.getByRole("button", { name: "オフィス表示" }).click();
    await win.getByRole("button", { name: "マウスを当てたとき" }).click();
    await win.getByRole("button", { name: "保存", exact: true }).click();
    await expect(win.getByText(/オフィスの表示に反映しました/)).toBeVisible();
    await win.getByRole("button", { name: "閉じる" }).click();
    await expect(nameTag(win, "小林 蓮")).toBeHidden();
    await win.getByRole("button", { name: /^小林 蓮（/ }).hover();
    await expect(nameTag(win, "小林 蓮")).toBeVisible();
    await win.mouse.move(8, 400);
    await expect(nameTag(win, "小林 蓮")).toBeHidden();
    await win.getByRole("button", { name: "高橋 美咲（部長）" }).click();
    await expect(nameTag(win, "高橋 美咲")).toBeVisible();
  } finally {
    await done();
  }
});

test("部長が続けて依頼すると、1人ごとに席へ戻らず順に回り、吹き出しのしっぽは話している社員を指す", async () => {
  const { win, done } = await launch("office-visits");
  try {
    const seen = await win.evaluate(async () => {
      type Actor = {
        p: { id: string; name: string; position: string; departmentId: string | null };
        sitting: boolean;
        doing: string;
        screen: { x: number } | null;
        bub: HTMLElement;
      };
      const office = (window as unknown as { __aidcOffice: unknown }).__aidcOffice as {
        actors: Map<string, Actor>;
        scale: number;
        setMessages(dept: string, list: unknown[]): void;
      };
      const all = [...office.actors.values()];
      const boss = all.find((a) => a.p.name === "高橋 美咲") as Actor;
      const members = all.filter((a) => a.p.position === "member" && a.p.departmentId === boss.p.departmentId);
      const dept = boss.p.departmentId as string;
      office.setMessages(dept, []);
      const body = "画面と保存の手順を分けて作り、終わったら報告してください";
      const posts = members.slice(0, 2).map((m, i) => ({
        id: `visit-${i}`,
        senderId: boss.p.id,
        kind: "request",
        body: `@x ${body}`,
        mentions: [m.p.id],
      }));
      office.setMessages(dept, posts);
      const talked: string[] = [];
      let satBetween = false;
      let tailOff = 0;
      const end = performance.now() + 45_000;
      while (talked.length < 2 && performance.now() < end) {
        await new Promise((r) => requestAnimationFrame(r));
        if (talked.length === 1 && boss.sitting) satBetween = true;
        if (!boss.doing.includes("直接話している")) continue;
        if (!talked.includes(boss.doing)) talked.push(boss.doing);
        if (boss.bub.style.display !== "block" || !boss.screen) continue;
        const left = Number.parseFloat(boss.bub.style.left) - boss.bub.offsetWidth / 2;
        const tail = left + Number.parseFloat(boss.bub.style.getPropertyValue("--tail"));
        tailOff = Math.max(tailOff, Math.abs(tail - boss.screen.x * office.scale));
      }
      return { members: posts.length, talked: talked.length, satBetween, tailOff };
    });
    expect(seen).toMatchObject({ members: 2, talked: 2, satBetween: false });
    expect(seen.tailOff).toBeLessThan(2);
  } finally {
    await done();
  }
});
