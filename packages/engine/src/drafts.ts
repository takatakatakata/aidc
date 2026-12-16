import type { DatabaseSync } from "node:sqlite";
import {
  type AuthorityDraft,
  type AuthorityDraftInput,
  BASIC_CAPABILITIES,
  type BasicCapability,
  type Capability,
  COLOR_KEYS,
  COLOR_LABEL,
  COLORS,
  type HireDraft,
  type HireDraftInput,
  isBasicCapability,
  isMemberOnly,
  PART_KEYS,
  PART_LABEL,
  PARTS,
  parseLookSpec,
} from "@aidc/shared";
import { handleProblem } from "./names.ts";
import { appCapabilities, deptAllowed } from "./permissions.ts";
import { all, OperationError, one } from "./util.ts";

// AIの案（M4④）：新規雇用の案（名前・読み・ID・個別スキル・見た目の条件）と、部長の権限の案。
// 相談役が道具なしで1回だけ答え、JSONを返す。値はここで確かめ、使えないものは外してから画面に返す。
// 案はCEOが確認・編集してから登録する（要件「新規雇用」「部長のスキルと雇用」）。

export const DRAFT_SYSTEM = `あなたは AIDC（AIの社員が組織として仕事をするツール）の相談役（CEO補佐）です。
CEOの依頼で、人事の入力欄に入れる案を作ります。道具は使わず、指定された形の JSON だけを返してください。前置きや説明、コードブロックの印は付けないでください。`;

const CAP_TEXT: Record<BasicCapability, string> = {
  web: "Web検索・閲覧",
  command: "コマンド実行（sandbox の中）",
  browser: "ブラウザでの確認（作業フォルダの HTML を Chrome で開いて確かめる）",
  packages:
    "ライブラリの取得（コマンドから、選んだ言語のライブラリの置き場にだけ通信し、この Mac の中だけでサーバーを立てる）",
  ios: "iOS での確認（Expo で作ったアプリを iOS シミュレーターで開いて確かめる。コマンド実行・ライブラリの取得と合わせて使う）",
};

/** 雇用の案を頼む指示文 */
export function hirePrompt(db: DatabaseSync, input: HireDraftInput): string {
  const role = one<{ name: string; position: string; skill_version: number; id: string }>(
    db,
    "SELECT id, name, position, skill_version FROM roles WHERE id = ? AND deleted_at IS NULL",
    String(input.roleId ?? ""),
  );
  if (!role) throw new OperationError("役割を選んでください");
  const skill =
    one<{ body: string }>(
      db,
      "SELECT body FROM role_skills WHERE role_id = ? AND version = ?",
      role.id,
      role.skill_version,
    )?.body ?? "";
  const dept = input.departmentId
    ? one<{ name: string; domain: string }>(db, "SELECT name, domain FROM departments WHERE id = ?", input.departmentId)
    : undefined;
  const profile = String(input.profile ?? "").trim();
  if (!profile) throw new OperationError("担当業務と人材像を入力してください");
  const taken = all<{ handle: string }>(db, "SELECT handle FROM employees WHERE status = 'active'").map(
    (r) => r.handle,
  );
  const names = all<{ name: string }>(db, "SELECT name FROM employees WHERE status = 'active'").map((r) => r.name);
  const look = [
    ...PART_KEYS.map((k) => `  - ${k}（${PART_LABEL[k]}）：${PARTS[k].join("・")}`),
    ...COLOR_KEYS.map((k) => `  - ${k}（${COLOR_LABEL[k]}）：${COLORS[k].map(([name]) => name).join("・")}`),
  ].join("\n");
  return `新しく雇用する社員の案を作ってください。

## 雇用する社員
- 役職：${input.position === "manager" ? "部長" : "メンバー"}
- 役割：${role.name}
- 所属部署：${dept ? `${dept.name}（担当領域：${dept.domain}）` : "未配属"}
- 担当業務と人材像（CEOが書いたもの）：
${profile}

## 役割「${role.name}」の共通スキル（この役割の全員に共通する指示。個別スキルには、これとの差分だけを書く）
${skill.slice(0, 3000)}

## 作るもの
- name：日本人の氏名（姓と名の間に半角スペース）。在籍中の社員と同じ名前にしない（在籍中：${names.join("、") || "なし"}）
- kana：name の読み（ひらがな、姓と名の間に半角スペース）
- handle：Messageでのメンションに使うID。英小文字・数字と「.」「-」、32文字まで。名前の名をローマ字にしたものを基本にする。在籍中の社員のIDは使えない（使用中：${taken.join("、") || "なし"}）
- skill：個別スキル（Markdown、10行程度まで）。この社員の得意なこと、重視すること、注意点を、担当業務と人材像から具体的に書く。共通スキルに書いてあることは繰り返さない。仕事の順番や誰に任せるかは部長が計画で決めるため、特定の進め方（「設計のあとに受け取る」など）を前提にしない
- look：見た目。担当業務と人材像に合いそうな、その人らしい組み合わせを選ぶ。gender は「女性」か「男性」。ほかの項目は次の値から選ぶ（色は名前で書く）。迷う項目は書かなくてよい（自動で決まる）。職場の社員として自然な色を基本にし、メガネや頭・首もとの小物は似合うときだけ付ける
${look}

## 返す形（この JSON だけ）
{"name":"","kana":"","handle":"","skill":"","look":{"gender":"","style":"","bangs":"","eyes":"","mouth":"","outfit":"","bottom":"","glasses":"","head":"","neck":"","hair":"","skin":"","eyeColor":"","outfitColor":"","accent":"","bottomColor":""}}`;
}

