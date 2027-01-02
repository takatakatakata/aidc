import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrations, openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import { createProject, Engine, queries, requestProject, setProjectFence } from "../src/index.ts";
import { capabilityList } from "../src/permissions.ts";
import { managerPrompt, memberSystem } from "../src/prompts.ts";
import { serveFolder } from "../src/serve-folder.ts";
import { toolsOf } from "../src/tools.ts";
import { TurnConnector } from "./turns.ts";

// 画面を動かして確かめること（要件 Q109、v0.169）：AIDC の道具はなく、Playwright などのプラグインか MCP で行う

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "aidc-browser-"));
  mkdirSync(join(root, "game"));
  writeFileSync(join(root, "game", "index.html"), "<!doctype html><p id=out>0</p>");
  writeFileSync(join(root, "note.md"), "# メモ");
  return root;
}

describe("画面を動かして確かめる", () => {
  it("作業フォルダを配る仕組みは、作業フォルダの中のファイルだけを返す", async () => {
    const root = workspace();
    mkdirSync(join(root, "dist"));
    writeFileSync(join(root, "dist", "index.html"), "<p>dist</p>");
    writeFileSync(join(root, "dist", "main.js"), "export const x = 1;");
    const outside = mkdtempSync(join(tmpdir(), "aidc-outside-"));
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
    const { server, port } = await serveFolder(root);
    try {
      const get = async (p: string) => {
        const r = await fetch(`http://127.0.0.1:${port}${p}`);
        return { status: r.status, type: r.headers.get("content-type"), text: await r.text() };
      };
      expect(await get("/dist/")).toMatchObject({ status: 200, text: "<p>dist</p>" });
      expect(await get("/dist/main.js")).toMatchObject({ status: 200, type: "text/javascript; charset=utf-8" });
      expect((await get("/link.txt")).status).toBe(404);
      expect((await get("/%2e%2e/%2e%2e/etc/hosts")).status).toBe(404);
      expect((await get("/nothing.html")).status).toBe(404);
      const post = await fetch(`http://127.0.0.1:${port}/dist/index.html`, { method: "POST" });
      expect(post.status).toBe(405);
    } finally {
      server.close();
    }
  });

  it("データの移行：Bash を許していた部署・部長・アプリ全体の設定に、ブラウザでの確認を足す", () => {
    const store = openStore(":memory:");
    const db = store.db;
    const m = migrations.find((x) => x.version === 19);
    if (!m) throw new Error("移行がありません");
    new Engine({
      seed: "sample",
      store,
      agent: new TurnConnector({}),
      dataDir: mkdtempSync(join(tmpdir(), "aidc-browser-m-")),
      manual: true,
    });
    const dept = queries.org(db).departments[0];
    db.prepare("UPDATE departments SET allowed = ? WHERE id = ?").run('["web","command"]', dept?.id ?? "");
    db.prepare("UPDATE employees SET decision_range = ? WHERE id = ?").run('["web","command"]', dept?.managerId ?? "");
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('access.capabilities', 'web,command')").run();
    db.exec(m.sql);
    db.exec(m.sql); // 2回行っても重ならない
    const row = db.prepare("SELECT allowed FROM departments WHERE id = ?").get(dept?.id ?? "") as { allowed: string };
    expect(JSON.parse(row.allowed)).toEqual(["web", "command", "browser"]);
    const mgr = db.prepare("SELECT decision_range FROM employees WHERE id = ?").get(dept?.managerId ?? "") as {
      decision_range: string;
    };
    expect(JSON.parse(mgr.decision_range)).toEqual(["web", "command", "browser"]);
    const set = db.prepare("SELECT value FROM settings WHERE key = 'access.capabilities'").get() as { value: string };
    expect(set.value).toBe("web,command,browser");
    // Bash を許していないところには足さない
    db.prepare("UPDATE departments SET allowed = ? WHERE id = ?").run('["web"]', dept?.id ?? "");
    db.prepare("UPDATE settings SET value = 'web' WHERE key = 'access.capabilities'").run();
    db.exec(m.sql);
    expect(
      (db.prepare("SELECT allowed FROM departments WHERE id = ?").get(dept?.id ?? "") as { allowed: string }).allowed,
    ).toBe('["web"]');
    expect(
      (db.prepare("SELECT value FROM settings WHERE key = 'access.capabilities'").get() as { value: string }).value,
    ).toBe("web");
  });

  it("前に持たせていた権限は読み飛ばし、ほかの権限は残す。道具の一覧にも出さない", () => {
    expect(capabilityList('["web","command","browser","install"]')).toEqual(["web", "command", "install"]);
    for (const role of ["manager", "member"] as const)
      expect(toolsOf({ role, employeeId: "", runId: "", agentRunId: "" }).map((t) => t.name)).not.toContain(
        "check_in_browser",
      );
  });

  it("部長とメンバーに、プラグインか MCP での確かめ方を伝える。サーバーを立てられない「強化」では、確かめていないと報告させる", () => {
    const store = openStore(":memory:");
    const { ctx } = new Engine({
      seed: "sample",
      store,
      agent: new TurnConnector({}),
      dataDir: mkdtempSync(join(tmpdir(), "aidc-screen-")),
      manual: true,
    });
    const dept = queries.org(store.db).departments[0];
    const id = createProject(ctx, { title: "ゲーム", body: "作る", goal: "遊べる", completionApproval: false });
    requestProject(ctx, id, dept?.id, 1);
    const runId = queries.project(store.db, id)?.run?.id ?? "";
    const member = queries.org(store.db).employees.find((e) => e.position === "member");
    const text = memberSystem(store.db, member?.id ?? "", dept?.id ?? "").text;
    expect(text).toContain("python3 -m http.server $PORT --bind 127.0.0.1");
    expect(text).toContain("browser_run_code_unsafe は使いません");
    expect(text).toContain("isolatedContext");
    expect(text).toContain("付けるときは .aidc-cache/playwright/名前.png と書きます");
    expect(text).not.toContain("check_in_browser");
    const boss = () => managerPrompt(store.db, runId, "");
    expect(boss()).toContain("画面を動かして確かめるときは");
    setProjectFence(ctx, id, "standard");
    expect(boss()).toContain("あなたが自分で確かめるとき");
    expect(boss()).not.toContain("画面を動かして確かめるときは");
  });
});
