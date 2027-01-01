import type { DatabaseSync } from "node:sqlite";
import {
  type Appearance,
  type Capability,
  type EditChange,
  type EditOp,
  generateLook,
  githubCapability,
  isBasicCapability,
  isToolCapability,
  type LookKey,
  lookSummary,
  parseLookSpec,
  type RightsOp,
  readAppearance,
  splitGithubCapability,
  withPart,
} from "@aidc/shared";
import { AdvisorToolError, checkRights, isRightsKind, toolEdits } from "./advisor-rights.ts";
import { toolList } from "./claude-tools.ts";
import { updateProject } from "./commands.ts";
import type { Ctx } from "./ops.ts";
import { capabilityLabel, roleTools } from "./permissions.ts";
import { editEmployee, updateDepartment, updateRole } from "./personnel.ts";
import { employeeDetail, org, project, projects } from "./queries.ts";
import { OperationError, one } from "./util.ts";

// 相談役の編集の案（要件「相談役が行える操作」）。すでにある部署・役割・プロジェクト・社員を、
// CEOが画面から編集するときと同じ処理で直す。案には対象の識別子と、案を出した時点の版を残し、
// 実行するときに版が変わっていれば何も行わない（CEOがその間に直した内容を古い案で上書きしない）。

type Raw = Record<string, unknown>;

export const EDIT_KINDS = ["edit_project", "edit_department", "edit_role", "edit_employee"] as const;
export const isEditKind = (k: unknown): k is EditOp["kind"] => EDIT_KINDS.includes(k as EditOp["kind"]);

const MODELS = ["fable", "opus", "sonnet", "haiku"];
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const MODEL: Record<string, string> = { fable: "Fable", opus: "Opus", sonnet: "Sonnet", haiku: "Haiku" };
const EFFORT: Record<string, string> = { low: "低", medium: "中", high: "高", xhigh: "より高", max: "最大" };
const TARGET: Record<EditOp["kind"], string> = {
  edit_project: "プロジェクト",
  edit_department: "部署",
  edit_role: "役割",
  edit_employee: "社員",
};

/** 対象の呼び方（例：部署「広報部」、社員 森 健太（@kenta）） */
export const editTarget = (op: Pick<EditOp, "kind" | "name">) =>
  op.kind === "edit_employee" ? `${op.name}` : `${TARGET[op.kind]}「${op.name}」`;

/** 案の短い説明（例：部署「広報部」を編集（担当領域、方針）） */
export const editTitle = (op: EditOp) => `${editTarget(op)}を編集（${op.changes.map((c) => c.label).join("、")}）`;

const capsText = (c: readonly string[]) => c.map(capabilityLabel).join("、") || "なし";
const modelText = (v: string | null) => (v ? (MODEL[v] ?? v) : "既定");
const effortText = (v: string | null) => (v ? (EFFORT[v] ?? v) : "既定");

/** 権限の指定を直す（web・command・browser などと github:<owner/repo>:<段階>。MCP は tools_add と tools_remove で変える） */
function readCaps(v: unknown, key: string, label: string): Capability[] {
  if (!Array.isArray(v))
    throw new AdvisorToolError(
      `${label}の ${key} は配列（web・command・browser・github:<owner/repo>:<read・branch・main・release> から）で書いてください`,
    );
  const tool = v.find((c) => typeof c === "string" && isToolCapability(c));
  if (tool)
    throw new AdvisorToolError(
      `${label}の ${key} に「${tool}」は書けません。スキル・プラグイン・MCP は、tools_add と tools_remove で書いてください（${key} に書かなくても、いまの MCP はそのまま残ります）`,
    );
  return [
    ...new Set(
      v.flatMap((c): Capability[] => {
        if (isBasicCapability(c)) return [c];
        const g = typeof c === "string" ? splitGithubCapability(c) : undefined;
        return g ? [githubCapability(g.repo, g.level)] : [];
      }),
    ),
  ];
}

