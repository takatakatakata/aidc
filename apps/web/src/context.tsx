import type { CeoRequest, OpConfirm, Org, RuleScope, ToolKind } from "@aidc/shared";
import { createContext, useContext, useEffect, useId, useRef } from "react";

/** 重ねて開くシート */
export type SheetState =
  | { kind: "projects"; filter?: string }
  | { kind: "project"; id: string }
  | { kind: "form"; id?: string }
  | { kind: "request"; id: string }
  /** 部署の側から、未依頼のプロジェクトを選んで依頼する（部署の詳細・部屋の見出し） */
  | { kind: "request-to"; departmentId: string }
  | { kind: "plan"; requestId: string }
  | { kind: "document"; id: string; version?: number }
  | { kind: "library"; place?: string }
  | { kind: "usage" }
  | {
      kind: "settings";
      /** 開く分類。なければ最初の分類 */
      tab?: SettingsTab;
      /** ツールの分類の中で、初めから開いておく一覧（許可ルールから戻ったとき） */
      tool?: ToolKind;
    }
  /** page は目次の項目（設定から戻ったときに同じ項目を開く） */
  | { kind: "guide"; page?: string }
  /** 初回の案内（PCでだけ） */
  | { kind: "setup" }
  /** アップデート（PCでだけ） */
  | { kind: "update" }
  | { kind: "history" }
  | { kind: "hr" }
  | { kind: "person"; id: string }
  | { kind: "person-edit"; id: string }
  | {
      kind: "hire";
      departmentId?: string | null;
      from?: string;
      position?: "member" | "manager";
      /** 人員の追加依頼から始めるときの役割と担当業務 */
      roleId?: string;
      profile?: string;
    }
  | { kind: "dept"; id?: string; chart?: boolean; caps?: boolean }
  | { kind: "overview" }
  | { kind: "dissolve"; id: string }
  | { kind: "roles"; id?: string }
  | { kind: "role-edit"; id?: string }
  /** 許可ルール（会社全体・社員・プロジェクト）。mcp は初めに開く MCP の名前 */
  | { kind: "rules"; scope: RuleScope; id?: string; mcp?: string };

/** Message で開くところ：部署の部屋、受信箱、相談役の部屋 */
export type MessageTarget =
  | { departmentId: string }
  | { inbox: true; requestId?: string }
  | { advisor: true; threadId?: string };

export interface Nav {
  /** シートを開く（前のシートには「戻る」で戻れる） */
  open(s: SheetState): void;
  /** いまのシートを置き換える */
  replace(s: SheetState): void;
  back(): void;
  close(): void;
  /** Message を開く。部署の部屋、受信箱、相談役の部屋 */
  message(target: MessageTarget): void;
}

/**
 * 作成画面の入力を守る（Q106）。入力を変えたまま画面を離れようとしたら、下書きに保存するかを尋ねる
 */
export interface LeaveGuard {
  /** 保存していない入力があるか */
  dirty(): boolean;
  /** 下書きに保存する。保存できたら true */
  save(): Promise<boolean>;
  /** 下書きに残せない画面（設定）。離れる前に、失われることだけを確かめる */
  plain?: boolean;
}

/** 設定の分類（左の一覧の項目） */
export type SettingsTab =
  | "device"
  | "stop"
  | "perm"
  | "tools"
  | "model"
  | "run"
  | "company"
  | "look"
  | "notify"
  | "mobile"
  | "data"
  | "app";

/** 自分の保存を持つ欄（トークンや機密値の入力など）が、書きかけであることを設定の画面に知らせる */
export const UnsavedContext = createContext<((id: string, on: boolean) => void) | null>(null);

export function useUnsaved(on: boolean) {
  const id = useId();
  const tell = useContext(UnsavedContext);
  useEffect(() => {
    tell?.(id, on);
    return () => tell?.(id, false);
  }, [tell, id, on]);
}

export interface AppData {
  org?: Org;
  inbox?: CeoRequest[];
  reloadInbox(): void;
  /** 社員の範囲外の権限プロンプト（Q123）。答えを待つものと最近答えたもの */
  ops?: OpConfirm[];
  reloadOps(): void;
  nav: Nav;
  /** いま開いている作成画面の守り。画面を閉じるときに外す */
  setGuard(g: LeaveGuard | null): void;
  /** 画面の中で入力を捨てる操作（ほかの下書きを開く・部署の一覧で別の項目を選ぶ）の前に、守りを通す */
  leave(go: () => void, dirty?: boolean): void;
}

export const AppContext = createContext<AppData | null>(null);

export function useApp() {
  const v = useContext(AppContext);
  if (!v) throw new Error("AppContext がありません");
  return v;
}

/** 下書きに残せない変更（権限、部署の編集）を守る。保存していない変更があるまま離れようとしたら確かめる */
export function usePlainGuard(on: boolean) {
  const { setGuard } = useApp();
  const dirty = useRef(on);
  dirty.current = on;
  useEffect(() => {
    setGuard({ dirty: () => dirty.current, save: async () => false, plain: true });
    return () => setGuard(null);
  }, [setGuard]);
}
