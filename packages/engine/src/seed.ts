import type { DatabaseSync } from "node:sqlite";
import { DEFAULT_ROLES } from "./skills.ts";
import { newId, one, run, tx } from "./util.ts";

/**
 * 初めて起動したときの初期データ。雇用の画面（M4）ができるまで、部署1つ・部長1人・メンバー3人を用意する。
 * 会社名とCEOの名前・IDは仮のもので、設定（M4以降）で変更できる。
 */
export function seedIfEmpty(db: DatabaseSync): boolean {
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
        `INSERT INTO employees (id, handle, name, kana, position, role_id, department_id, model, effort, skill)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
      );
      return id;
    };

    const ceo = employee("ceo", "CEO", "しーいーおー", "ceo", "executive", null);
    run(db, "INSERT INTO company (id, name, ceo_id) VALUES (1, 'AIDC', ?)", ceo);
    employee("advisor", "相談役", "そうだんやく", "advisor", "advisor", null);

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
 * 役割のスキルの編集（M4）ができるまでは、組み込みの役割のスキルは AIDC だけが更新する。
 */
export function syncBuiltinSkills(db: DatabaseSync) {
  tx(db, () => {
    for (const r of DEFAULT_ROLES) {
      const id = `role_${r.key}`;
      const role = one<{ skill_version: number }>(
        db,
        "SELECT skill_version FROM roles WHERE id = ? AND builtin = 1",
        id,
      );
      if (!role) continue;
      const latest = one<{ version: number; body: string }>(
        db,
        "SELECT version, body FROM role_skills WHERE role_id = ? ORDER BY version DESC LIMIT 1",
        id,
      );
      if (latest?.body === r.skill) continue;
      const version = (latest?.version ?? 0) + 1;
      run(db, "INSERT INTO role_skills (role_id, version, body) VALUES (?, ?, ?)", id, version, r.skill);
      run(db, "UPDATE roles SET skill_version = ? WHERE id = ?", version, id);
    }
  });
}
