import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { openStore } from "@aidc/store";
import { afterEach, describe, expect, it } from "vitest";
import { memoryVault } from "../src/connections.ts";
import {
  distFiles,
  dropExpo,
  EXPO_GO_SDK,
  EXPO_TOKEN_KEY,
  expoAccountView,
  expoInfo,
  fakeExpoTool,
  prepareExpo,
  publishExpo,
  saveExpoAccount,
  stopExpo,
} from "../src/expo-go.ts";
import { createProject, Engine, queries, requestProject, updateSettings } from "../src/index.ts";
import { workspaceDir } from "../src/ops.ts";
import { ownTmpDir } from "../src/temp.ts";
import { TurnConnector } from "./turns.ts";

// Expo Go に届ける（要件 Q122 (8)・Q112・Q114）：サンドボックスの中で iPhone 用に組み立て、CEO が承認したものだけを Expo に送る

const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), `aidc-${name}-`)));
const put = (root: string, files: Record<string, string>) => {
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), body);
  }
  return root;
};
const TOKEN = "expo_0123456789abcdefghijklmnop";

/**
 * Expo のアプリの見本。node_modules/.bin/expo は、本物の `expo export --platform ios` の代わりに、
 * bundle.txt を組み立てたファイルとして書く（npx は、入っている道具を先に使う）
 */
function expoApp(root: string, o: { sdk?: string; bundle?: string; web?: boolean; script?: string } = {}) {
  put(root, {
    "app/package.json": JSON.stringify({
      name: "kurage",
      dependencies: { expo: `~${o.sdk ?? "58.1.4"}`, ...(o.web ? { "react-native-web": "1", "react-dom": "1" } : {}) },
    }),
    "app/app.json": JSON.stringify({
      expo: {
        name: "くらげタップ",
        slug: "kurage-tap",
        orientation: "portrait",
        backgroundColor: "#0B2545",
        plugins: ["./plugin.js"],
        ios: { bundleIdentifier: "x.y" },
        extra: { secret: "社員が書いた値" },
      },
    }),
    "app/bundle.txt": o.bundle ?? "くらげの中身",
    "app/node_modules/expo/package.json": JSON.stringify({ name: "expo", version: o.sdk ?? "58.1.4" }),
    "app/node_modules/.bin/expo": `#!/usr/bin/env node
const fs = require("node:fs");
const out = process.argv[process.argv.indexOf("--output-dir") + 1];
fs.mkdirSync(out + "/_expo/static/js/ios", { recursive: true });
fs.writeFileSync(out + "/_expo/static/js/ios/index-1.hbc", fs.readFileSync("bundle.txt"));
fs.writeFileSync(out + "/metadata.json", JSON.stringify({
  version: 0,
  bundler: "metro",
  fileMetadata: { ios: { bundle: "_expo/static/js/ios/index-1.hbc", assets: [] } },
}));
${o.script ?? ""}
`,
  });
  chmodSync(join(root, "app/node_modules/.bin/expo"), 0o755);
}

