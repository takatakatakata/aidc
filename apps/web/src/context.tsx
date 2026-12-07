import type { CeoRequest, Org } from "@aidc/shared";
import { createContext, useContext } from "react";

/** 重ねて開くシート */
export type SheetState =
  | { kind: "projects" }
  | { kind: "project"; id: string }
  | { kind: "form"; id?: string }
  | { kind: "request"; id: string }
  | { kind: "plan"; requestId: string }
  | { kind: "document"; id: string }
  | { kind: "usage" }
  | { kind: "settings"; tab?: "ai" | "run" | "company" }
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
  | { kind: "dept"; id?: string }
  | { kind: "dissolve"; id: string }
  | { kind: "roles"; id?: string }
  | { kind: "role-edit"; id?: string };

export interface Nav {
  /** シートを開く（前のシートには「戻る」で戻れる） */
  open(s: SheetState): void;
  /** いまのシートを置き換える */
  replace(s: SheetState): void;
  back(): void;
  close(): void;
  /** Message を開く。部署の部屋か受信箱 */
  message(target: { departmentId: string } | { inbox: true; requestId?: string }): void;
}

export interface AppData {
  org?: Org;
  inbox?: CeoRequest[];
  reloadInbox(): void;
  nav: Nav;
}

export const AppContext = createContext<AppData | null>(null);

export function useApp() {
  const v = useContext(AppContext);
  if (!v) throw new Error("AppContext がありません");
  return v;
}
