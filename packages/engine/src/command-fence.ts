// サンドボックスの選択（Q124）。社員のコマンド（Bash）を閉じ込める Claude Code の sandbox の広さを、プロジェクトごと（と会社全体の既定）に選ぶ。
// サンドボックス「強化」：作業フォルダと一時フォルダにだけ書け、通信はライブラリの置き場だけ。
// サンドボックス「標準」：ホームフォルダ・Homebrew・アプリケーションのフォルダ・Mac の一時フォルダにも書け（AIDC 自身の一時ファイルは除く）、すべての通信先に通信でき、この Mac の中で待ち受けられる。
// サンドボックスなし：コマンドをサンドボックスの外で動かし、守りは権限モード（Q123）だけになる。
// どのサンドボックスでも（サンドボックスなしを除く）、AIDC の保存データ・他のプロジェクト・ログイン情報の置き場は読ませない（技術検証 M18 t3）。
// AIDC が自分でかけるサンドボックス（プレビュー。fence.ts）とは別のもの。

import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Fence } from "@aidc/shared";
import { addHistory, type Ctx } from "./ops.ts";
import { settingValue } from "./setting-values.ts";
import { all, now, OperationError, one, run } from "./util.ts";

export const FENCE_LABEL: Record<string, string> = {
  "": "会社全体の既定",
  standard: "強化",
  wide: "標準",
  none: "サンドボックスなし",
};

const FENCES = ["standard", "wide", "none"] as const;
const isFence = (v: string): v is Fence => (FENCES as readonly string[]).includes(v);

/** 選んだサンドボックス（プロジェクトの上書きがなければ会社全体の既定） */
function chosen(db: Ctx["db"], projectFence: string | undefined): Fence {
  if (projectFence && isFence(projectFence)) return projectFence;
  const v = settingValue(db, "access.fence");
  return v === "standard" ? "standard" : "wide";
}

/** 外部送信の制限を「権限に従う」にしていないときは、サンドボックスなしを「標準」として動かす（サンドボックスの外のコマンドの送信は止められないため） */
function effective(db: Ctx["db"], fence: Fence): Fence {
  return fence === "none" && settingValue(db, "access.external") !== "all" ? "wide" : fence;
}

/** プロジェクトにいま効いているサンドボックス */
export function fenceOfProject(db: Ctx["db"], projectId: string): Fence {
  const p = one<{ fence: string }>(db, "SELECT fence FROM projects WHERE id = ?", projectId);
  return effective(db, chosen(db, p?.fence));
}

/** 回にいま効いているサンドボックス */
export function fenceOf(db: Ctx["db"], runId: string): Fence {
  const p = one<{ fence: string }>(
    db,
    "SELECT p.fence FROM project_runs r JOIN projects p ON p.id = r.project_id WHERE r.id = ?",
    runId,
  );
  return effective(db, chosen(db, p?.fence));
}

/** プロジェクトのサンドボックスを変える（空なら会社全体の既定）。広げるかどうかの確かめは呼ぶ側（API）で行う */
export function setProjectFence(ctx: Ctx, projectId: string, fence: string) {
  if (fence !== "" && !isFence(fence)) throw new OperationError("サンドボックスを選んでください");
  const p = one<{ fence: string; title: string }>(
    ctx.db,
    "SELECT fence, title FROM projects WHERE id = ? AND deleted_at IS NULL",
    projectId,
  );
  if (!p) throw new OperationError("プロジェクトが見つかりません", 404);
  if (p.fence === fence) return;
  run(ctx.db, "UPDATE projects SET fence = ?, updated_at = ? WHERE id = ?", fence, now(), projectId);
  addHistory(ctx, {
    kind: "project_fence",
    summary: `「${p.title}」のサンドボックスを${FENCE_LABEL[fence] ?? fence}にした`,
    projectId,
    device: ctx.device ?? null,
  });
  ctx.bus.emit({ topic: "projects", projectId });
}