/** AIが書いた編集を、AIDC の操作の形に直す。変わる項目だけを残し、変更前と変更後を記録する */
export function normalizeEdit(db: DatabaseSync, o: Raw, i: number, allowing: ReadonlySet<string> = new Set()): EditOp {
  const kind = o.kind as EditOp["kind"];
  const label = `${i + 1}番目の操作（${kind}）`;
  const str = (k: string, max: number, name: string, required = false): string | undefined => {
    const v = o[k];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "string") throw new AdvisorToolError(`${label}の ${k}（${name}）は文字で書いてください`);
    const t = v.trim();
    if (required && !t) throw new AdvisorToolError(`${label}の ${k}（${name}）を空にはできません`);
    if (t.length > max)
      throw new AdvisorToolError(`${label}の ${k}（${name}）が長すぎます（${max}文字まで。いまは${t.length}文字）`);
    return t;
  };
  /**
   * 編集する対象の名前。k（例：role）がなければ、alt（例：name）を対象の名前として読む。
   * そのときの新しい名前は new_<alt> に書く。返すのは対象の名前と、新しい名前を読む項目
   */
  const target = (k: string, name: string, alt?: string) => {
    const read = (key: string) => {
      const v = o[key];
      return typeof v === "string" ? v.trim().replace(/^@/, "") : "";
    };
    const t = read(k);
    if (t) return { t, rename: alt };
    const a = alt && read(alt);
    if (a) return { t: a, rename: `new_${alt}` };
    throw new AdvisorToolError(`${label}に ${k}（編集する${name}）がありません`);
  };
  /**
   * 長い文章。全文（k）か、一部だけを替える指定（k_edits：find を replace に替える。上から順に）で受け取り、
   * 変えた後の全文を返す。find は今の文章にちょうど1か所あるものだけ
   */
  const long = (k: string, max: number, name: string, cur: string, required = false): string | undefined => {
    const edits = o[`${k}_edits`];
    if (edits === undefined || edits === null) return str(k, max, name, required);
    if (o[k] !== undefined)
      throw new AdvisorToolError(`${label}：${k} と ${k}_edits は、どちらか一方だけ書いてください`);
    if (!Array.isArray(edits) || !edits.length)
      throw new AdvisorToolError(`${label}の ${k}_edits は、{ find, replace } の配列で書いてください`);
    let text = cur;
    edits.forEach((x, j) => {
      const e = (x && typeof x === "object" ? x : {}) as Raw;
      const at = `${label}の ${k}_edits の${j + 1}番目`;
      const find = typeof e.find === "string" ? e.find : "";
      if (!find.trim()) throw new AdvisorToolError(`${at}に find（替える前の文）がありません`);
      if (typeof e.replace !== "string")
        throw new AdvisorToolError(`${at}に replace（替えた後の文。消すときは空の文字）がありません`);
      const n = text.split(find).length - 1;
      if (n === 0)
        throw new AdvisorToolError(
          `${at}の find が、いまの${name}に見つかりません。道具で今の文章を確かめ、替える部分を1字も変えずに写してください`,
        );
      if (n > 1)
        throw new AdvisorToolError(
          `${at}の find が、いまの${name}に${n}か所あります。前後の文も含めて、1か所に決まるようにしてください`,
        );
      const replace = e.replace;
      text = text.replace(find, () => replace);
    });
    const t = text.trim();
    if (required && !t) throw new AdvisorToolError(`${label}：${name}を空にはできません`);
    if (t.length > max)
      throw new AdvisorToolError(
        `${label}：替えた後の${name}が長すぎます（${max}文字まで。${t.length}文字になります）`,
      );
    return text;
  };
  const changes: EditChange[] = [];
  const patch: Record<string, unknown> = {};
  /** 社員ができることが増えるか */
  let widens = false;
  const notes: string[] = [];
  const put = (key: string, value: unknown, change: EditChange) => {
    // 保存するときに前後の空白は除くため、それだけの違いは変更にしない
    if (change.before.trim() === change.after.trim()) return;
    patch[key] = value;
    changes.push(change);
  };
  const done = (op: Omit<EditOp, "kind" | "changes" | "patch">): EditOp => {
    if (!changes.length)
      throw new AdvisorToolError(
        `${label}に、いまと違う値がありません。変える項目だけを、変えた後の値で書いてください`,
      );
    return { kind, ...op, changes, patch, widens, ...(notes.length && { notes }) };
  };

  switch (kind) {
    case "edit_project": {
      const { t: title, rename } = target("project", "プロジェクトの名前", "title");
      const all = projects(db).filter((p) => p.title === title);
      if (!all.length)
        throw new AdvisorToolError(`プロジェクト「${title}」はありません。list_projects で名前を確かめてください`);
      const drafts = all.filter((p) => p.status === "draft");
      if (!drafts.length)
        throw new AdvisorToolError(
          `プロジェクト「${title}」は依頼済みのため、内容を編集できません（未依頼のものだけ）。権限モード・サンドボックス・標準で試すは edit_project_settings、許可ルールは edit_rules で変えられます`,
        );
      if (drafts.length > 1)
        throw new AdvisorToolError(`未依頼のプロジェクト「${title}」が${drafts.length}件あり、どれか決められません`);
      const p = project(db, drafts[0]?.id ?? "");
      if (!p) throw new AdvisorToolError(`プロジェクト「${title}」はありません`);
      const text = (k: string, name: string, max: number, cur: string, required = false) => {
        const v = long(k, max, name, cur, required);
        if (v !== undefined) put(k, v, { label: name, before: cur, after: v, long: true });
      };
      const t = rename && str(rename, 200, "プロジェクト名", true);
      if (t) put("title", t, { label: "プロジェクト名", before: p.title, after: t });
      text("body", "内容", 8000, p.body, true);
      text("goal", "目標・合格条件", 4000, p.goal, true);
      if (typeof o.completion_approval === "boolean")
        put("completionApproval", o.completion_approval, {
          label: "完了承認",
          before: p.completionApproval ? "必要" : "不要",
          after: o.completion_approval ? "必要" : "不要",
        });
      text("refs", "参考資料", 4000, p.refs);
      text("notes", "補足", 4000, p.notes);
      return done({ id: p.id, version: p.version, name: p.title });
    }
    case "edit_department": {
      const { t: name, rename } = target("department", "部署の名前", "name");
      const d = org(db).departments.find((x) => x.name === name && !x.dissolved);
      if (!d) throw new AdvisorToolError(`部署「${name}」はありません。get_organization で名前を確かめてください`);
      const v = rename && str(rename, 30, "部署名", true);
      if (v) put("name", v, { label: "部署名", before: d.name, after: v });
      const domain = str("domain", 400, "担当領域", true);
      if (domain !== undefined) put("domain", domain, { label: "担当領域", before: d.domain, after: domain });
      const policy = long("policy", 4000, "方針", d.policy);
      if (policy !== undefined) put("policy", policy, { label: "方針", before: d.policy, after: policy, long: true });
      if (o.allowed !== undefined)
        throw new AdvisorToolError(
          "部署は権限を持ちません。権限は1人ずつ持つため、部員ごとに edit_employee の capabilities で書いてください",
        );
      return done({ id: d.id, version: d.version, name: d.name });
    }
    case "edit_role": {
      const { t: name, rename } = target("role", "役割の名前", "name");
      const r = one<{
        id: string;
        name: string;
        position: string;
        model: string | null;
        effort: string | null;
        skill_version: number;
        version: number;
        tools: string;
        tools_off: string;
      }>(db, "SELECT * FROM roles WHERE name = ? AND deleted_at IS NULL", name);
      if (!r)
        throw new AdvisorToolError(`役割「${name}」はありません。get_organization で役割の一覧を確かめてください`);
      if (r.position === "advisor")
        throw new AdvisorToolError(
          `役割「${r.name}」は相談役自身の役割のため、相談役からは編集できません。CEOが「人事 › 役割」から直します`,
        );
      const skill =
        one<{ body: string }>(
          db,
          "SELECT body FROM role_skills WHERE role_id = ? AND version = ?",
          r.id,
          r.skill_version,
        )?.body ?? "";
      const v = rename && str(rename, 20, "役割の名前", true);
      if (v) put("name", v, { label: "役割の名前", before: r.name, after: v });
      if (r.position !== "ceo") {
        if (typeof o.model === "string" && MODELS.includes(o.model))
          put("model", o.model, { label: "推奨モデル", before: modelText(r.model), after: modelText(o.model) });
        if (typeof o.effort === "string" && EFFORTS.includes(o.effort))
          put("effort", o.effort, {
            label: "推奨の effort レベル",
            before: effortText(r.effort),
            after: effortText(o.effort),
          });
      }
      const sk = long("skill", 20_000, "共通スキル", skill, true);
      if (sk !== undefined) put("skill", sk, { label: "共通スキル", before: skill, after: sk, long: true });
      const tools = toolEdits(db, o, { own: toolList(r.tools), off: toolList(r.tools_off) }, label, allowing);
      if (tools && r.position !== "manager" && r.position !== "member")
        throw new AdvisorToolError(`${label}：役割「${r.name}」には、スキル・プラグイン・MCP を決められません`);
      if (tools?.changes.length) {
        patch.tools = tools.own;
        patch.toolsOff = tools.off;
        changes.push(...tools.changes);
        widens = tools.widens;
        const n = one<{ n: number }>(
          db,
          "SELECT count(*) AS n FROM employees WHERE role_id = ? AND status = 'active'",
          r.id,
        )?.n;
        notes.push(`この役割の社員${n ?? 0}人に効きます。`);
      }
      return done({ id: r.id, version: r.version, name: r.name });
    }
    case "edit_employee": {
      const { t: handle } = target("handle", "社員の@ID");
      const row = one<{ id: string }>(db, "SELECT id FROM employees WHERE handle = ? AND status = 'active'", handle);
      const e = row && employeeDetail(db, row.id);
      if (!e) throw new AdvisorToolError(`@${handle} の社員はいません。get_organization で確かめてください`);
      if (e.position === "advisor")
        throw new AdvisorToolError(
          "相談役自身は、相談役からは編集できません。CEOが「人事 › 社員」から直します（相談役が自分への指示を変えないため）",
        );
      const ceo = e.position === "ceo";
      const only = (k: string) => {
        if (ceo && (o[k] !== undefined || o[`${k}_edits`] !== undefined))
          throw new AdvisorToolError(`${label}：CEOは名前・ID・見た目だけ編集できます（${k} は変えられません）`);
        return !ceo;
      };
      const v = str("name", 40, "名前", true);
      if (v !== undefined) put("name", v, { label: "名前", before: e.name, after: v });
      const kana = str("kana", 40, "ふりがな");
      if (kana !== undefined) put("kana", kana, { label: "ふりがな", before: e.kana, after: kana });
      const h = str("new_handle", 64, "新しいID", true);
      if (h !== undefined) {
        const nh = h.replace(/^@/, "").toLowerCase();
        put("handle", nh, { label: "ID", before: `@${e.handle}`, after: `@${nh}` });
      }
      if (only("role") && o.role !== undefined) {
        const rn = str("role", 20, "役割", true) ?? "";
        const role = one<{ id: string; position: string; name: string }>(
          db,
          "SELECT id, position, name FROM roles WHERE name = ? AND deleted_at IS NULL",
          rn,
        );
        if (role?.position !== "member")
          throw new AdvisorToolError(
            `${label}：役割「${rn}」はメンバーの役割にありません。「人事 › 役割」の一覧から選んでください`,
          );
        put("roleId", role.id, { label: "役割", before: e.roleName, after: role.name });
        // 役割を移すと、付く MCP と外れているスキル・プラグインも変わる
        const of = (id: string) => {
          const x = one<{ tools: string; tools_off: string }>(
            db,
            "SELECT tools, tools_off FROM roles WHERE id = ?",
            id,
          );
          return { tools: toolList(x?.tools), off: toolList(x?.tools_off) };
        };
        const [was, next] = [of(e.roleId), of(role.id)];
        if (next.tools.some((c) => !was.tools.includes(c)) || was.off.some((c) => !next.off.includes(c))) {
          widens = true;
          notes.push(`役割「${role.name}」の MCP とスキル・プラグインを使えるようになります。`);
        }
      }
      if (only("model") && typeof o.model === "string" && MODELS.includes(o.model))
        put("model", o.model, { label: "モデル", before: modelText(e.model), after: modelText(o.model) });
      if (only("effort") && typeof o.effort === "string" && EFFORTS.includes(o.effort))
        put("effort", o.effort, { label: "effort レベル", before: effortText(e.effort), after: effortText(o.effort) });
      if (only("profile")) {
        const pr = long("profile", 4000, "担当業務", e.profile);
        if (pr !== undefined) put("profile", pr, { label: "担当業務", before: e.profile, after: pr, long: true });
      }
      if (only("skill")) {
        const sk = long("skill", 20_000, "個別スキル", e.skill);
        if (sk !== undefined) put("skill", sk, { label: "個別スキル", before: e.skill, after: sk, long: true });
      }
      // 社員の権限（Q110）。前の名前 decision_range も受け付ける
      const capKey = o.capabilities !== undefined ? "capabilities" : "decision_range";
      if (only(capKey) && o[capKey] !== undefined) {
        const basic = e.capabilities.filter((c) => !isToolCapability(c));
        const range = readCaps(o[capKey], capKey, label);
        // MCP は、ここに書かなくても残す
        put("capabilities", [...range, ...e.capabilities.filter(isToolCapability)], {
          label: "社員の権限",
          before: capsText(basic),
          after: capsText(range),
          authority: true,
        });
        if (range.some((c) => !basic.includes(c))) widens = true;
      }
      if (only("tools_add") && only("tools_remove")) {
        const role = roleTools(db, e.id);
        const tools = toolEdits(
          db,
          o,
          {
            own: e.capabilities.filter(isToolCapability),
            off: role.off,
            role: { tools: role.tools, off: role.roleOff },
          },
          label,
          allowing,
        );
        if (tools?.changes.length) {
          const base = (patch.capabilities as Capability[] | undefined) ?? e.capabilities;
          const own = [...base.filter((c) => !isToolCapability(c)), ...tools.own];
          if (own.join() !== e.capabilities.join()) patch.capabilities = own;
          if (tools.off.join() !== [...role.off].sort().join()) patch.toolsOff = tools.off;
          changes.push(...tools.changes);
          widens ||= tools.widens;
        }
      }
      let look: EditOp["look"];
      if (o.look !== undefined) {
        const cur = e.appearance && readAppearance(e.appearance);
        const next = editLook(cur, parseLookSpec(o.look));
        if (!cur || cur.gender !== next.gender || JSON.stringify(cur.parts) !== JSON.stringify(next.parts)) {
          patch.appearance = next;
          changes.push({ label: "見た目", before: cur ? lookSummary(cur) : "なし", after: lookSummary(next) });
          look = { before: cur ?? next, after: next, position: e.position };
        }
      }
      const op = done({ id: e.id, version: e.version, name: `${e.name}（@${e.handle}）` });
      return look ? { ...op, look } : op;
    }
  }
}

