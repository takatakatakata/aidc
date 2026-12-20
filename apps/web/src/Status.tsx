import type { HealthResponse } from "@aidc/shared";
import { useCallback, useEffect, useState } from "react";
import { call, errorText } from "./api.ts";

type State = { kind: "loading" } | { kind: "ok"; health: HealthResponse } | { kind: "error"; message: string };

/** 実行サービス・保存・Claude Code への接続の状態 */
export function useHealth() {
  const [state, setState] = useState<State>({ kind: "loading" });
  const check = useCallback(async () => {
    try {
      setState({ kind: "ok", health: await call<HealthResponse>("GET", "/api/health") });
    } catch (e) {
      setState({ kind: "error", message: errorText(e) });
    }
  }, []);
  useEffect(() => {
    void check();
  }, [check]);
  return { state, check };
}
