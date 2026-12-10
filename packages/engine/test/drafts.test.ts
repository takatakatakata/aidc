import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReplayConnector } from "@aidc/agent";
import { generateLook } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { extractJson } from "../src/drafts.ts";
import { createDepartment, Engine, hire, updateDepartment } from "../src/index.ts";
import { all } from "../src/util.ts";
import { type Turn, TurnConnector } from "./turns.ts";

// AIの案（M4④）：相談役が道具なしで1回だけ答え、雇用の案と部長の権限の案を返す。
// 記録済みの応答（fixtures/draft/）は spikes/m4/drafts.mjs で実際のAIから記録したもの。

const fixtures = join(import.meta.dirname, "..", "..", "agent", "fixtures");

function setup(agent: ConstructorParameters<typeof Engine>[0]["agent"]) {
  const store = openStore(":memory:");
  const engine = new Engine({
    seed: "sample",
    store,
    agent,
    dataDir: mkdtempSync(join(tmpdir(), "aidc-draft-")),
    manual: true,
  });
  return { db: store.db, engine, ctx: engine.ctx };
}

const PROFILE = "社内向けツールの動作テスト。合格条件に沿ってテスト項目を作り、結果を記録する。";

describe("雇用の案", () => {
  it("担当業務と人材像から、名前・読み・ID・個別スキル・見た目の条件の案を作り、相談役の実行として記録する", async () => {
    const { db, engine } = setup(new ReplayConnector(fixtures));
    const d = await engine.draftHire({ profile: PROFILE, roleId: "role_review", position: "member" });
    expect(d).toMatchObject({ name: "藤田 千尋", kana: "ふじた ちひろ", handle: "chihiro" });
    expect(d.skill).toContain("テスト項目");
    expect(d.look).toMatchObject({ gender: "女性", style: "ボブ", glasses: "四角" });
    const runs = all<{ purpose: string; employee_id: string; status: string; run_id: string | null }>(
      db,
      "SELECT purpose, employee_id, status, run_id FROM agent_runs",
    );
    expect(runs).toEqual([
      { purpose: "hire_draft", employee_id: expect.stringMatching(/./), status: "completed", run_id: null },
    ]);
    const adv = all<{ id: string }>(db, "SELECT id FROM employees WHERE position = 'advisor'")[0];
    expect(runs[0]?.employee_id).toBe(adv?.id);
  });

  it("案のIDを在籍中の社員が使っていれば、番号を付けて使えるIDにする", async () => {
    const { engine, ctx } = setup(new ReplayConnector(fixtures));
    hire(ctx, {
      departmentId: null,
      name: "千尋",
      handle: "chihiro",
      position: "member",
      roleId: "role_research",
      model: null,
      effort: null,
      skill: "",
      appearance: generateLook({ gender: "女性" }, 1),
    });
    const d = await engine.draftHire({ profile: PROFILE, roleId: "role_review", position: "member" });
    expect(d.handle).toBe("chihiro2");
  });

  it("担当業務と人材像がない・役割がないときは頼まない。読み取れない返答は断る", async () => {
    const turns: Record<string, Turn> = { "hire-draft": { result: "すみません、案を作れませんでした。" } };
    const connector = new TurnConnector(turns);
    const { engine } = setup(connector);
    await expect(engine.draftHire({ profile: " ", roleId: "role_review", position: "member" })).rejects.toThrow(
      "担当業務と人材像",
    );
    await expect(engine.draftHire({ profile: PROFILE, roleId: "nope", position: "member" })).rejects.toThrow("役割");
    expect(connector.requests).toHaveLength(0);
    await expect(engine.draftHire({ profile: PROFILE, roleId: "role_review", position: "member" })).rejects.toThrow(
      "読み取れません",
    );
    // 道具は渡さない
    expect(connector.requests[0]?.tools).toEqual([]);
  });

  it("見た目の条件は選択肢にある値だけを残し、使えないIDは作り直す", async () => {
    const turns: Record<string, Turn> = {
      "hire-draft": {
        result:
          '```json\n{"name":"青木 悠","kana":"あおき ゆう","handle":"Yu_Aoki!","skill":"","look":{"gender":"男性","style":"ちょんまげ","hairColor":"緑","eyeColor":"青","outfit":"スーツ","accent":"虹色","outfitColor":"#2F3A4F"}}\n```',
      },
    };
    const { engine } = setup(new TurnConnector(turns));
    const d = await engine.draftHire({ profile: PROFILE, roleId: "role_review", position: "member" });
    expect(d.handle).toBe("yuaoki");
    // ちょんまげと虹色は選択肢にない。色は名前でも色の値でも受け付ける
    expect(d.look).toEqual({
      gender: "男性",
      hair: "#4f8264",
      eyeColor: "#3f74b8",
      outfit: "スーツ",
      outfitColor: "#2f3a4f",
    });
  });
});

describe("部長の権限の案", () => {
  it("文章から決裁範囲を選ぶ。部署の許可範囲にないものは外す", async () => {
    const { engine, ctx } = setup(new ReplayConnector(fixtures));
    const id = createDepartment(ctx, { name: "宣伝部", domain: "宣伝" });
    const text = "調べもののためのWeb検索は部長の判断で進めてよい。コマンドの実行はCEOに確認すること。";
    const a = await engine.draftAuthority({ text, departmentId: id });
    expect(a.decisionRange).toEqual(["web"]);
    expect(a.reason).toContain("Web");
    const d = (await import("../src/index.ts")).queries.org(ctx.db).departments.find((x) => x.id === id);
    updateDepartment(ctx, id, { name: "宣伝部", domain: "宣伝", allowed: ["command"], version: d?.version ?? 0 });
    expect((await engine.draftAuthority({ text, departmentId: id })).decisionRange).toEqual([]);
  });
});

describe("返答から JSON を取り出す", () => {
  it("前置きやコードブロックの印があっても読む", () => {
    expect(extractJson('案です。\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(extractJson("なし")).toBeUndefined();
    expect(extractJson("[1,2]")).toBeUndefined();
  });
});
