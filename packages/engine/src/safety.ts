// 安全対策（要件定義書 Q113）。接続（GitHub など）の操作に、どの権限や段階でも外せない歯止めを付ける。
// ここでは、安全対策の一覧と内容、いまの状態を返す（使い方 › 安全対策 に常に表示する）。

import type { DatabaseSync } from "node:sqlite";
import type { SafetyDevice } from "@aidc/shared";
import { githubConnection, SAFETY_LIMITS } from "./connections.ts";
import { SECRET_PATTERNS } from "./secrets.ts";
import { one } from "./util.ts";

export { SAFETY_LIMITS };

/** 安全対策の中で使う、接続ごとの状態（接続を登録すると渡される） */
export interface SafetyConnection {
  /** 表示名（例：GitHub「owner/repo」） */
  name: string;
  limits: { tagsPerDay: number; writesPerHour: number };
  /** 既定のブランチの保護（試験が通らないとマージできない設定）を確かめた結果。未確認は undefined */
  protectedBranch?: boolean;
}

const count = (db: DatabaseSync, sql: string) => one<{ n: number }>(db, sql)?.n ?? 0;

/** 登録した接続の、安全対策に関わる状態 */
export function safetyConnections(db: DatabaseSync): SafetyConnection[] {
  const g = githubConnection(db);
  if (!g) return [];
  return g.repos.map((r) => ({
    name: `GitHub「${r.repo}」`,
    limits: g.limits,
    protectedBranch: g.status.repos?.[r.repo]?.protectedBranch,
  }));
}

export function safetyDevices(db: DatabaseSync, connections = safetyConnections(db)): SafetyDevice[] {
  const secrets = count(db, "SELECT count(*) AS n FROM secrets");
  const none = connections.length === 0;
  const idle = "接続が未登録のため、現在は対象がありません。";
  return [
    {
      key: "irreversible",
      name: "取り消せない操作の拒否",
      what: "強制 push（履歴の書き換え）、ブランチやリポジトリの削除、リポジトリの設定・権限・secrets の変更は、どの上限でも実行しません。既定のブランチは、いつでも前の状態に戻せます。",
      state: none ? idle : "常に有効",
    },
    {
      key: "secret-scan",
      name: "送信前の機密情報チェック",
      what: "送信内容に、登録した機密値や API キーなどが含まれていれば止めます。",
      // 記録の伏せ字の設定（決まった形も伏せるか）にかかわらず、送る前には決まった形も調べる
      state: `登録した機密値 ${secrets} 件と、APIキーなどの形式 ${SECRET_PATTERNS.length} 種類を検査します。${none ? idle : ""}`,
    },
    {
      key: "tested-merge",
      name: "テスト合格後のみマージ",
      what: "既定のブランチ（main など）へ直接 push せず、テスト（GitHub Actions）に合格した PR だけをマージします。",
      state: none
        ? idle
        : connections
            .map(
              (c) =>
                `${c.name}：${c.protectedBranch === undefined ? "ブランチの保護は未確認" : c.protectedBranch ? "ブランチの保護あり" : "ブランチの保護なし（AIDC がテスト結果を確認）"}`,
            )
            .join("。"),
    },
    {
      key: "notice",
      name: "事後の通知",
      what: "既定のブランチへのマージ、バージョンタグの追加、外部の人に届く書き込みのたびに、変更点と元に戻す方法を受信箱に通知します（承認は不要です）。",
      state: none ? idle : "常に有効",
    },
    {
      key: "rate-limit",
      name: "操作回数の制限",
      what: "接続ごとに、バージョンタグの追加と書き込みの回数を制限します。上限に達すると停止し、通知します。",
      state: none
        ? `既定は、バージョンタグ 1日${SAFETY_LIMITS.tagsPerDay}回まで、書き込み 1時間に${SAFETY_LIMITS.writesPerHour}件までです。${idle}`
        : connections
            .map(
              (c) =>
                `${c.name}：バージョンタグ 1日${c.limits.tagsPerDay}回まで、書き込み 1時間に${c.limits.writesPerHour}件まで`,
            )
            .join("。"),
    },
  ];
}
