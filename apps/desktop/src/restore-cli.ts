// 画面に頼らない復元処理（要件定義書 Q034）。アプリが普通に起動しないときでも、ターミナルから単独で動かせる。
//   開発中（clone したもの）：pnpm restore
//   インストール版：/Applications/AIDC.app/Contents/MacOS/AIDC --restore
// バックアップの一覧 → 選ぶ → 置き換えの確認 → 復元（復元の直前の状態もバックアップに残す）→ 結果とつなぎ直しが要るもの。

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterRestore, ChangeBus, REASON_LABEL, restoreMessage } from "@aidc/engine";
import type { BackupInfo } from "@aidc/shared";
import {
  createBackup,
  DB_FILE,
  LATEST_SCHEMA_VERSION,
  listBackups,
  openStore,
  pruneBackups,
  restoreFiles,
} from "@aidc/store";

export interface CliIo {
  print(line: string): void;
  ask(question: string): Promise<string>;
}

export interface CliEnv {
  dataDir: string;
  appVersion: string;
  /** 実行サービスが動いているか（独立した復元処理では、置き換える前に確かめる） */
  serviceRunning?: () => boolean;
}

export const RESTORE_USAGE = `使い方：
  一覧から選んで復元する      （引数なし）
  一覧だけを見る              --list
  決めたものを復元する        --id <バックアップのID> [--yes]
  データの保存場所を指定する  --data-dir <フォルダ>`;

const when = (iso: string) =>
  new Date(iso).toLocaleString("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

const size = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`;

export function describeBackup(b: BackupInfo): string {
  return `${when(b.createdAt)}  ${REASON_LABEL[b.reason]}  保存データの版${b.schemaVersion}  プロジェクト${b.counts.projects}件・資料${b.counts.documents}件・ファイル${b.counts.files}個（${size(b.counts.bytes)}）  アプリ ${b.appVersion}${b.claudeCodeVersion ? `・Claude Code ${b.claudeCodeVersion}` : ""}`;
}

/** 起動中の実行サービスの印（service.pid）のプロセスが生きているか */
export function serviceRunningAt(dataDir: string): boolean {
  const file = join(dataDir, "service.pid");
  if (!existsSync(file)) return false;
  const pid = Number(readFileSync(file, "utf8").trim());
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 復元処理の本体。終了コード（0：成功・何もしない、1：失敗・取りやめ）を返す */
export async function restoreCli(args: string[], io: CliIo, env: CliEnv): Promise<number> {
  const { dataDir } = env;
  if (args.includes("--help") || args.includes("-h")) {
    io.print(RESTORE_USAGE);
    return 0;
  }
  io.print(`AIDC の復元（データの保存場所：${dataDir}）`);
  const list = listBackups(dataDir);
  if (!list.length) {
    io.print("バックアップがありません。");
    return 1;
  }
  if (args.includes("--list")) {
    list.forEach((b, i) => {
      io.print(`${i + 1}. ${b.id}\n   ${describeBackup(b)}`);
    });
    return 0;
  }

  if (env.serviceRunning?.() ?? serviceRunningAt(dataDir)) {
    io.print("AIDC が動いています。メニューバーの「AIDCを終了」で終了してから、もう一度実行してください。");
    return 1;
  }

  let target: BackupInfo | undefined;
  const idAt = args.indexOf("--id");
  if (idAt >= 0) {
    target = list.find((b) => b.id === args[idAt + 1]);
    if (!target) {
      io.print(`バックアップ「${args[idAt + 1] ?? ""}」が見つかりません。--list で一覧を確認してください。`);
      return 1;
    }
  } else {
    io.print("バックアップ（新しい順）：");
    list.forEach((b, i) => {
      io.print(`  ${i + 1}. ${describeBackup(b)}`);
    });
    const n = Number(
      (await io.ask(`復元するものの番号（1〜${list.length}。キャンセルするときは空のまま Enter）：`)).trim(),
    );
    target = Number.isInteger(n) ? list[n - 1] : undefined;
    if (!target) {
      io.print("復元を中止しました。");
      return 1;
    }
  }
  if (target.schemaVersion > LATEST_SCHEMA_VERSION) {
    io.print(
      `このバックアップの保存データの版（${target.schemaVersion}）は、このアプリの対応する版（${LATEST_SCHEMA_VERSION}）より新しいため復元できません。アプリを更新してから復元してください。`,
    );
    return 1;
  }

  io.print("");
  io.print(`復元するバックアップ：${describeBackup(target)}`);
  io.print("今の仕事の記録・設定・資料室の資料・作業フォルダを、このバックアップの時点のものに置き換えます。");
  io.print("置き換える前の状態は「復元の直前」のバックアップとして残します。");
  for (const f of target.folders)
    io.print(`専用フォルダ「${f.path}」（${f.title}）はバックアップに含まれず、今の状態のままです。`);
  if (!args.includes("--yes")) {
    const ok = (await io.ask("置き換えてよければ「はい」と入力してください：")).trim();
    if (ok !== "はい" && ok.toLowerCase() !== "yes") {
      io.print("復元を中止しました。");
      return 1;
    }
  }

  // 置き換える前の状態を残す。保存データが壊れていて開けないときは、残せないことを示して確かめる
  let before: BackupInfo | undefined;
  const dbPath = join(dataDir, DB_FILE);
  try {
    if (existsSync(dbPath)) {
      const db = new DatabaseSync(dbPath);
      try {
        before = createBackup({ dataDir, db, reason: "restore", appVersion: env.appVersion });
      } finally {
        db.close();
      }
    }
  } catch (e) {
    io.print(`今の状態をバックアップに残せませんでした（${e instanceof Error ? e.message : String(e)}）。`);
    if (!args.includes("--yes")) {
      const go = (await io.ask("残さずに置き換えてよければ「はい」と入力してください：")).trim();
      if (go !== "はい" && go.toLowerCase() !== "yes") {
        io.print("復元を中止しました。");
        return 1;
      }
    }
  }

  try {
    restoreFiles(dataDir, target.id, LATEST_SCHEMA_VERSION);
    const store = openStore(dbPath);
    try {
      const report = afterRestore(
        { db: store.db, bus: new ChangeBus(), dataDir, kick: () => {}, device: "PC（復元処理）" },
        {
          report: {
            backup: target,
            before: before ?? target,
            schemaVersion: store.schemaVersion(),
            folders: target.folders,
          },
          request: "（アプリの外の復元処理で復元しました）",
        },
      );
      pruneBackups(dataDir);
      io.print("");
      io.print(restoreMessage(report).replace(/^- 復元の直前の状態は.*\n?/m, before ? "$&" : ""));
      io.print("Claude Code のログインは、アプリを開いて 設定 › Claude Code の「接続テスト」で確認してください。");
    } finally {
      store.close();
    }
    return 0;
  } catch (e) {
    io.print(`復元に失敗しました：${e instanceof Error ? e.message : String(e)}`);
    if (before) io.print(`復元の直前の状態は、バックアップ「${before.id}」に残っています。`);
    return 1;
  }
}

/** ターミナルで動かす（標準入力で答える）。--data-dir があればそれを使う */
export async function runInTerminal(args: string[], defaultDataDir: string, appVersion: string): Promise<number> {
  const { createInterface } = await import("node:readline/promises");
  const at = args.indexOf("--data-dir");
  const dataDir = (at >= 0 ? args[at + 1] : undefined) ?? defaultDataDir;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await restoreCli(
      args,
      { print: (l) => console.log(l), ask: (q) => rl.question(q) },
      { dataDir, appVersion },
    );
  } finally {
    rl.close();
  }
}
