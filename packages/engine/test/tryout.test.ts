import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, get } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "@aidc/store";
import { afterEach, describe, expect, it } from "vitest";
import { fenceProfile, nodeReadable, realNode, runFenced } from "../src/fence.ts";
import { createProject, Engine, queries, requestProject } from "../src/index.ts";
import { createCeoRequest, workspaceDir } from "../src/ops.ts";
import { ownTmpDir } from "../src/temp.ts";
import { type Caller, callToolAsync } from "../src/tools.ts";
import {
  endTry,
  findLaunches,
  launchCheckText,
  normalizeLaunch,
  sendTryNote,
  startTry,
  Tryouts,
  tryInfo,
} from "../src/tryout.ts";
import { TurnConnector } from "./turns.ts";

// 動かしてみる（要件 Q122）：成果の写しをサンドボックスの中で組み立て、できたものだけをこの Mac の中だけで配る

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `aidc-${name}-`)));
const put = (root: string, files: Record<string, string>) => {
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), body);
  }
  return root;
};
const node = async () => (await realNode()) ?? process.execPath;

describe("動かしてみる：サンドボックス", () => {
  it("すべてを断ったうえで、書ける場所を1つだけ許す。決まりの文に入れられない名前は断る", () => {
    const p = fenceProfile({ work: "/w", readable: ["/n"] });
    expect(p).toContain("(deny default)");
    expect(p.match(/file-write\* \(subpath/g)).toEqual(["file-write* (subpath"]);
    expect(p).toContain('(allow file-read* file-write* (subpath "/w"))');
    expect(p).not.toMatch(/network-outbound|remote ip|\(allow default/);
    expect(() => fenceProfile({ work: '/w")(allow default)("', readable: [] })).toThrow();
  });

  it("node の置き場がホームフォルダを含むときは、node と npm だけを読ませる", () => {
    expect(nodeReadable("/Users/a/.volta/node/26/bin/node", "/Users/a")).toEqual(["/Users/a/.volta/node/26"]);
    expect(nodeReadable("/Users/a/bin/node", "/Users/a")).toEqual(["/Users/a/bin/node", "/Users/a/lib/node_modules"]);
    expect(nodeReadable("/bin/node", "/Users/a")).toEqual(["/bin/node", "/lib/node_modules"]);
  });

  it("サンドボックスの中からは、外に書けず、ほかのファイルを読めず、この Mac の中へも通信できない", async () => {
    const work = temp("fence");
    const other = put(temp("other"), { "secret.txt": "ひみつの中身" });
    let hits = 0;
    const server = createServer((_q, r) => {
      hits++;
      r.end();
    });
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    const port = (server.address() as AddressInfo).port;
    const script = `
      const fs = require("node:fs");
      const say = (k, f) => { try { f(); console.log(k + ":できた"); } catch (e) { console.log(k + ":" + e.code); } };
      say("中に書く", () => fs.writeFileSync("ok.txt", "1"));
      say("外に書く", () => fs.writeFileSync(${JSON.stringify(join(other, "x"))}, "1"));
      say("外を読む", () => fs.readFileSync(${JSON.stringify(join(other, "secret.txt"))}));
      say("外にあるか", () => fs.statSync(${JSON.stringify(join(other, "secret.txt"))}));
      say("ホーム", () => fs.readdirSync(${JSON.stringify(homedir())}));
      console.log("値:" + (process.env.AIDC_TEST_SECRET ?? "無い"));
      fetch("http://127.0.0.1:${port}/").then(() => console.log("通信:できた"), (e) => console.log("通信:" + e.cause.code));`;
    process.env.AIDC_TEST_SECRET = "x";
    try {
      put(work, { "t.js": script });
      const r = await runFenced({ work, cwd: work, command: "node t.js", node: await node(), timeoutMs: 20_000 });
      expect(r.output).toContain("中に書く:できた");
      expect(r.output).toContain("外に書く:EPERM");
      expect(r.output).toContain("外を読む:EPERM");
      expect(r.output).toContain("外にあるか:EPERM");
      expect(r.output).toContain("ホーム:EPERM");
      expect(r.output).toContain("値:無い");
      expect(r.output).toContain("通信:EPERM");
      expect(r.code).toBe(0);
      expect(hits).toBe(0);
      expect(existsSync(join(other, "x"))).toBe(false);
    } finally {
      delete process.env.AIDC_TEST_SECRET;
      server.close();
    }
  }, 30_000);

  it("時間切れで止め、裏に残したもの（別のグループにしたものも）を残さない", async () => {
    const work = temp("fence-bg");
    put(work, {
      "bg.js": `require("node:child_process").spawn(process.execPath, ["-e", "setInterval(()=>{},1000)", "aidc-bg-${process.pid}"], { detached: true, stdio: "ignore" }).unref(); setInterval(()=>{}, 1000);`,
    });
    const r = await runFenced({ work, cwd: work, command: "node bg.js", node: await node(), timeoutMs: 1500 });
    expect(r).toMatchObject({ code: null, timedOut: true });
    await new Promise((ok) => setTimeout(ok, 300));
    const ps = execFileSync("/bin/ps", ["-axo", "command"], { encoding: "utf8" });
    expect(ps.split("\n").filter((l) => l.includes(`aidc-bg-${process.pid}`))).toEqual([]);
  }, 20_000);
});

describe("動かしてみる：動かし方", () => {
  it("組み立てるもの（Expo・Vite）を先に、そのまま開けるページをあとに並べる", () => {
    const root = put(temp("find"), {
      "game/index.html": "<title>くらげ</title>",
      "app/package.json": JSON.stringify({
        name: "app",
        dependencies: { expo: "1", "react-native-web": "1", "react-dom": "1" },
      }),
      "app/app.json": JSON.stringify({ expo: { name: "くらげタップ" } }),
      "web/package.json": JSON.stringify({ name: "web", scripts: { build: "x" }, devDependencies: { vite: "1" } }),
      "web/index.html": "<title>中の入口</title>",
      "node_modules/x/index.html": "x",
      ".aidc/work/1/index.html": "x",
      "browser-check/index.html": "x",
    });
    const r = findLaunches(root);
    expect(r.note).toBeNull();
    expect(r.launches.map((l) => [l.title, l.folder, l.device, l.output])).toEqual([
      ["くらげタップ", "app", "iphone", "dist"],
      ["web", "web", "pc", "dist"],
      ["くらげ", "game", "pc", "."],
    ]);
    expect(r.launches.every((l) => l.from === "found")).toBe(true);
  });

  it("動かせないときは理由を示す。見分けられないときは何も示さない", () => {
    const pkg = (deps: object) => JSON.stringify({ name: "s", dependencies: deps });
    expect(findLaunches(put(temp("f1"), { "package.json": pkg({ next: "1" }) })).note).toContain("サーバーが要る");
    expect(findLaunches(put(temp("f2"), { "package.json": pkg({ expo: "1" }) })).note).toContain("Web 版の部品");
    expect(findLaunches(put(temp("f3"), { "README.md": "x" }))).toEqual({ launches: [], note: null });
  });

  it("入力は、作業フォルダからの相対の場所と、1行のコマンドだけを受け取る", () => {
    expect(normalizeLaunch({ title: " ゲーム ", folder: "./game/", device: "iphone" })).toEqual({
      title: "ゲーム",
      folder: "game",
      command: "",
      output: ".",
      device: "iphone",
      from: "manager",
    });
    expect(() => normalizeLaunch({ title: "x", folder: "../y" })).toThrow(/相対/);
    expect(() => normalizeLaunch({ title: "x", folder: "/etc" })).toThrow(/相対/);
    expect(() => normalizeLaunch({ title: "x", command: "a\nb", output: "dist" })).toThrow(/1行/);
    expect(() => normalizeLaunch({ title: "x", command: "npm run build" })).toThrow(/output/);
    expect(() => normalizeLaunch({})).toThrow(/title/);
  });
});

describe("動かしてみる：添えたときの返事", () => {
  it("確かめた範囲だけを言い、iPhone のプロジェクトは組み立てていないことを伝える", () => {
    const base = { title: "ゲーム", output: ".", device: "iphone", from: "manager" } as const;
    expect(launchCheckText({ ...base, folder: "app", command: "npm run build" })).toMatch(/組み立てられ/);
    const files = launchCheckText({ ...base, folder: "build/web", command: "" });
    expect(files).toMatch(/ファイルがそろっている/);
    expect(files).toMatch(/組み立てはしていません/);
    const project = launchCheckText({ ...base, folder: "ios/Game.xcodeproj", command: "", kind: "ios" });
    expect(project).toMatch(/Xcode のプロジェクトの形/);
    expect(project).toMatch(/まだ組み立てていません/);
    expect(project).not.toMatch(/組み立てられることを確かめ/);
    expect(launchCheckText({ ...base, folder: "Game.app", command: "", kind: "ios" })).toMatch(/アプリの中身/);
  });
});

describe("動かしてみる：プロジェクトで動かす", () => {
  const engines: Engine[] = [];
  afterEach(async () => {
    for (const e of engines.splice(0)) await e.stop();
  });

  function setup() {
    const store = openStore(":memory:");
    const dataDir = temp("try-data");
    const engine = new Engine({
      seed: "sample",
      store,
      agent: new TurnConnector({}),
      dataDir,
      replayScenario: "t",
      manual: true,
    });
    engines.push(engine);
    const dept = queries.org(store.db).departments[0];
    const make = (title: string) => {
      const id = createProject(engine.ctx, { title, body: "作る", goal: "遊べる", completionApproval: false });
      requestProject(engine.ctx, id, dept?.id, 1);
      const runId = queries.project(store.db, id)?.run?.id ?? "";
      return { id, runId, root: workspaceDir(engine.ctx, runId) };
    };
    const p = make("ゲーム");
    const manager: Caller = { agentRunId: "a", employeeId: dept?.managerId ?? "", runId: p.runId, role: "manager" };
    const phase = (v: string, id = p.runId) =>
      store.db.prepare("UPDATE project_runs SET phase = ? WHERE id = ?").run(v, id);
    const until = async (states: string[], id = p.id) => {
      for (let i = 0; i < 400; i++) {
        const s = tryInfo(engine.ctx, id).session;
        if (s && states.includes(s.state)) return s;
        await new Promise((ok) => setTimeout(ok, 50));
      }
      throw new Error("動きませんでした");
    };
    return { store, engine, dataDir, make, manager, phase, until, ...p };
  }
  const left = () => readdirSync(ownTmpDir()).filter((f) => f.startsWith(`aidc-try-${process.pid}-`));

  it("終わったプロジェクトのページを配り、終えると写しも住所も残さない。次も同じ番号で配る", async () => {
    const s = setup();
    put(s.root, { "game/index.html": "<title>くらげ</title>", "game/js/a.js": "1" });
    // 作りかけのうちは、見分けた候補を出さない
    expect(tryInfo(s.engine.ctx, s.id)).toMatchObject({ launches: [], canSend: true });
    s.phase("completed");
    expect(tryInfo(s.engine.ctx, s.id)).toMatchObject({ launches: [{ title: "くらげ" }], canSend: false });
    startTry(s.engine.ctx, s.id, 0);
    const a = await s.until(["ready"]);
    expect(a.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(await (await fetch(`${a.url}js/a.js`)).text()).toBe("1");
    await endTry(s.engine.ctx, s.id);
    expect(left()).toEqual([]);
    await expect(fetch(String(a.url))).rejects.toThrow();
    startTry(s.engine.ctx, s.id, 0);
    expect((await s.until(["ready"])).url).toBe(a.url);
    expect(s.store.db.prepare("SELECT count(*) AS n FROM history WHERE kind = 'project_tried'").get()).toMatchObject({
      n: 2,
    });
  });

  it("同時に動かすのは1つ。AIDC を終えると、写しを残さない", async () => {
    const s = setup();
    s.phase("completed");
    const q = s.make("別のゲーム");
    for (const r of [s.root, q.root]) put(r, { "index.html": "<title>a</title>" });
    s.phase("completed", q.runId);
    startTry(s.engine.ctx, s.id, 0);
    await s.until(["ready"]);
    expect(tryInfo(s.engine.ctx, q.id).other).toBe("ゲーム");
    expect(() => startTry(s.engine.ctx, q.id, 0)).toThrow(/「ゲーム」を動かしています/);
    await s.engine.stop();
    expect(left()).toEqual([]);
  });

  it("スマホ・タブレットからも始められ、どの端末からかを残す", async () => {
    const s = setup();
    put(s.root, { "index.html": "x" });
    s.phase("completed");
    const info = startTry({ ...s.engine.ctx, device: "スマホ（iPhone）" }, s.id, 0);
    expect(info.session?.by).toBe("スマホ（iPhone）");
    await s.until(["ready"]);
    expect(s.store.db.prepare("SELECT device FROM history WHERE kind = 'project_tried'").get()).toMatchObject({
      device: "スマホ（iPhone）",
    });
  });

  const built = (root: string, js: string) =>
    put(root, {
      "app/package.json": JSON.stringify({ name: "app", scripts: { build: "node build.js" } }),
      "app/node_modules/lib/index.js": "module.exports = 'ライブラリ'",
      "app/build.js": js,
      "app/dist/index.html": "前の組み立ての残り",
    });
  const item = { title: "アプリ", folder: "app", command: "npm run build", output: "dist", device: "iphone" };

  it("部長が添えた動かし方を、実際に組み立てて確かめてから記録する。完了の前でも動かせる", async () => {
    const s = setup();
    built(
      s.root,
      // 設定ファイルを上にたどって探す道具（Vite や Expo）が、利用者のフォルダのファイルに当たって止まらない
      `const fs=require("node:fs"), path=require("node:path");
      for (let d=process.cwd(); d !== path.dirname(d); d=path.dirname(d)) {
        const f = path.join(d, "package.json");
        if (fs.existsSync(f)) fs.readFileSync(f);
      }
      fs.mkdirSync("dist",{recursive:true}); fs.writeFileSync("dist/index.html", "<p>"+require("lib")+"</p>");`,
    );
    put(s.dataDir, { "package.json": "{}" });
    const r = await callToolAsync(s.engine.ctx, s.manager, "set_launch", { items: [item] });
    expect(r.text).toContain("「アプリ」の動かし方を添えました");
    expect(left()).toEqual([]);
    expect(tryInfo(s.engine.ctx, s.id).launches).toMatchObject([{ title: "アプリ", from: "manager" }]);
    startTry(s.engine.ctx, s.id, 0);
    const t = await s.until(["ready", "failed"]);
    expect(t.state).toBe("ready");
    expect(await (await fetch(String(t.url))).text()).toBe("<p>ライブラリ</p>");
    // 中で住所が変わるアプリにも入口を返す。部品が無いときは 404 のまま
    const page = await fetch(`${t.url}detail/1`, { headers: { accept: "text/html" } });
    expect(await page.text()).toBe("<p>ライブラリ</p>");
    expect((await fetch(`${t.url}none.js`)).status).toBe(404);
    // ほかの名前で来た求め（外のページがこの Mac を指させたもの）には返さない
    const port = new URL(String(t.url)).port;
    const other = await new Promise((ok, ng) =>
      get({ port, host: "127.0.0.1", headers: { host: `example.com:${port}` } }, (res) => ok(res.statusCode)).on(
        "error",
        ng,
      ),
    );
    expect(other).toBe(403);
    // 成果は変わらず、写し（node_modules を含む）は組み立てのあと残らない
    expect(readFileSync(join(s.root, "app/dist/index.html"), "utf8")).toBe("前の組み立ての残り");
    const [work] = left();
    expect(readdirSync(join(ownTmpDir(), String(work)))).toEqual(["site"]);
  }, 30_000);

  it("組み立てられない動かし方は、理由と出力を返し、記録しない", async () => {
    const s = setup();
    const call = (i: object) => callToolAsync(s.engine.ctx, s.manager, "set_launch", { items: [i] });
    built(s.root, `console.error("部品がありません"); process.exit(2)`);
    const failed = await call(item);
    expect(failed.isError).toBe(true);
    expect(failed.text).toContain("組み立てに失敗しました");
    expect(failed.text).toContain("部品がありません");
    // 前の組み立ての残りを、成功と取り違えない
    built(s.root, "");
    expect((await call(item)).text).toContain("組み立てたもの（dist）が見つかりません");
    // 外を指すリンクを配らない
    built(s.root, `require("node:fs").symlinkSync(${JSON.stringify(homedir())}, "dist")`);
    expect((await call(item)).text).toContain("見つかりません");
    expect((await call({ ...item, folder: "none" })).text).toContain("フォルダがありません");
    symlinkSync(temp("outside"), join(s.root, "out-link"));
    expect((await call({ ...item, folder: "out-link" })).text).toContain("外のフォルダ");
    expect(tryInfo(s.engine.ctx, s.id).launches).toEqual([]);
    expect(left()).toEqual([]);
    const member = { ...s.manager, role: "member" as const };
    expect((await callToolAsync(s.engine.ctx, member, "set_launch", { items: [item] })).isError).toBe(true);
  }, 60_000);

  it("気づいたことは、進行中のプロジェクトの部屋に、画面の写しを添えて送る", () => {
    const s = setup();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]).toString("base64");
    sendTryNote(s.engine.ctx, s.id, { text: "得点が見えない", shot: png });
    const [file] = readdirSync(join(s.root, ".aidc", "CEOの写し"));
    const last = s.store.db.prepare("SELECT body FROM messages ORDER BY rowid DESC LIMIT 1").get() as { body: string };
    expect(last.body).toContain("得点が見えない");
    expect(last.body).toContain(`.aidc/CEOの写し/${file}`);
    expect(() => sendTryNote(s.engine.ctx, s.id, { text: " " })).toThrow(/書いてください/);
    expect(() => sendTryNote(s.engine.ctx, s.id, { text: "a", shot: "AAAA" })).toThrow(/読めません/);
    s.phase("completed");
    expect(() => sendTryNote(s.engine.ctx, s.id, { text: "a" })).toThrow(/新しいプロジェクト/);
  });

  it("完了の承認を待っている間は、差し戻す指摘として送る。先に対応されていれば受け付けない", () => {
    const s = setup();
    const id = createCeoRequest(s.engine.ctx, {
      runId: s.runId,
      departmentId: queries.org(s.store.db).departments[0]?.id ?? "",
      fromId: s.manager.employeeId,
      kind: "completion_approval",
      title: "完了の承認",
      body: "できました",
    });
    s.phase("completion_review");
    const approval = tryInfo(s.engine.ctx, s.id).approval;
    expect(approval?.id).toBe(id);
    sendTryNote(s.engine.ctx, s.id, { text: "題を大きく", approval: approval ?? undefined });
    expect(queries.requests(s.store.db, { id })[0]).toMatchObject({ status: "returned" });
    expect(queries.project(s.store.db, s.id)?.run?.phase).toBe("running");
    expect(tryInfo(s.engine.ctx, s.id).approval).toBeNull();
    expect(() => sendTryNote(s.engine.ctx, s.id, { text: "題を大きく", approval: approval ?? undefined })).toThrow(
      /対応済み/,
    );
  });

  it("前の AIDC が残した写しは、次の起動で片付ける。動いている AIDC のものには触れない", async () => {
    const tmp = temp("try-left");
    put(tmp, { "aidc-try-111-a/app/x": "1", "aidc-try-222-b/app/x": "1", "other/x": "1" });
    const t = new Tryouts({ tmp, onChange: () => {} });
    await t.cleanLeftovers((pid) => pid === 222);
    expect(readdirSync(tmp).sort()).toEqual(["aidc-try-222-b", "other"]);
  });
});