/** サンドボックスの広さの順（狭める変更はスマホからも行える） */
export const fenceLevel = (f: string) => ({ standard: 0, wide: 1, none: 2 })[f as Fence] ?? 1;

/** ほかのプロジェクトの専用フォルダ（消したものを除く） */
export function otherProjectFolders(db: Ctx["db"], runId: string): string[] {
  return all<{ folder: string }>(
    db,
    `SELECT folder FROM projects WHERE folder != '' AND deleted_at IS NULL
        AND id != COALESCE((SELECT project_id FROM project_runs WHERE id = ?), '')`,
    runId,
  ).map((r) => r.folder);
}

/** ログイン情報の置き場。どのサンドボックスでもコマンドに読ませない（Claude Code 2.1.341 から既定で隠すものと同じものに、キーチェーンなどを足す） */
export const CREDENTIAL_DIRS = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".config/gcloud",
  ".azure",
  ".okta",
  ".vault-token",
  ".config/gh",
  ".netrc",
  ".git-credentials",
  ".docker/config.json",
  "Library/Keychains",
  ".expo",
  // Unity Hub のログインと、Unity のライセンス（M20）
  "Library/Application Support/UnityHub",
  "Library/Unity/licenses",
  // Cloudflare の cf と wrangler のログイン（M26）。Mac では ~/Library/Preferences、XDG_CONFIG_HOME があれば ~/.config。
  // 同じフォルダに cf dev が動くためのファイル（dev-registry など）も置くので、ログインのファイルだけを隠す
  "Library/Preferences/cloudflare/config",
  "Library/Preferences/cloudflare/cloudflare-temporary-account.json",
  ".config/cloudflare/config",
  ".config/cloudflare/cloudflare-temporary-account.json",
  "Library/Preferences/.wrangler/config",
  ".config/.wrangler/config",
  ".wrangler/config",
];

/**
 * サンドボックス「標準」でコマンドに書かせない場所（ホームフォルダからの相対）。Claude Code 自身とその設定、シェルの起動ファイル、
 * ログイン時に動く項目、git の設定など（書き換えるとサンドボックスの外で動くコマンドを仕込める）
 */
export const WIDE_DENY_WRITE = [
  ".claude",
  ".claude.json",
  ".local/bin/claude",
  ".local/share/claude",
  ".zshrc",
  ".zshenv",
  ".zprofile",
  ".zlogin",
  ".bashrc",
  ".bash_profile",
  ".profile",
  ".gitconfig",
  ".config/git",
  "Library/LaunchAgents",
  // cf がログインの鍵を扱うために読み込むプログラムの置き場
  "Library/Preferences/cloudflare/native",
  ".config/cloudflare/native",
];

/** サンドボックス「標準」の通信先：すべての通信先と、この Mac の中での待ち受け */
export const WIDE_NETWORK = { allowedDomains: ["*"], allowLocalBinding: true };
/** 外部送信の制限を「権限に従う」にしていないときのサンドボックス「標準」：外へは通信せず、この Mac の中での待ち受けだけ（Q114・Q124） */
export const LOCAL_ONLY_NETWORK = { allowedDomains: [] as string[], allowLocalBinding: true };

/** サンドボックス「標準」で書ける場所（ホームフォルダのほか） */
export const WIDE_WRITE_ROOTS = ["/opt/homebrew", "/usr/local", "/Applications"];
/** AIDC 本体（サンドボックス「標準」でも書かせない） */
export const APP_PATHS = ["/Applications/AIDC.app"];