/**
 * 見た目の一部を変える。性別を変えるときは作り直し、それ以外は指定したパーツと色だけを替える
 * （ほかのパーツは今のまま残す）
 */
function editLook(cur: Appearance | null, spec: ReturnType<typeof parseLookSpec>): Appearance {
  if (!cur || (spec.gender && spec.gender !== cur.gender)) return generateLook(spec, cur?.seed ?? 1, cur?.fixed ?? []);
  let parts = cur.parts;
  const given = Object.keys(spec).filter((k) => k !== "gender") as LookKey[];
  for (const k of given) parts = withPart(parts, k, spec[k] as string, [...cur.fixed, ...given]);
  return { ...cur, parts };
}

/** 案を出した後に対象が変わっていないかを確かめる（実行の前に、まとめて） */
export function checkEditVersions(db: DatabaseSync, ops: readonly { kind: string }[]) {
  for (const x of ops) {
    if (isRightsKind(x.kind)) checkRights(db, x as RightsOp);
    if (!isEditKind(x.kind)) continue;
    const op = x as EditOp;
    const table = {
      edit_project: "projects",
      edit_department: "departments",
      edit_role: "roles",
      edit_employee: "employees",
    }[op.kind];
    const cur = one<{ version: number }>(db, `SELECT version FROM ${table} WHERE id = ?`, op.id);
    if (!cur) throw new OperationError(`${editTarget(op)}が見つかりません。削除された可能性があります`, 404);
    if (cur.version !== op.version)
      throw new OperationError(
        `案を出した後に${editTarget(op)}が変更されたため、実行できません。古い内容で上書きしないよう、相談役に案を出し直してもらってください`,
        409,
      );
  }
}

