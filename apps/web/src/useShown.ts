import type { CeoRequest } from "@aidc/shared";
import { useRef } from "react";
import { isOpen } from "./labels.ts";

/**
 * 受信箱の「対応待ち」に一度出した依頼は、対応済みになっても画面を離れるまで残す。
 * 自分の操作の結果や、ほかの端末で先に対応されたこと（「すでに対応済み」）が見えるようにするため
 */
export function useShownOpen(list: CeoRequest[] | undefined) {
  const shown = useRef(new Set<string>());
  for (const r of list ?? []) if (isOpen(r)) shown.current.add(r.id);
  return (r: CeoRequest) => isOpen(r) || shown.current.has(r.id);
}
