import { execFile } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FoundPlugin, parsePluginList } from "./claude-tools.ts";
import { locateClaude } from "./locate.ts";

// スキル・プラグイン・MCP を入れる・外す（要件 Q139）。どれも Claude Code の標準のコマンドで行い、設定のファイルは書き換えない。
// 入れると決まった命令を動かす置き場（command の入手元）は、-y を付けないので Claude Code が断る。

export type McpSpec =
  | { transport: "http"; url: string }
  | { transport: "stdio"; command: string; args: readonly string[] };

export interface ToolInstaller {
  /** CEO の Claude Code には入れずに、configDir の仮の設定に入れて中身をそろえる（調べるため） */
  fetchPlugin(p: { name: string; source: string }, configDir: string): Promise<FoundPlugin>;
  /** CEO の Claude Code に入れる。もう入っていれば新しい版に替える */
  installPlugin(p: { name: string; source: string; replace?: string }): Promise<FoundPlugin>;
  removePlugin(id: string): Promise<void>;
  /** 置き場の登録を外す（AIDC が足した会社のスキル置き場が空になったとき） */
  removeMarket(name: string): Promise<void>;
  addMcp(name: string, spec: McpSpec): Promise<void>;
  removeMcp(name: string): Promise<void>;
}

/** 入れる・外すコマンドが失敗した理由（Claude Code の出力の終わり） */
export class ToolInstallError extends Error {}

const TIMEOUT_MS = 120_000;
/** CEO のこれまでの環境から、使う設定の場所だけを変える */
export type RunClaude = (args: string[], configDir?: string) => Promise<{ ok: boolean; out: string; err: string }>;

export const runClaude: RunClaude = (args, configDir) =>
  new Promise((done) => {
    // 試験用のホームフォルダで動かしているときは、CEO の本物の Claude Code に触れない
    if (process.env.AIDC_CLAUDE_HOME && !configDir)
      return done({ ok: false, out: "", err: "試験用の起動では、導入と削除をしません" });
    const command = locateClaude();
    if (!command) return done({ ok: false, out: "", err: "Claude Code が見つかりません" });
    execFile(
      command,
      args,
      {
        timeout: TIMEOUT_MS,
        // 作業フォルダの設定を拾わないよう、一時フォルダで動かす
        cwd: tmpdir(),
        maxBuffer: 8_000_000,
        env: { ...process.env, ...(configDir && { CLAUDE_CONFIG_DIR: configDir }) },
      },
      (err, stdout, stderr) => done({ ok: !err, out: String(stdout), err: String(stderr) }),
    ).stdin?.end();
  });

export class ClaudeToolInstaller implements ToolInstaller {
  constructor(private run: RunClaude = runClaude) {}

  private async must(args: string[], what: string, configDir?: string) {
    const r = await this.run(args, configDir);
    if (!r.ok) throw new ToolInstallError(`${what}できませんでした：${(r.err || r.out).trim().slice(-400)}`);
    return r.out;
  }

  private async list(configDir?: string) {
    const r = await this.run(["plugin", "list", "--json"], configDir);
    return (r.ok && parsePluginList(r.out)) || [];
  }

  /** 名前は同じでも置き場の違うものがあるため、増えたもの・替わったものから見分ける */
  private async install(p: { name: string; source: string }, configDir?: string) {
    const before = new Set((await this.list(configDir)).map((x) => x.id));
    await this.must(
      ["plugin", "install", p.name, "--marketplace", p.source, "--scope", "user"],
      `プラグイン「${p.name}」を導入`,
      configDir,
    );
    const hits = (await this.list(configDir)).filter((x) => x.id.startsWith(`${p.name}@`));
    const hit = hits.find((x) => !before.has(x.id)) ?? (hits.length === 1 ? hits[0] : undefined);
    if (!hit) throw new ToolInstallError(`プラグイン「${p.name}」が、導入したあとの一覧に見つかりません`);
    return hit;
  }

  async fetchPlugin(p: { name: string; source: string }, configDir: string) {
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    return this.install(p, configDir);
  }

  async installPlugin(p: { name: string; source: string; replace?: string }) {
    if (!p.replace) return this.install(p);
    const id = p.replace;
    await this.must(["plugin", "marketplace", "update", id.slice(id.lastIndexOf("@") + 1)], "置き場の一覧を更新");
    await this.must(["plugin", "update", id, "--scope", "user"], `プラグイン「${p.name}」を更新`);
    const hit = (await this.list()).find((x) => x.id === id);
    if (!hit) throw new ToolInstallError(`プラグイン「${p.name}」が、更新したあとの一覧に見つかりません`);
    return hit;
  }

  async removePlugin(id: string) {
    const r = await this.run(["plugin", "uninstall", id, "--scope", "user"]);
    // CEO が先に外していれば、もう一覧にない
    if (!r.ok && (await this.list()).some((x) => x.id === id))
      throw new ToolInstallError(`プラグイン「${id}」を削除できませんでした：${(r.err || r.out).trim().slice(-400)}`);
  }

  async removeMarket(name: string) {
    await this.must(["plugin", "marketplace", "remove", name], `置き場「${name}」の登録を削除`);
  }

  async addMcp(name: string, spec: McpSpec) {
    await this.must(
      spec.transport === "http"
        ? ["mcp", "add", "--scope", "user", "--transport", "http", name, spec.url]
        : ["mcp", "add", "--scope", "user", name, "--", spec.command, ...spec.args],
      `MCP「${name}」を登録`,
    );
  }

  async removeMcp(name: string) {
    const r = await this.run(["mcp", "remove", "--scope", "user", name]);
    if (!r.ok && !/no (user-scoped )?mcp server|not found/i.test(r.err + r.out))
      throw new ToolInstallError(`MCP「${name}」を削除できませんでした：${(r.err || r.out).trim().slice(-400)}`);
  }
}

/** 調べるときの仮の設定フォルダ */
export const fetchDir = (base: string) => join(base, "claude");
