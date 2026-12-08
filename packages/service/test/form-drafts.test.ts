import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplayConnector } from "@aidc/agent";
import { Engine } from "@aidc/engine";
import { type FormDraft, generateLook, type Org } from "@aidc/shared";
import { openStore } from "@aidc/store";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/index.ts";

// 作成の下書き（M8、Q106）：入力の途中を実行サービスに残し、作成と一緒に消す

const fixtures = fileURLToPath(new URL("../../agent/fixtures", import.meta.url));
const agent = new ReplayConnector(fixtures);
const ANTHROPIC = `sk-ant-api03-${"x".repeat(40)}`;

describe("作成の下書きのAPI", () => {
  const dir = mkdtempSync(join(tmpdir(), "aidc-drafts-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const store = openStore(":memory:");
  const engine = new Engine({ seed: "sample", store, agent, dataDir: dir, manual: true });
  const app = createApp({ store, agent, engine, appVersion: "x", token: "secret" });
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await app.request(path, {
      method,
      headers: { authorization: "Bearer secret", "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as never };
  };
  const list = async (kind?: string) =>
    (await call("GET", `/api/form-drafts${kind ? `?kind=${kind}` : ""}`)).body as FormDraft[];

  it("必須の欄が空でも保存でき、種類ごとに一覧に出る。版が古い上書きは断る", async () => {
    const a = await call("POST", "/api/form-drafts", { kind: "project", title: "", data: { body: "途中まで" } });
    expect(a.status).toBe(201);
    const d = a.body as FormDraft;
    expect(d).toMatchObject({ kind: "project", title: "", data: { body: "途中まで" }, version: 1 });
    await call("POST", "/api/form-drafts", { kind: "department", title: "海外SNS部", data: { name: "海外SNS部" } });
    expect((await list("project")).map((x) => x.id)).toEqual([d.id]);
    expect((await list()).length).toBe(2);

    const u = await call("PUT", `/api/form-drafts/${d.id}`, {
      kind: "project",
      title: "早見表",
      data: { title: "早見表", body: "続き" },
      version: 1,
    });
    expect(u.body).toMatchObject({ title: "早見表", version: 2, data: { body: "続き" } });
    // ほかの端末が古い版のまま保存・削除しても断る
    const stale = await call("PUT", `/api/form-drafts/${d.id}`, { kind: "project", title: "", data: {}, version: 1 });
    expect(stale.status).toBe(409);
    expect((stale.body as { error: string }).error).toMatch(/ほかの端末/);
    expect((await call("DELETE", `/api/form-drafts/${d.id}`, { version: 1 })).status).toBe(409);
    expect((await call("POST", "/api/form-drafts", { kind: "role", title: "", data: {} })).status).toBe(400);
    expect((await call("POST", "/api/form-drafts", { kind: "project", title: "", data: [] })).status).toBe(400);

    expect((await call("DELETE", `/api/form-drafts/${d.id}`, { version: 2 })).status).toBe(200);
    expect(await list("project")).toEqual([]);
    expect(
      (await call("PUT", `/api/form-drafts/${d.id}`, { kind: "project", title: "", data: {}, version: 2 })).status,
    ).toBe(404);
  });

  it("下書きから作成すると、その下書きは消える。作成に失敗したら残る", async () => {
    const d = (await call("POST", "/api/form-drafts", { kind: "project", title: "議事録", data: { title: "議事録" } }))
      .body as FormDraft;
    const bad = await call("POST", "/api/projects", { title: "議事録", body: "", goal: "", draftId: d.id });
    expect(bad.status).toBe(400);
    expect((await list("project")).map((x) => x.id)).toContain(d.id);
    const ok = await call("POST", "/api/projects", { title: "議事録", body: "まとめる", goal: "1枚", draftId: d.id });
    expect(ok.status).toBe(201);
    expect((await list("project")).map((x) => x.id)).not.toContain(d.id);

    // 部署と新規雇用も同じ。違う種類の下書きは消さない
    const dd = (await call("POST", "/api/form-drafts", { kind: "department", title: "調査部", data: {} }))
      .body as FormDraft;
    const hd = (await call("POST", "/api/form-drafts", { kind: "hire", title: "佐藤 結衣", data: {} }))
      .body as FormDraft;
    const dep = await call("POST", "/api/departments", { name: "調査部", domain: "市場", draftId: hd.id });
    expect(dep.status).toBe(201);
    expect((await list("hire")).map((x) => x.id)).toContain(hd.id);
    await call("POST", "/api/departments", { name: "調査二部", domain: "市場", draftId: dd.id });
    expect((await list("department")).map((x) => x.id)).not.toContain(dd.id);
    const hired = await call("POST", "/api/employees", {
      departmentId: null,
      name: "佐藤 結衣",
      kana: "さとう ゆい",
      handle: "yui",
      position: "member",
      roleId: "role_research",
      model: "haiku",
      effort: "low",
      skill: "",
      appearance: generateLook({ gender: "女性" }, 7),
      draftId: hd.id,
    });
    expect(hired.status).toBe(201);
    expect(await list("hire")).toEqual([]);
    // 下書きがもうなくても作成はできる
    expect((await call("POST", "/api/departments", { name: "調査三部", domain: "市場", draftId: dd.id })).status).toBe(
      201,
    );
    const org = (await call("GET", "/api/org")).body as Org;
    expect(org.departments.filter((x) => x.name.startsWith("調査")).length).toBe(3);
  });

  it("下書きに書いた機密値は、保存する時点で伏せる", async () => {
    const d = (
      await call("POST", "/api/form-drafts", {
        kind: "project",
        title: `鍵 ${ANTHROPIC}`,
        data: { body: `キーは ${ANTHROPIC} です` },
      })
    ).body as FormDraft;
    expect(d.title).toBe("鍵 ［機密］");
    expect(d.data).toEqual({ body: "キーは ［機密］ です" });
    expect(JSON.stringify(store.db.prepare("SELECT * FROM form_drafts").all())).not.toContain(ANTHROPIC);
  });
});