describe("Expo Go に届ける", () => {
  const engines: Engine[] = [];
  afterEach(async () => {
    for (const e of engines.splice(0)) await e.stop();
  });

  function setup() {
    const store = openStore(":memory:");
    const tool = fakeExpoTool();
    const vault = memoryVault();
    const engine = new Engine({
      seed: "sample",
      store,
      agent: new TurnConnector({}),
      dataDir: temp("expo-data"),
      replayScenario: "t",
      manual: true,
      expo: tool,
      vault,
    });
    engines.push(engine);
    const dept = queries.org(store.db).departments[0];
    const id = createProject(engine.ctx, { title: "くらげ", body: "作る", goal: "遊べる", completionApproval: false });
    requestProject(engine.ctx, id, dept?.id, 1);
    const runId = queries.project(store.db, id)?.run?.id ?? "";
    store.db.prepare("UPDATE project_runs SET phase = 'completed' WHERE id = ?").run(runId);
    const root = workspaceDir(engine.ctx, runId);
    const until = async (want: (i: ReturnType<typeof expoInfo>) => boolean) => {
      for (let i = 0; i < 400; i++) {
        const info = expoInfo(engine.ctx, id);
        if (want(info)) return info;
        await new Promise((ok) => setTimeout(ok, 50));
      }
      throw new Error(`進みませんでした：${JSON.stringify(expoInfo(engine.ctx, id).job)}`);
    };
    const register = () => saveExpoAccount(engine.ctx, { token: TOKEN, version: 0 });
    const external = (v: string) =>
      updateSettings(engine.ctx, {
        values: { "access.external": v },
        version:
          (store.db.prepare("SELECT max(version) AS v FROM settings_history").get() as { v: number | null }).v ?? 0,
      });
    return { store, engine, tool, vault, id, root, until, register, external };
  }
  const left = () => readdirSync(ownTmpDir()).filter((f) => f.startsWith(`aidc-try-${process.pid}-`));

  it("Expo のアプリなら、Web 版の部品がなくても示す。Expo を登録するまでは届けられない", async () => {
    const t = setup();
    expect(expoInfo(t.engine.ctx, t.id).app).toBeNull();
    expoApp(t.root);
    const info = expoInfo(t.engine.ctx, t.id);
    expect(info).toMatchObject({ app: { title: "くらげタップ", folder: "app" }, sdk: EXPO_GO_SDK, published: null });
    expect(info.blocked).toMatch(/設定 › 外部ツールで Expo を登録/);
    expect(() => prepareExpo(t.engine.ctx, t.id)).toThrow(/Expo を登録/);
  });

  it("トークンは、Expo が受け付けたときだけ保存庫に置く。保存データと業務履歴には残さない", async () => {
    const t = setup();
    await expect(saveExpoAccount(t.engine.ctx, { token: "wrong_0123456789abcdefghij", version: 0 })).rejects.toThrow(
      /受け付けませんでした/,
    );
    expect(expoAccountView(t.engine.ctx).registered).toBe(false);
    const view = await t.register();
    expect(view).toMatchObject({ registered: true, account: "ceo-account", tokenHint: "expo…mnop", version: 1 });
    expect(JSON.stringify(view)).not.toContain(TOKEN);
    expect(t.vault.get(EXPO_TOKEN_KEY)).toBe(TOKEN);
    const dump = JSON.stringify([
      t.store.db.prepare("SELECT * FROM expo_account").all(),
      t.store.db.prepare("SELECT * FROM history").all(),
    ]);
    expect(dump).toContain("ceo-account");
    expect(dump).not.toContain(TOKEN);
    // 版が古い登録は受け付けない
    await expect(saveExpoAccount(t.engine.ctx, { token: TOKEN, version: 0 })).rejects.toThrow(/ほかの端末/);
  });

  it("ビルドして送るものを示し、承認されるまで何も送らない。承認すると、ビルドしたファイルと AIDC が書いた設定だけを送る", async () => {
    const t = setup();
    expoApp(t.root);
    await t.register();
    prepareExpo(t.engine.ctx, t.id);
    const ready = await t.until((i) => i.job?.state === "ready");
    expect(ready.job?.preview).toMatchObject({
      title: "くらげタップ",
      files: 2,
      account: "ceo-account",
      slug: expect.stringMatching(/^aidc-kurage-tap-[0-9a-f]{6}$/),
      create: true,
      install: { version: "28.5.0", mb: 160 },
      replaces: false,
    });
    expect(t.tool.calls).toEqual([]);
    expect(() => publishExpo(t.engine.ctx, t.id, "古い確認")).toThrow(/内容が更新されています/);
    publishExpo(t.engine.ctx, t.id, ready.job?.preview?.id);
    const done = await t.until((i) => !i.job && Boolean(i.published));
    expect(t.tool.calls.map((c) => c.op)).toEqual(["install", "create", "publish"]);
    const pub = t.tool.calls[2];
    expect(pub?.files).toEqual([
      "app.json",
      "dist/_expo/static/js/ios/index-1.hbc",
      "dist/metadata.json",
      "package.json",
    ]);
    const app = (pub?.appJson as { expo: Record<string, unknown> } | undefined)?.expo;
    expect(app).toMatchObject({
      name: "くらげタップ",
      slug: ready.job?.preview?.slug,
      owner: "ceo-account",
      orientation: "portrait",
      backgroundColor: "#0B2545",
      runtimeVersion: `exposdk:${EXPO_GO_SDK}.0.0`,
      updates: { url: expect.stringMatching(/^https:\/\/u\.expo\.dev\/fake-/) },
    });
    // 社員が書いた設定（組み立てに使う道具や、ほかの値）は送らない
    expect(app).not.toHaveProperty("plugins");
    expect(app).not.toHaveProperty("ios");
    expect(JSON.stringify(app)).not.toContain("社員が書いた値");
    // トークンは道具への引数に入れない（環境変数で渡す）
    expect(JSON.stringify(t.tool.calls)).not.toContain(TOKEN);
    expect(done.published).toMatchObject({
      title: "くらげタップ",
      link: "exp://u.expo.dev/update/00000000-0000-0000-0000-000000000001",
      by: null,
    });
    expect(left()).toEqual([]);
    const h = t.store.db.prepare("SELECT summary, device FROM history WHERE kind = 'project_expo_published'").get();
    expect(h).toMatchObject({ device: null, summary: expect.stringContaining("送り先：ceo-account") });
  });

  it("届け直すと、Expo の側のプロジェクトはそのまま使い、前に届けたものを消す。スマホから届けたら端末を残す", async () => {
    const t = setup();
    expoApp(t.root);
    await t.register();
    for (const device of [undefined, "スマホ（iPhone）"]) {
      const ctx = { ...t.engine.ctx, device };
      prepareExpo(ctx, t.id);
      const r = await t.until((i) => i.job?.state === "ready");
      publishExpo(ctx, t.id, r.job?.preview?.id);
      await t.until((i) => !i.job);
    }
    expect(t.tool.calls.map((c) => `${c.op}:${c.args[0] ?? ""}`).filter((c) => !c.startsWith("publish"))).toEqual([
      "install:",
      "create:ceo-account",
      "remove:group-1",
    ]);
    expect(expoInfo(t.engine.ctx, t.id).published).toMatchObject({ by: "スマホ（iPhone）" });
  });

  it("鍵や機密値の形の文字が入っていれば届けない", async () => {
    const t = setup();
    expoApp(t.root, { bundle: `const key = "ghp_${"a".repeat(36)}";` });
    await t.register();
    prepareExpo(t.engine.ctx, t.id);
    const f = await t.until((i) => i.job?.state === "failed");
    expect(f.job?.error).toMatch(/GitHub のトークン.*公開しません/);
    expect(t.tool.calls).toEqual([]);
    expect(left()).toEqual([]);
  });

  it("ビルドしたファイルに、外を指すシンボリックリンクがあれば、リンクの先を読まずに届けない", async () => {
    const t = setup();
    // サンドボックスの外の、秘密の値が入ったフォルダ。読めないようにしておき、たどれば調べの途中で落ちるようにする
    const outside = put(temp("expo-outside"), { id_rsa: `ghp_${"b".repeat(36)}` });
    await t.register();
    try {
      chmodSync(outside, 0o000);
      for (const [script, name] of [
        [`fs.symlinkSync(${JSON.stringify(outside)}, out + "/home");`, "home"],
        [`fs.symlinkSync(${JSON.stringify(join(outside, "id_rsa"))}, out + "/_expo/key.hbc");`, "_expo/key.hbc"],
      ] as const) {
        expoApp(t.root, { script });
        prepareExpo(t.engine.ctx, t.id);
        const f = await t.until((i) => i.job?.state === "failed");
        expect(f.job?.error).toBe(
          `ビルドしたファイルの中に、シンボリックリンク（${name}）があるため、公開しません。部署に、ビルドしたものにリンクを入れないよう依頼してください`,
        );
        expect(t.tool.calls).toEqual([]);
        expect(left()).toEqual([]);
      }
    } finally {
      chmodSync(outside, 0o755);
    }
  });

  it("metadata.json がビルドしたファイルの外を指していれば届けない（公開の道具は、書かれた道筋のファイルを送るため）", () => {
    const dist = temp("expo-dist");
    const outside = put(temp("expo-outside"), { secret: "x" });
    const meta = (ios: unknown) =>
      put(dist, {
        "_expo/static/js/ios/index-1.hbc": "中身",
        "assets/abc": "絵",
        "metadata.json": JSON.stringify({ version: 0, bundler: "metro", fileMetadata: { ios } }),
      });
    meta({ bundle: "_expo/static/js/ios/index-1.hbc", assets: [{ path: "assets/abc", ext: "png" }] });
    expect(distFiles(dist)).toEqual(["_expo/static/js/ios/index-1.hbc", "assets/abc", "metadata.json"]);
    for (const ios of [
      { bundle: join(outside, "secret"), assets: [] },
      {
        bundle: "_expo/static/js/ios/index-1.hbc",
        assets: [{ path: relative(dist, join(outside, "secret")), ext: "png" }],
      },
      { bundle: "assets", assets: [] },
    ]) {
      meta(ios);
      expect(() => distFiles(dist)).toThrow(/metadata\.json）が、ビルドしたファイルにないもの.*公開しません/);
    }
    writeFileSync(join(dist, "metadata.json"), "{");
    expect(() => distFiles(dist)).toThrow(/metadata\.json）を読めない/);
  });

  it("Expo Go の SDK と違うアプリと、外部への送信を止めているときは届けない。公開をやめるのは、止めていても行える", async () => {
    const t = setup();
    expoApp(t.root, { sdk: "57.0.2" });
    await t.register();
    expect(expoInfo(t.engine.ctx, t.id).blocked).toMatch(/SDK 57 で作られています.*SDK 58/);
    expoApp(t.root);
    prepareExpo(t.engine.ctx, t.id);
    const r = await t.until((i) => i.job?.state === "ready");
    t.external("read");
    expect(() => publishExpo(t.engine.ctx, t.id, r.job?.preview?.id)).toThrow(/外部への送信を止めている/);
    t.external("all");
    publishExpo(t.engine.ctx, t.id, r.job?.preview?.id);
    await t.until((i) => Boolean(i.published) && !i.job);
    t.external("none");
    const after = await stopExpo(t.engine.ctx, t.id);
    expect(after.published).toBeNull();
    expect(t.tool.calls.at(-1)).toMatchObject({ op: "remove", args: ["group-1"] });
    expect(t.store.db.prepare("SELECT count(*) AS n FROM history WHERE kind = 'project_expo_stopped'").get()).toEqual({
      n: 1,
    });
    await expect(stopExpo(t.engine.ctx, t.id)).rejects.toThrow(/公開していません/);
  });

  it("示した中身を送らずに捨てられる。捨てるとビルドしたものも残さない", async () => {
    const t = setup();
    expoApp(t.root, { web: true });
    await t.register();
    prepareExpo(t.engine.ctx, t.id);
    await t.until((i) => i.job?.state === "ready");
    expect(left().length).toBe(1);
    const info = await dropExpo(t.engine.ctx, t.id);
    expect(info.job).toBeNull();
    expect(left()).toEqual([]);
    expect(t.tool.calls).toEqual([]);
  });
});