export interface FenceInput {
  fence: Fence;
  /** 外部への送信（all 権限に従う／read／none） */
  external: string;
  home: string;
  /** AIDC のデータ領域（実際の場所） */
  dataDir: string;
  /** 作業フォルダ（実際の場所） */
  cwd: string;
  /** 回の作業フォルダ（データ領域の中。専用フォルダのときも読み直せるようにする） */
  workspace?: string;
  /** この実行に渡すスキルの置き場（データ領域の中。付属のファイルをコマンドでも読めるようにする。書かせない） */
  skills?: string;
  otherFolders: string[];
  /** Mac の決まった一時フォルダ（サンドボックス「標準」で書かせる。Godot などが TMPDIR を見ずに書くため。v0.113） */
  macTmp?: string;
  /** AIDC 自身の一時ファイルのフォルダ（サンドボックス「標準」でも書かせない。v0.113） */
  ownTmp?: string;
}

export interface FencePlan {
  /** コマンドを sandbox の中で動かすか（サンドボックスなしでは false） */
  sandbox: boolean;
  allowWrite: string[];
  denyWrite: string[];
  denyRead: string[];
  allowRead: string[];
  network?: { allowedDomains: string[]; allowLocalBinding?: boolean };
  /** そのコマンドだけ許可するドメインの追加を確認に回すか（すべての通信先に通信できるときは要らない） */
  askDomains: boolean;
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
/** a が b と同じか、b の中にある */
const within = (a: string, b: string) => {
  const r = relative(b, a);
  return r === "" || (!r.startsWith("..") && !r.startsWith(sep));
};

/** サンドボックスの選択から、sandbox に渡す書ける場所・書けない場所・読めない場所・通信先を決める */
export function fencePlan(i: FenceInput): FencePlan {
  if (i.fence === "none")
    return { sandbox: false, allowWrite: [], denyWrite: [], denyRead: [], allowRead: [], askDomains: false };
  const home = (p: string) => join(i.home, p);
  // 他のプロジェクトのフォルダ。作業フォルダを含むもの（親のフォルダ）は止められないため除く
  const others = i.otherFolders.map(real).filter((f) => !within(i.cwd, f));
  const denyRead = [i.dataDir, ...CREDENTIAL_DIRS.map(home), ...others];
  const allowRead = [...new Set([i.cwd, ...(i.workspace ? [i.workspace] : []), ...(i.skills ? [i.skills] : [])])];
  if (i.fence === "standard")
    // サンドボックス「強化」：通信も待ち受けもしない。通信が要るときは、許可するドメインの追加をCEOの確認に回す（v0.108）
    return { sandbox: true, allowWrite: [], denyWrite: [], denyRead, allowRead, askDomains: true };
  // サンドボックス「標準」：データ領域は、自分の作業フォルダの外にあるものを1つずつ書かせない（書けない場所の中を書ける場所で開け直せないため。t3 W2）
  const mine = [i.cwd, ...(i.workspace ? [i.workspace] : [])];
  const dataEntries: string[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (mine.some((m) => within(m, p) && m !== p)) walk(p);
      else if (!mine.some((m) => within(p, m))) dataEntries.push(p);
    }
  };
  if (within(i.cwd, i.dataDir) || (i.workspace && within(i.workspace, i.dataDir))) walk(i.dataDir);
  else dataEntries.push(i.dataDir);
  const denyWrite = [
    ...dataEntries,
    ...others,
    ...CREDENTIAL_DIRS.map(home),
    ...WIDE_DENY_WRITE.map(home),
    ...APP_PATHS,
    ...(i.ownTmp ? [i.ownTmp] : []),
  ];
  const allowWrite = [i.home, ...WIDE_WRITE_ROOTS.filter((p) => existsSync(p)), ...(i.macTmp ? [i.macTmp] : [])];
  // 外部送信の制限を「権限に従う」にしていないときは、外へはサンドボックス「強化」と同じく通信しない。待ち受けは続けて許す（Q114）
  const all = i.external === "all";
  return {
    sandbox: true,
    allowWrite,
    denyWrite,
    denyRead,
    allowRead,
    network: all ? WIDE_NETWORK : LOCAL_ONLY_NETWORK,
    askDomains: !all,
  };
}
