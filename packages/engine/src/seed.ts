import type { DatabaseSync } from "node:sqlite";
import { type Appearance, generateLook, hashSeed, type LookSpec } from "@aidc/shared";
import { DEFAULT_ROLES } from "./skills.ts";
import { all, newId, one, run, tx } from "./util.ts";

/** 初期データの社員の見た目（生成の条件と乱数の種） */
const SEED_SPECS: Record<string, [LookSpec, number]> = {
  ceo: [
    { gender: "男性", style: "七三分け", hairColor: "黒", eye: "茶", skin: "標準", outfit: "スーツ", glasses: "なし" },
    11,
  ],
  advisor: [
    {
      gender: "男性",
      style: "センター分け",
      hairColor: "銀",
      eye: "黒",
      skin: "色白",
      outfit: "カーディガン",
      glasses: "あり",
    },
    7,
  ],
  misaki: [
    {
      gender: "女性",
      style: "ポニーテール",
      hairColor: "焦げ茶",
      eye: "黒",
      skin: "標準",
      outfit: "スーツ",
      glasses: "なし",
    },
    12,
  ],
  ren: [
    {
      gender: "男性",
      style: "マッシュ",
      hairColor: "茶",
      eye: "緑",
      skin: "小麦",
      outfit: "パーカー",
      glasses: "なし",
    },
    21,
  ],
  aoi: [
    {
      gender: "女性",
      style: "ボブ",
      hairColor: "茶",
      eye: "茶",
      skin: "標準",
      outfit: "カーディガン",
      glasses: "なし",
    },
    4,
  ],
  yamato: [
    { gender: "男性", style: "短髪", hairColor: "黒", eye: "青", skin: "標準", outfit: "シャツ", glasses: "あり" },
    16,
  ],
};
const SEED_LOOKS: Record<string, Appearance> = Object.fromEntries(
  Object.entries(SEED_SPECS).map(([h, [spec, seed]]) => [h, generateLook(spec, seed)]),
);

/** 見た目のない社員に付ける見た目（IDから決まる。おまかせで生成したものと同じ扱い） */
function defaultLook(key: string): Appearance {
  const seed = hashSeed(key);
  return generateLook({ gender: seed % 2 === 0 ? "女性" : "男性" }, seed, { gender: seed % 2 === 0 ? "女性" : "男性" });
}

/** M3までの保存データの社員に見た目を付ける（見た目は必須のため） */
export function backfillAppearance(db: DatabaseSync) {
  for (const e of all<{ id: string; handle: string }>(
    db,
    "SELECT id, handle FROM employees WHERE appearance IS NULL",
  )) {
    run(
      db,
      "UPDATE employees SET appearance = ? WHERE id = ?",
      JSON.stringify(SEED_LOOKS[e.handle] ?? defaultLook(e.id)),
      e.id,
    );
  }
}

/**
 * 初めて起動したときの初期データ。CEOと相談役、役割の一覧を用意する（部署と社員はCEOが人事で作る）。
 * sample を選ぶと、試験と開発用に部署1つ・部長1人・メンバー3人も用意する（M2〜M3の初期データ）。
 * 会社名とCEOの名前・IDは仮のもので、設定の会社情報で変更できる。
 */
export function seedIfEmpty(db: DatabaseSync, kind: "empty" | "sample" = "empty"): boolean {
  if (one(db, "SELECT id FROM company")) return false;
  tx(db, () => {
    DEFAULT_ROLES.forEach((r, i) => {
      const id = `role_${r.key}`;
      run(
        db,
        "INSERT INTO roles (id, name, position, model, effort, skill_version, builtin, sort) VALUES (?, ?, ?, ?, ?, 1, 1, ?)",
        id,
        r.name,
        r.position,
        "model" in r ? r.model : null,
        "effort" in r ? r.effort : null,
        i,
      );
      run(db, "INSERT INTO role_skills (role_id, version, body) VALUES (?, 1, ?)", id, r.skill);
    });

    const employee = (
      handle: string,
      name: string,
      kana: string,
      position: string,
      roleKey: string,
      departmentId: string | null,
      skill = "",
    ) => {
      const id = newId("emp");
      const role = DEFAULT_ROLES.find((r) => r.key === roleKey);
      run(
        db,
        `INSERT INTO employees (id, handle, name, kana, position, role_id, department_id, model, effort, skill, appearance)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        handle,
        name,
        kana,
        position,
        `role_${roleKey}`,
        departmentId,
        role && "model" in role ? role.model : null,
        role && "effort" in role ? role.effort : null,
        skill,
        JSON.stringify(SEED_LOOKS[handle] ?? defaultLook(handle)),
      );
      run(db, "INSERT INTO employee_skills (employee_id, version, body) VALUES (?, 1, ?)", id, skill);
      if (departmentId)
        run(
          db,
          "INSERT INTO assignments (employee_id, department_id, position, reason) VALUES (?, ?, ?, '初期データ')",
          id,
          departmentId,
          position,
        );
      return id;
    };

    const ceo = employee("ceo", "CEO", "しーいーおー", "ceo", "executive", null);
    run(db, "INSERT INTO company (id, name, ceo_id) VALUES (1, 'AIDC', ?)", ceo);
    employee("advisor", "相談役", "そうだんやく", "advisor", "advisor", null);
    if (kind === "empty") return;

    const dept = newId("dept");
    run(
      db,
      "INSERT INTO departments (id, name, domain, policy) VALUES (?, '企画部', ?, ?)",
      dept,
      "社内向けの資料や企画書の調査・作成・レビュー",
      "読み手が迷わない、短く具体的な資料を作る。",
    );
    const manager = employee(
      "misaki",
      "高橋 美咲",
      "たかはし みさき",
      "manager",
      "management",
      dept,
      "段取りを先に固め、確認方法を具体的にしてから依頼する。",
    );
    run(db, "UPDATE departments SET manager_id = ? WHERE id = ?", manager, dept);
    employee("ren", "小林 蓮", "こばやし れん", "member", "research", dept, "要点を観点ごとに整理するのが得意。");
    employee("aoi", "中村 葵", "なかむら あおい", "member", "production", dept, "読み手に合わせた平易な文章を書く。");
    employee("yamato", "山本 大和", "やまもと やまと", "member", "review", dept, "抜け漏れと根拠の弱さに厳しい。");
  });
  return true;
}

/**
 * 組み込みの役割の共通スキルを、AIDC の版に合わせる。新しい本文があれば次の版として足し、役割の版を上げる。
 * CEOが役割管理で編集した役割と、削除した役割は更新しない。
 */
export function syncBuiltinSkills(db: DatabaseSync) {
  tx(db, () => {
    for (const r of DEFAULT_ROLES) {
      const id = `role_${r.key}`;
      const role = one<{ skill_version: number }>(
        db,
        "SELECT skill_version FROM roles WHERE id = ? AND builtin = 1 AND deleted_at IS NULL",
        id,
      );
      if (!role) continue;
      const latest = one<{ version: number; body: string; author_id: string | null }>(
        db,
        "SELECT version, body, author_id FROM role_skills WHERE role_id = ? ORDER BY version DESC LIMIT 1",
        id,
      );
      // CEOが役割管理で編集した共通スキルは、AIDCの更新で上書きしない
      if (latest?.body === r.skill || latest?.author_id) continue;
      const version = (latest?.version ?? 0) + 1;
      run(db, "INSERT INTO role_skills (role_id, version, body) VALUES (?, ?, ?)", id, version, r.skill);
      run(db, "UPDATE roles SET skill_version = ? WHERE id = ?", version, id);
    }
  });
}
