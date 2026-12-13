import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrations, openStore } from "@aidc/store";
import { describe, expect, it } from "vitest";
import {
  type BrowserCheckResult,
  BrowserInputError,
  checkInBrowser,
  chromePath,
  keyInfo,
  normalizeInput,
  resultText,
} from "../src/browser.ts";
import { createProject, Engine, queries, requestProject } from "../src/index.ts";
import { handleRpc } from "../src/mcp.ts";
import { workspaceDir } from "../src/ops.ts";
import { toolsFor } from "../src/permissions.ts";
import { type Caller, callTool, callToolAsync } from "../src/tools.ts";
import { TurnConnector } from "./turns.ts";

// ブラウザでの確認（要件 Q109）：作業フォルダの HTML を AIDC が sandbox の外の Chrome で開いて確かめる

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "aidc-browser-"));
  mkdirSync(join(root, "game"));
  writeFileSync(join(root, "game", "index.html"), "<!doctype html><p id=out>0</p>");
  writeFileSync(join(root, "note.md"), "# メモ");
  return root;
}

describe("ブラウザでの確認：入力", () => {
  it("作業フォルダの中の HTML だけを開け、手順の誤りは直し方を返す", () => {
    const root = workspace();
    const ok = normalizeInput(root, {
      file: "game/index.html",
      suffix: "#debug",
      width: 99999,
      steps: [{ wait: 999 }, { key: "ArrowUp", action: "down" }, { screenshot: "a/../b.png" }, { reload: true }],
    });
    expect(ok).toMatchObject({ file: "game/index.html", suffix: "#debug", width: 2000, height: 800 });
    expect(ok.steps).toEqual([
      { wait: 60 },
      { key: "ArrowUp", action: "down", modifiers: [] },
      { screenshot: "b.png" },
      { reload: true },
    ]);
    const bad = (v: Record<string, unknown>) => () => normalizeInput(root, v);
    expect(bad({})).toThrow(BrowserInputError);
    expect(bad({ file: "../x.html" })).toThrow(/ありません|外/);
    expect(bad({ file: "note.md" })).toThrow(/HTML/);
    expect(bad({ file: "game/index.html", suffix: "debug" })).toThrow(/\? か #/);
    expect(bad({ file: "game/index.html", steps: [{ key: "F13" }] })).toThrow(/1 番目：使えないキー/);
    expect(bad({ file: "game/index.html", steps: [{ screenshot: "a.jpg" }] })).toThrow(/\.png/);
    expect(bad({ file: "game/index.html", steps: [{ jump: 1 }] })).toThrow(/どれか/);
  });

  it("キーは矢印・空白・Enter・修飾キー・英数字1文字を扱う", () => {
    expect(keyInfo("Space")).toMatchObject({ key: " ", code: "Space", keyCode: 32 });
    expect(keyInfo("Meta")).toMatchObject({ code: "MetaLeft", keyCode: 91 });
    expect(keyInfo("a")).toMatchObject({ code: "KeyA", keyCode: 65, text: "a" });
    expect(keyInfo("7")).toMatchObject({ code: "Digit7", text: "7" });
    expect(keyInfo("F1")).toBeUndefined();
  });

  it("結果の文章に、版・エラー・止めた通信・画面の写しを入れる", () => {
    const r: BrowserCheckResult = {
      version: "Chrome 158.0.0.0",
      url: "file:///w/game/index.html",
      steps: ["開いた：game/index.html"],
      console: [],
      errors: ["例外：Error: boom"],
      blocked: ["https://example.com/"],
      shots: ["browser-check/a.png"],
      timedOut: false,
    };
    const t = resultText(r);
    expect(t).toContain("Chrome 158.0.0.0");
    expect(t).toContain("【ページのエラー】1件");
    expect(t).toContain("【コンソールの出力（エラー以外）】0件");
    expect(t).toContain("https://example.com/");
    expect(t).toContain("browser-check/a.png");
  });
});

describe("ブラウザでの確認：権限と道具", () => {
  function setup() {
    const store = openStore(":memory:");
    const calls: string[] = [];
    const engine = new Engine({
      seed: "sample",
      store,
      agent: new TurnConnector({}),
      dataDir: mkdtempSync(join(tmpdir(), "aidc-browser-e-")),
      replayScenario: "t",
      manual: true,
      checkInBrowser: async (_root, input) => {
        calls.push(input.file);
        return {
          version: "Chrome 1.0",
          url: `file://${input.path}`,
          steps: ["開いた"],
          console: [],
          errors: [],
          blocked: [],
          shots: [],
          timedOut: false,
        };
      },
    });
    const dept = queries.org(store.db).departments[0];
    const id = createProject(engine.ctx, { title: "ゲーム", body: "作る", goal: "遊べる", completionApproval: false });
    requestProject(engine.ctx, id, dept?.id, 1);
    const runId = queries.project(store.db, id)?.run?.id ?? "";
    const root = workspaceDir(engine.ctx, runId);
    writeFileSync(join(root, "index.html"), "<p>x</p>");
    const member = queries.org(store.db).employees.find((e) => e.position === "member");
    const caller = (browser: boolean): Caller => ({
      role: "member",
      employeeId: member?.id ?? "",
      runId,
      agentRunId: "",
      browser,
    });
    return { db: store.db, ctx: engine.ctx, runId, caller, calls };
  }

  it("権限があるときだけ道具の一覧に出し、ないときは申請を案内する", async () => {
    const s = setup();
    const names = async (browser: boolean) => {
      const r = await handleRpc(s.ctx, s.caller(browser), { jsonrpc: "2.0", id: 1, method: "tools/list" });
      return ((r?.result as { tools?: { name: string }[] } | undefined)?.tools ?? []).map((t) => t.name);
    };
    expect(await names(true)).toContain("check_in_browser");
    expect(await names(false)).not.toContain("check_in_browser");
    const no = await callToolAsync(s.ctx, s.caller(false), "check_in_browser", { file: "index.html" });
    expect(no).toMatchObject({ isError: true });
    expect(no.text).toMatch(/request_permission で browser/);
    expect(s.calls).toEqual([]);
    // 同期の入口からは呼べない（Chrome を待つため）
    expect(callTool(s.ctx, s.caller(true), "check_in_browser", { file: "index.html" })).toMatchObject({
      isError: true,
    });
  });

  it("権限があれば作業フォルダの HTML を開き、業務履歴に残す。作業フォルダの外は開かない", async () => {
    const s = setup();
    const r = await handleRpc(s.ctx, s.caller(true), {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "check_in_browser", arguments: { file: "index.html" } },
    });
    const res = r?.result as { content: { text: string }[]; isError: boolean };
    expect(res.isError).toBe(false);
    expect(res.content[0]?.text).toContain("Chrome 1.0");
    expect(s.calls).toEqual(["index.html"]);
    const h = s.db.prepare("SELECT summary FROM history WHERE kind = 'tool:check_in_browser'").all() as {
      summary: string;
    }[];
    expect(h[0]?.summary).toMatch(/ブラウザで確かめた：index.html/);
    const out = await callToolAsync(s.ctx, s.caller(true), "check_in_browser", { file: "../../x.html" });
    expect(out.isError).toBe(true);
    expect(s.calls).toHaveLength(1);
  });

  it("権限 browser は道具を渡す印になり、アプリ全体で止めると渡さない", () => {
    const s = setup();
    expect(toolsFor(s.db, s.runId, ["browser"])).toMatchObject({ browser: true, sandbox: false, tools: [] });
    s.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('access.capabilities', 'web,command')").run();
    expect(toolsFor(s.db, s.runId, ["browser"]).browser).toBe(false);
  });

  it("データの移行：コマンド実行を許していた部署・部長・アプリ全体の設定に、ブラウザでの確認を足す", () => {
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
    // コマンド実行を許していないところには足さない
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
});

// 実際の Chrome を起動する（この Mac に Chrome があるときだけ。配布物を作る CI では行わない）
describe.skipIf(!chromePath() || process.env.CI)("ブラウザでの確認：実際の Chrome", () => {
  it("キー・クリック・保存・読み込み直しを行い、エラーと止めた通信を返し、画面の写しを作業フォルダに置く", async () => {
    // 同じ利用者の AIDC が並んで動いていることがあるので、この試験で増えたものだけを見る
    const profiles = () => readdirSync(tmpdir()).filter((f) => f.startsWith("aidc-chrome-"));
    const before = new Set(profiles());
    const root = workspace();
    writeFileSync(
      join(root, "game", "index.html"),
      `<!doctype html><html><body style="margin:0;background:#123">
<p id="out">-</p><img src="https://example.com/x.png"><img src="file:///etc/hosts">
<script>
const keys = [];
addEventListener("keydown", (e) => { keys.push(e.key + (e.metaKey ? "+meta" : "")); out.textContent = keys.join(","); });
addEventListener("click", (e) => { out.textContent += " click" + e.clientX; });
localStorage.setItem("n", String((Number(localStorage.getItem("n")) || 0) + 1));
console.log("hash", location.hash);
setTimeout(() => { throw new Error("boom"); }, 50);
</script></body></html>`,
    );
    const input = normalizeInput(root, {
      file: "game/index.html",
      suffix: "#debug",
      width: 400,
      height: 300,
      steps: [
        { wait: 0.2 },
        { key: "ArrowUp" },
        { key: "Meta", action: "down" },
        { key: "a" },
        { key: "Meta", action: "up" },
        { click: [100, 100] },
        { text: "#out" },
        { reload: true },
        { eval: "localStorage.getItem('n')" },
        { screenshot: "first.png" },
      ],
    });
    const r = await checkInBrowser(root, input);
    expect(r.version).toMatch(/^Chrome \d+\./);
    expect(r.steps.join("\n")).toContain("#out の文字：ArrowUp,Meta,a+meta click100");
    expect(r.steps.join("\n")).toContain("式の結果：2");
    expect(r.errors.join("\n")).toContain("boom");
    expect(r.console.join("\n")).toContain("hash #debug");
    expect(r.blocked).toEqual(expect.arrayContaining(["https://example.com/x.png", "file:///etc/hosts"]));
    expect(r.shots).toEqual(["browser-check/first.png"]);
    const png = readFileSync(join(root, "browser-check", "first.png"));
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    // 使い捨てのプロフィールは消える
    expect(profiles().filter((f) => !before.has(f))).toEqual([]);
  }, 60_000);
});
