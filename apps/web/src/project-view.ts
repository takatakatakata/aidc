// プロジェクトの詳細で見ていた場所（要件 Q078）。資料や計画書を開いて「戻る」で戻ったときに、同じタブと位置から見せる。
// 一覧などから開き直したときは忘れ、状態に合ったタブから始める（Sheets.tsx）

export type ProjectTab = "plan" | "flow" | "out" | "body" | "set" | "rounds";

export interface ProjectView {
  tab?: ProjectTab;
  scroll?: number;
  /** 出していたCEOの対応 */
  item?: string;
}

const views = new Map<string, ProjectView>();

export const projectView = (id: string): ProjectView => views.get(id) ?? {};
export const keepView = (id: string, v: ProjectView) => void views.set(id, { ...views.get(id), ...v });
export const forgetView = (id: string) => void views.delete(id);
