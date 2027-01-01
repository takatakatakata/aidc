// 業務履歴の内容の1文（要件 Q019、v0.136）。「誰の、どの仕事が、どうなったか」が分かる形にする。
// 社員のAIが使う道具の記録は、AIへの返事（次に何をするかの案内や内部の番号を含む）をそのまま残している。
// 記録は書き換えず、表示と出力のときに、残してある入力から1文を作る。作れないときは記録の文をそのまま出す。
import type { DatabaseSync } from "node:sqlite";
import { renderer } from "./names.ts";
import { capabilityLabel } from "./permissions.ts";
import { all, one } from "./util.ts";

export interface HistoryRow {
  at: string;
  kind: string;
  summary: string;
  data: string;
  run_id: string | null;
  task_id: string | null;
}

/** 長い本文は、一覧で読める長さにする */
const MAX = 60;
const short = (v: unknown) => {
  const s = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  const chars = [...s];
  return chars.length > MAX ? `${chars.slice(0, MAX).join("")}…` : s;
};

interface Facts {
  input: Record<string, unknown>;
  /** 記録の文（社員は内部の識別子のまま） */
  summary: string;
  /** 「ステップの名前」。分からなければ空 */
  step: string;
  /** 記録の文に最初に出てくる社員の名前。分からなければ空 */
  person: string;
}

/** 種類ごとの1文。空を返すと、記録の文をそのまま出す */
const TEXTS: Record<string, (f: Facts) => string> = {
  "tool:submit_plan": ({ summary }) => {
    const v = /第(\d+)版/.exec(summary)?.[1];
    return `計画書${v ? `（第${v}版）` : ""}をCEOに提出`;
  },
  "tool:request_work": ({ step, person }) => (step ? `${person ? `${person}に` : ""}${step}を依頼` : ""),
  "tool:review_work": ({ input, step, person }) => {
    if (!step) return "";
    if (input.decision === "return") return `${person ? `${person}の` : ""}${step}を差し戻し`;
    return input.decision === "accept" ? `${step}の報告を受理` : "";
  },
  "tool:complete_step": ({ step, summary }) => {
    if (!step) return "";
    return summary.includes("承認をCEOに依頼") ? `${step}の承認をCEOに依頼` : `ステップ${step}を完了`;
  },
  "tool:submit_report": ({ step }) => (step ? `${step}の結果を部長に報告` : ""),
  "tool:report_blocker": ({ step }) => (step ? `${step}の手詰まりを部長に報告` : ""),
  "tool:save_document": ({ input, summary }) => {
    const title = short(input.title);
    if (!title) return "";
    return summary.includes("同じ内容のため") ? `資料「${title}」は変更なし` : `資料「${title}」を保存`;
  },
  "tool:read_document": ({ input }) => {
    const title = short(input.title);
    return title ? `資料「${title}」を確認` : "資料を確認";
  },
  "tool:list_documents": () => "資料の一覧を確認",
  "tool:message_ceo": ({ input }) => {
    const body = short(input.body);
    if (!body) return "";
    return input.question === true ? `CEOに質問：${body}` : `CEOに連絡：${body}`;
  },
  "tool:report_completion": ({ summary }) =>
    summary.startsWith("完了承認") ? "完了承認をCEOに依頼" : "プロジェクトの完了を報告",
  "tool:report_cancellation": () => "中止時点の実績書を提出し、プロジェクトを中止",
  "tool:request_permission": ({ input }) => {
    const c = permission(input.capability);
    return c ? `権限「${c}」を部長に申請` : "";
  },
  "tool:decide_permission": ({ person }) => `${person ? `${person}の` : ""}権限の申請を却下`,
  "tool:request_decision": ({ input }) => {
    const title = short(input.title);
    return title ? `CEOに決裁を依頼：${title}` : "";
  },
  "tool:request_staff": ({ input }) => {
    const role = short(input.role);
    return role ? `CEOに人員の追加を依頼：${role}` : "";
  },
  "tool:submit_application": ({ input }) => {
    const service = short(input.service);
    return service ? `CEOに導入を依頼：${service}` : "";
  },
  "tool:inspect_tool": ({ input }) => {
    const name = short(input.name) || short(input.path);
    return name ? `「${name}」を導入の前に調査` : "";
  },
  "tool:request_tool_install": ({ input }) => {
    const name = short(input.name);
    return name ? `「${name}」の導入をCEOに申請` : "";
  },
  "tool:report_tool_check": ({ input }) => {
    const name = short(input.name);
    return name ? `「${name}」の確認の結果をCEOに提出：${input.result === "ok" ? "問題なし" : "問題あり"}` : "";
  },
  agent_run: ({ summary }) => {
    const m = /の(実行|相談への回答)：(完了$|失敗（([\s\S]*)）$)/.exec(summary);
    if (!m) return "";
    const what = m[1] === "実行" ? "AIの実行" : "相談への回答";
    if (m[2] === "完了") return `${what}が完了`;
    return `${what}が失敗${m[3]?.trim() ? `：${short(m[3])}` : ""}`;
  },
  ceo_decision: ({ summary }) => decision(summary),
};