/** 編集を行う（まとめて書き込む中で呼ぶ）。いまの値に、変える項目だけを重ねる */
export function applyEdit(ctx: Ctx, op: EditOp): { label: string; id: string } {
  const db = ctx.db;
  const p = op.patch;
  switch (op.kind) {
    case "edit_project": {
      const cur = project(db, op.id);
      if (!cur) throw new OperationError("プロジェクトが見つかりません", 404);
      updateProject(ctx, op.id, {
        title: cur.title,
        body: cur.body,
        goal: cur.goal,
        completionApproval: cur.completionApproval,
        refs: cur.refs,
        notes: cur.notes,
        schedule: cur.schedule,
        ...p,
        version: cur.version,
      });
      return { label: `プロジェクト「${(p.title as string) ?? cur.title}」を編集`, id: op.id };
    }
    case "edit_department": {
      const cur = org(db).departments.find((d) => d.id === op.id && !d.dissolved);
      if (!cur) throw new OperationError("部署が見つかりません", 404);
      // 権限を1人ずつ持つ形にする前（v0.98 より前）に用意した案
      if (p.allowed !== undefined)
        throw new OperationError(
          "部署の権限はなくなり、社員が1人ずつ持つ形になりました。相談役に案を出し直してもらってください",
          409,
        );
      updateDepartment(ctx, op.id, {
        name: cur.name,
        domain: cur.domain,
        policy: cur.policy,
        ...p,
        version: cur.version,
      });
      return { label: `部署「${(p.name as string) ?? cur.name}」を編集`, id: op.id };
    }
    case "edit_role": {
      const cur = one<{
        name: string;
        model: string | null;
        effort: string | null;
        skill_version: number;
        version: number;
      }>(
        db,
        "SELECT name, model, effort, skill_version, version FROM roles WHERE id = ? AND deleted_at IS NULL",
        op.id,
      );
      if (!cur) throw new OperationError("役割が見つかりません", 404);
      const skill =
        one<{ body: string }>(
          db,
          "SELECT body FROM role_skills WHERE role_id = ? AND version = ?",
          op.id,
          cur.skill_version,
        )?.body ?? "";
      updateRole(ctx, op.id, {
        name: cur.name,
        model: cur.model,
        effort: cur.effort,
        skill,
        ...p,
        version: cur.version,
      });
      return { label: `役割「${(p.name as string) ?? cur.name}」を編集`, id: op.id };
    }
    case "edit_employee": {
      const cur = one<{ name: string; version: number }>(db, "SELECT name, version FROM employees WHERE id = ?", op.id);
      if (!cur) throw new OperationError("社員が見つかりません", 404);
      editEmployee(ctx, op.id, { ...p, version: cur.version });
      return { label: `${(p.name as string) ?? cur.name}を編集`, id: op.id };
    }
  }
}
