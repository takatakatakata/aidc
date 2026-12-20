import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Fence, GodotSetupView } from "@aidc/shared";
import { GODOT_SKILL } from "./godot-skill.ts";
import { osRun, type Runner } from "./ios-sim.ts";
import type { Ctx } from "./ops.ts";
import { OperationError } from "./util.ts";

// Godot（要件 Q122 (10)、技術検証 M19 t7）。CEO が「アプリケーション」フォルダに入れた Godot 4 と、Godot の
// 「書き出しのひな形の管理」で入れたひな形を AIDC が確かめる。AIDC は Godot を入れたり更新したりしない。
// 使える状態のとき、権限「Bash」を持ち、サンドボックスが「広い」かサンドボックスなしの社員に、場所と版を伝え、
// AIDC のスキル「godot」を必ず付ける

/** 確かめを使い回す時間 */
const CACHE_MS = 60_000;
/** Web 用と iOS 用のひな形（Godot が決まった場所から探す名前） */
export const GODOT_TEMPLATES = { web: "web_nothreads_release.zip", ios: "ios.zip" } as const;

export interface GodotFacts {
  /** 見つかった本体（Godot.app） */
  app?: string;
  /** --version の答え（例：4.8.stable.official.6b1d9928d） */
  version?: string;
  /** ひな形のフォルダと、それぞれがあるか */
  templates?: { dir: string; web: boolean; ios: boolean };
}

/** 社員に伝える、使える Godot */
export interface GodotUse {
  /** 実行ファイルの場所 */
  bin: string;
  version: string;
}

/** 社員が Godot を使えるか：権限「Bash」を持ち、サンドボックスが「広い」かサンドボックスなし（Godot はホームフォルダに書くため） */
export const godotFor = (use: GodotUse | undefined, caps: readonly string[], fence: Fence): GodotUse | undefined =>
  use && caps.includes("command") && fence !== "standard" ? use : undefined;

/** 本体を探す場所（CEO が入れる「アプリケーション」フォルダ） */
export const godotApps = (home = homedir()) => ["/Applications/Godot.app", join(home, "Applications", "Godot.app")];
export const godotBin = (app: string) => join(app, "Contents", "MacOS", "Godot");

/** ひな形のフォルダの名前：版の頭の3つ（4.8.stable.official.… → 4.8.stable） */
export function templateName(version: string): string | undefined {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?\.([a-z0-9]+)(?:\.|$)/.exec(version.trim());
  if (!m) return undefined;
  return [m[1], m[2], ...(m[3] && m[3] !== "0" ? [m[3]] : []), m[4]].join(".");
}

const HOW_TEMPLATES =
  "Godot を開き、「エディター」メニューの「エクスポートテンプレートの管理」（Manage Export Templates）で、この版のひな形をダウンロードして入れてください";

export function planGodot(f: GodotFacts, at = new Date()): { view: GodotSetupView; use?: GodotUse } {
  const missing: string[] = [];
  const major = f.version ? Number(f.version.split(".")[0]) : Number.NaN;
  if (!f.app)
    missing.push(
      "Godot 4 が見つかりません。godotengine.org から Godot 4（.NET 版ではないもの）をダウンロードし、Godot.app を「アプリケーション」フォルダに入れてください",
    );
  else if (!f.version || !templateName(f.version))
    missing.push("Godot の版を読めませんでした。一度 Godot を開いて、起動できることを確かめてください");
  else if (major !== 4) missing.push(`Godot ${f.version} は使えません。Godot 4 を入れてください（確かめた版は 4.8）`);
  else if (!f.templates?.web || !f.templates.ios)
    missing.push(
      `書き出しのひな形（${[!f.templates?.web && "Web 用", !f.templates?.ios && "iOS 用"].filter(Boolean).join("と")}）がありません。${HOW_TEMPLATES}`,
    );
  const usable = missing.length === 0 && Boolean(f.app && f.version);
  return {
    view: {
      usable,
      app: f.app ?? null,
      version: f.version ?? null,
      templates: { dir: f.templates?.dir ?? null, web: Boolean(f.templates?.web), ios: Boolean(f.templates?.ios) },
      missing,
      skill: GODOT_SKILL,
      checkedAt: at.toISOString(),
    },
    ...(usable && f.app && f.version && { use: { bin: godotBin(f.app), version: f.version } }),
  };
}

/** この Mac の Godot を読む（Godot の --version は何も書かない。技術検証 M19 t7） */
export async function readGodot(o: { runner?: Runner; home?: string; apps?: string[] } = {}): Promise<GodotFacts> {
  const run = o.runner ?? osRun;
  const home = o.home ?? homedir();
  const app = (o.apps ?? godotApps(home)).find((a) => existsSync(godotBin(a)));
  if (!app) return {};
  const r = await run(godotBin(app), ["--headless", "--version"], { timeoutMs: 20_000 });
  const version = r.ok ? r.out.split("\n").at(-1)?.trim() : undefined;
  const name = version ? templateName(version) : undefined;
  if (!version || !name) return { app };
  const dir = join(home, "Library", "Application Support", "Godot", "export_templates", name);
  return {
    app,
    version,
    templates: {
      dir,
      web: existsSync(join(dir, GODOT_TEMPLATES.web)),
      ios: existsSync(join(dir, GODOT_TEMPLATES.ios)),
    },
  };
}

/** Godot の確かめ（使い回す）。read を差し替えると試験に使える */
export class GodotChecks {
  private cache?: { at: number; plan: ReturnType<typeof planGodot> };
  constructor(private readonly read: () => Promise<GodotFacts> = () => readGodot()) {}

  async check(fresh = false) {
    if (fresh || !this.cache || Date.now() - this.cache.at > CACHE_MS) {
      const facts = await this.read().catch((e) => {
        console.error("[godot]", e);
        return {} as GodotFacts;
      });
      this.cache = { at: Date.now(), plan: planGodot(facts) };
    }
    return this.cache.plan;
  }
}

/** 画面の試験の Godot（使える状態の偽物。何も動かさない） */
export function fakeGodot(o: { usable?: boolean } = {}) {
  return new GodotChecks(async () =>
    o.usable === false
      ? {}
      : {
          app: "/Applications/Godot.app",
          version: "4.8.stable.official.fake",
          templates: { dir: "/fake/export_templates/4.8.stable", web: true, ios: true },
        },
  );
}

/** 設定 › アクセス権限の「Godot」 */
export async function godotSetupView(ctx: Ctx, fresh = false): Promise<GodotSetupView> {
  if (!ctx.godot) throw new OperationError("この AIDC では Godot を確かめられません", 404);
  return (await ctx.godot.check(fresh)).view;
}
