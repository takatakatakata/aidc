import type { HealthResponse } from "@aidc/shared";
import { useCallback, useEffect, useState } from "react";
import { api } from "./api.ts";

type State =
  | { kind: "loading" }
  | { kind: "ok"; health: HealthResponse; checkedAt: Date }
  | { kind: "error"; message: string };

const time = (d: Date) => d.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** M0：起動の確認だけを行う画面。M2以降で本来の画面に置き換える */
export function App() {
  const [state, setState] = useState<State>({ kind: "loading" });

  const check = useCallback(async () => {
    try {
      const res = await api<HealthResponse>("GET", "/api/health");
      if (res.status !== 200) throw new Error(`実行サービスが応答しません（${res.status}）`);
      setState({ kind: "ok", health: res.body, checkedAt: new Date() });
    } catch (e) {
      setState({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  return (
    <main className="page">
      <header className="head">
        <h1>AIDC</h1>
        <p>起動の確認</p>
      </header>

      {state.kind === "loading" && <p className="muted">確認しています…</p>}

      {state.kind === "error" && (
        <section className="status" aria-live="polite">
          <Row label="実行サービス" value="接続できません" note={state.message} bad />
        </section>
      )}

      {state.kind === "ok" && (
        <section className="status" aria-live="polite">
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
        </section>
      )}

      {state.kind !== "loading" && (
        <footer className="foot">
          <button type="button" className="btn" onClick={() => void check()}>
            もう一度確認する
          </button>
          {state.kind === "ok" && <span className="muted">最終確認 {time(state.checkedAt)}</span>}
        </footer>
      )}
    </main>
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