/** 権限の案を頼む指示文 */
export function authorityPrompt(db: DatabaseSync, input: AuthorityDraftInput): string {
  const text = String(input.text ?? "").trim();
  if (!text) throw new OperationError("部長に何をしてよいかを文章で書いてください");
  const allowed = allowedOf(db);
  const dept = input.departmentId ? deptAllowed(db, input.departmentId) : [];
  const items = BASIC_CAPABILITIES.map(
    (c) =>
      `- ${c}：${CAP_TEXT[c]}${!allowed.includes(c) ? "（選べない）" : dept.includes(c) ? "（部署の権限で部員全員が持っている）" : ""}`,
  ).join("\n");
  return `CEOが部長の権限を文章で書きました。AIDC が実行時に確かめられる権限の項目に置き換えてください。

## CEOが書いたこと
${text}

## 権限の項目（社員の権限：その部長がいつでも使ってよいもの。部長は権限をメンバーに渡さない）
${items}

文章から読み取れるものだけを選んでください。書かれていないものや、CEOに確認すると書かれているものは選びません。

## 返す形（この JSON だけ）
{"capabilities":["web"],"reason":"選んだ理由と、選ばなかったものの理由を1〜2文で"}`;
}

/** 部長の社員の権限に選べるもの（アプリ全体の上限の中で、コマンド実行を除く。部長は作業をメンバーに依頼する） */
function allowedOf(db: DatabaseSync): Capability[] {
  return appCapabilities(db).filter((c) => isBasicCapability(c) && !isMemberOnly(c));
}

/** 返答から JSON を取り出す（コードブロックの印や前置きが付いていても読む） */
export function extractJson(text: string): Record<string, unknown> | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    const v = JSON.parse(text.slice(start, end + 1));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** 雇用の案を確かめる。IDが使えなければ使える形に直し、見た目は選択肢にある値だけを残す */
export function parseHireDraft(db: DatabaseSync, text: string): HireDraft {
  const j = extractJson(text);
  if (!j) throw new OperationError("AIの返答を読み取れませんでした。もう一度試してください", 502);
  const name = str(j.name, 40);
  if (!name) throw new OperationError("AIの返答に名前がありませんでした。もう一度試してください", 502);
  return {
    name,
    kana: str(j.kana, 40),
    handle: freeHandle(db, str(j.handle, 64).toLowerCase().replace(/^@/, "")),
    skill: str(j.skill, 4000),
    look: parseLookSpec(j.look),
  };
}

/** 在籍中の社員が使っていないIDにする（形が使えなければ社員の番号から作る） */
function freeHandle(db: DatabaseSync, raw: string): string {
  const cleaned = raw
    .replace(/[^a-z0-9.-]/g, "")
    .replace(/^[.-]+|[.-]+$/g, "")
    .slice(0, 28);
  const base = cleaned && !handleProblem(cleaned) ? cleaned : "staff";
  const used = (h: string) =>
    Boolean(one<{ id: string }>(db, "SELECT id FROM employees WHERE handle = ? AND status = 'active'", h));
  if (!used(base)) return base;
  for (let n = 2; n < 1000; n++) if (!used(`${base}${n}`)) return `${base}${n}`;
  return `${base}${Date.now() % 10000}`;
}

/** 権限の案を確かめる。選べないものは外す */
export function parseAuthorityDraft(db: DatabaseSync, _input: AuthorityDraftInput, text: string): AuthorityDraft {
  const j = extractJson(text);
  // 前の名前（decisionRange）で返されても読む
  const list = j?.capabilities ?? j?.decisionRange;
  if (!Array.isArray(list)) throw new OperationError("AIの返答を読み取れませんでした。もう一度試してください", 502);
  const allowed = allowedOf(db);
  const range = [...new Set(list)].filter((c): c is Capability => isBasicCapability(c) && allowed.includes(c));
  return { capabilities: range, reason: str(j?.reason, 400) };
}
