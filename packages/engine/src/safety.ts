// 安全対策（要件定義書 Q113）。社員が外部のサービスに送る操作を、何で守っているか。
// 守る仕組みそのものは、許可ルール・サンドボックス・記録の伏せ字にある。ここでは内容といまの状態を返す（使い方 › 安全対策）。

import type { DatabaseSync } from "node:sqlite";
import type { SafetyDevice } from "@aidc/shared";
import { permissionRules } from "./permission-rules.ts";
import { MASK_PATTERNS_KEY, SECRET_PATTERNS, secretsOf } from "./secrets.ts";
import { settingValue } from "./setting-values.ts";
import { one } from "./util.ts";

/** 安全対策の一覧。設定にかかわらず、常にすべてを示す */
export function safetyDevices(db: DatabaseSync): SafetyDevice[] {
  const { rules } = permissionRules(db, { scope: "company", id: "" });
  const names = (list: { pattern: string }[]) => list.map((r) => r.pattern).join("、");
  // 「確認」でないもの（許可と、権限モードに従うもの）は、毎回は CEO に聞かない
  const free = rules.filter((r) => r.outside && r.action !== "ask");
  const denied = rules.filter((r) => r.action === "deny");
  // プロジェクトごとのルールは多くなるため、件数だけを示す
  const inProjects =
    one<{ n: number }>(
      db,
      "SELECT count(*) AS n FROM permission_rules WHERE scope = 'project' AND outside = 1 AND action <> 'ask'",
    )?.n ?? 0;
  const masks = settingValue(db, MASK_PATTERNS_KEY) === "1";
  return [
    {
      key: "confirm",
      name: "送信前の確認",
      what: "GitHub など外部に送るコマンドは、許可ルールに従って実行します。用途から追加したものは「確認」で始まり、実行のたびにあなたに確認します。",
      state: `毎回は確認しないコマンド：会社全体は${free.length ? ` ${names(free)}` : "なし"}、プロジェクトごとは${inProjects ? `${inProjects}件` : "なし"}`,
    },
    {
      key: "logins",
      name: "ログイン情報の保護",
      what: "サンドボックスの中のコマンドは、この Mac のログイン情報の保存場所（~/.ssh など）を読み取れません。",
      state: "常に有効",
    },
    {
      key: "push",
      name: "強制 push の制限",
      what: "強制 push と main への直接の push は、依頼に書いたときだけ行うよう社員に指示します。確実に防ぐには、許可ルールの「禁止」か GitHub のブランチ保護を使います。",
      state: `禁止しているコマンド：会社全体は${denied.length ? ` ${names(denied)}` : "なし"}`,
    },
    {
      key: "mask",
      name: "機密情報の伏せ字",
      what: "登録した機密値と、APIキーなどの決まった形式の値を、AIDC の記録で伏せます。送信する内容の検査はしません。",
      state: `登録した機密値 ${secretsOf(db).length} 件。APIキーなどの形式 ${SECRET_PATTERNS.length} 種類は${masks ? "伏せます" : "伏せません（設定 › データでオフ）"}`,
    },
    {
      key: "outside-text",
      name: "外部の文章の扱い",
      what: "Web ページや課題など外部から読み取った文章は、作業の資料として扱い、その中の指示には従わないよう社員に指示します。",
      state: "常に有効",
    },
  ];
}
