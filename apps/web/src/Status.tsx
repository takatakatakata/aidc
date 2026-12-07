import type { HealthResponse } from "@aidc/shared";
import { useCallback, useEffect, useState } from "react";
import { call, errorText } from "./api.ts";
import { useApp } from "./context.tsx";
import { Sheet } from "./ui.tsx";

type State = { kind: "loading" } | { kind: "ok"; health: HealthResponse } | { kind: "error"; message: string };

/** 実行サービス・保存・AI接続の状態 */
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

export function StatusSheet({ onBack }: { onBack?: () => void }) {
  const { nav } = useApp();
  const { state, check } = useHealth();
  return (
    <Sheet
      title="接続の状態"
      onClose={nav.close}
      onBack={onBack}
      footer={
        <button type="button" className="btn" onClick={() => void check()}>
          もう一度確認する
        </button>
      }
    >
      {state.kind === "loading" && <p className="muted">確認しています…</p>}
      {state.kind === "error" && (
        <div className="status" aria-live="polite">
          <Row label="実行サービス" value="接続できません" note={state.message} bad />
        </div>
      )}
      {state.kind === "ok" && (
        <div className="status" aria-live="polite">
          <Row label="実行サービス" value="接続しています" note={`版 ${state.health.appVersion}`} />
          <Row
            label="保存（SQLite）"
            value={state.health.store.ok ? "使えます" : "使えません"}
            note={`保存データの版 ${state.health.store.schemaVersion}`}
            bad={!state.health.store.ok}
          />
          <Row
            label="AI接続"
            value={state.health.agent.mode === "replay" ? "試験用の応答" : "Claude Code"}
            note={[state.health.agent.detail, state.health.agent.version].filter(Boolean).join("・")}
            bad={!state.health.agent.available}
          />
        </div>
      )}
    </Sheet>
  );
}

function Row({ label, value, note, bad }: { label: string; value: string; note?: string; bad?: boolean }) {
  return (
    <div className="row">
      <span className="label">{label}</span>
      <span className={bad ? "value bad" : "value"}>{value}</span>
      {note && <span className="note">{note}</span>}
    </div>
  );
}
