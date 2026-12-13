// 安全装置（要件定義書 Q113）。接続（GitHub など）の操作に、どの権限や段階でも外せない歯止めを付ける。
// ここでは、安全装置の一覧と内容、いまの状態を返す（設定 › アクセス権限の「安全装置」の欄に常に表示する）。

import type { DatabaseSync } from "node:sqlite";
import type { SafetyDevice } from "@aidc/shared";
import { githubConnection, SAFETY_LIMITS } from "./connections.ts";
import { SECRET_PATTERNS } from "./secrets.ts";
import { one } from "./util.ts";

export { SAFETY_LIMITS };

/** 安全装置の中で使う、接続ごとの状態（接続を登録すると渡される） */
export interface SafetyConnection {
  /** 表示名（例：GitHub「owner/repo」） */
  name: string;
  limits: { tagsPerDay: number; writesPerHour: number };
  /** 既定のブランチの保護（試験が通らないとマージできない設定）を確かめた結果。未確認は undefined */
  protectedBranch?: boolean;
}

const count = (db: DatabaseSync, sql: string) => one<{ n: number }>(db, sql)?.n ?? 0;

/** 登録した接続の、安全装置に関わる状態 */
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
  const idle = "接続を登録していないため、いまは働く場面がありません。";
  return [
    {
      key: "irreversible",
      name: "取り返しのつかない操作は断る",
      what: "強制 push（履歴の書き換え）、ブランチやリポジトリの削除、リポジトリの設定・権限・secrets の変更は、どの段階でも行いません。既定のブランチに何が入っても、前の状態に戻せます。",
      state: none ? idle : "常に働いています。",
    },
    {
      key: "secret-scan",
      name: "送る前に機密の値を調べる",
      what: "送る差分や書き込みに、登録した機密値や API キーなどの決まった形の値があれば止めます。",
      // 記録の伏せ字の設定（決まった形も伏せるか）にかかわらず、送る前には決まった形も調べる
      state: `登録した機密値 ${secrets} 件と、決まった形の値 ${SECRET_PATTERNS.length} 種類を調べます。${none ? idle : ""}`,
    },
    {
      key: "tested-merge",
      name: "既定のブランチへは試験が通ってから",
      what: "既定のブランチ（main など）へ直接 push せず、試験（GitHub Actions）が通った PR だけをマージします。",
      state: none
        ? idle
        : connections
            .map(
              (c) =>
                `${c.name}：${c.protectedBranch === undefined ? "ブランチの保護はまだ確かめていません" : c.protectedBranch ? "ブランチの保護あり" : "ブランチの保護なし（AIDC の側で試験の結果を確かめます）"}`,
            )
            .join("。"),
    },
    {
      key: "notice",
      name: "あとから知らせる",
      what: "既定のブランチへのマージ、版の印、外部の人に届く書き込みのたびに、受信箱に知らせ（承認ではありません）を出し、変更点と元に戻す方法を載せます。",
      state: none ? idle : "常に働いています。",
    },
    {
      key: "rate-limit",
      name: "回数に上限を設ける",
      what: "接続ごとに、版の印と書き込みの回数に上限を設けます。上限に達したら止めて知らせます。",
      state: none
        ? `既定は、版の印 1日${SAFETY_LIMITS.tagsPerDay}回まで、書き込み 1時間に${SAFETY_LIMITS.writesPerHour}件までです。${idle}`
        : connections
            .map(
              (c) =>
                `${c.name}：版の印 1日${c.limits.tagsPerDay}回まで、書き込み 1時間に${c.limits.writesPerHour}件まで`,
            )
            .join("。"),
    },
  ];
}