/** 1文を作り直す種類 */
export const REWRITTEN_KINDS = Object.keys(TEXTS);

const permission = (c: unknown) => (typeof c === "string" && c.trim() ? capabilityLabel(c.trim()) : "");

/** CEOの判断。記録の文は「依頼の題名：答え」 */
function decision(summary: string): string {
  const m = /^([\s\S]*)：(承認|差し戻し|回答|確認)$/.exec(summary);
  if (!m) return "";
  const [, title = "", answer = ""] = m;
  const plan = /^(計画書|計画の変更)の確認：[\s\S]*?(（第\d+版）)?$/.exec(title);
  if (plan) return `${plan[1]}${plan[2] ?? ""}を${answer}`;
  const stage = /^ステップ\d+(「[\s\S]*」)の承認$/.exec(title);
  if (stage) return `ステップ${stage[1]}を${answer}`;
  if (title.startsWith("完了承認：")) return answer === "承認" ? "プロジェクトの完了を承認" : `完了承認を${answer}`;
  if (title.startsWith("質問：")) return `質問に回答：${title.slice(3)}`;
  if (answer === "確認") return `${title}を確認`;
  return "";
}

/** 業務履歴の内容を作る関数を返す（一覧1回ごとに作る。社員とステップの名前は覚えておく） */
export function historyTexts(db: DatabaseSync): (h: HistoryRow) => string {
  const show = renderer(db);
  let names: { byId: Map<string, string>; byHandle: Map<string, string> } | undefined;
  const steps = new Map<string, string>();

  const personIn = (summary: string) => {
    const m = /<(?:@|who:)([A-Za-z0-9_-]+)>|@([a-z0-9][a-z0-9._-]*)/.exec(summary);
    if (!m) return "";
    if (!names) {
      const people = all<{ id: string; name: string; handle: string }>(db, "SELECT id, name, handle FROM employees");
      names = {
        byId: new Map(people.map((p) => [p.id, p.name])),
        byHandle: new Map(people.map((p) => [p.handle, p.name])),
      };
    }
    return (m[1] ? names.byId.get(m[1]) : names.byHandle.get(m[2] ?? "")) ?? "";
  };

  /** ステップの名前。作業の記録ならその作業の、部長の記録なら、そのときの承認された計画書の番号から探す */
  const stepOf = (h: HistoryRow, seq: unknown) => {
    const n = Number(seq);
    if (!h.task_id && !(h.run_id && Number.isInteger(n))) return "";
    const key = h.task_id ?? `${h.run_id}/${n}/${h.at}`;
    const saved = steps.get(key);
    if (saved !== undefined) return saved;
    const title = h.task_id
      ? one<{ title: string }>(
          db,
          "SELECT s.title FROM tasks t JOIN plan_steps s ON s.id = t.step_id WHERE t.id = ?",
          h.task_id,
        )?.title
      : one<{ title: string }>(
          db,
          `SELECT s.title FROM plan_steps s JOIN plans p ON p.id = s.plan_id
            WHERE p.run_id = ? AND s.seq = ? AND p.status = 'approved' AND p.decided_at <= ?
            ORDER BY p.revision DESC LIMIT 1`,
          h.run_id as string,
          n,
          h.at,
        )?.title;
    const text = title ? `「${title}」` : "";
    steps.set(key, text);
    return text;
  };

  return (h) => {
    const make = TEXTS[h.kind];
    if (!make) return show(h.summary);
    let input: Record<string, unknown> = {};
    try {
      const data = JSON.parse(h.data) as { input?: unknown };
      if (data.input && typeof data.input === "object") input = data.input as Record<string, unknown>;
    } catch {
      // 壊れた記録は、記録の文から分かる範囲で作る
    }
    const text = make({
      input,
      summary: h.summary,
      get step() {
        return stepOf(h, input.step);
      },
      get person() {
        return personIn(h.summary);
      },
    });
    return show(text || h.summary);
  };
}
