import type { ReactNode } from "react";

// 設定 › 外部ツールの1つの欄の形（要件「設定 › 外部ツール」、v0.117）：
// 準備の状態、何に使うか、接続の手順（CEO が行うこと）、そのあとに確かめ直すボタンと接続の設定を置く

/** 外部ツールの1つの欄。ready が undefined のあいだは確かめている途中 */
export function ToolSection({
  id,
  title,
  ready,
  purpose,
  steps,
  children,
}: {
  id: string;
  title: string;
  ready: boolean | undefined;
  purpose: ReactNode;
  /** 接続の手順（CEO が行うこと）。準備ができていないときは開いて示し、できているときはたたむ */
  steps: ReactNode[];
  children?: ReactNode;
}) {
  return (
    <section className="section tool-sec" id={`tool-${id}`} aria-labelledby={`tool-${id}-h`}>
      <div className="tool-head">
        <h3 id={`tool-${id}-h`}>{title}</h3>
        <span className={ready === undefined ? "tool-state muted" : ready ? "tool-state ok" : "tool-state need"}>
          {ready === undefined ? "確かめています…" : ready ? "使えます" : "準備が要ります"}
        </span>
      </div>
      <p className="muted tool-purpose">{purpose}</p>
      {/* 状態が変わったら開き方を決め直す（key） */}
      <details className="tool-steps" open={ready === false} key={String(ready)}>
        <summary>接続の手順</summary>
        <ol>
          {steps.map((s, i) => (
            // 手順は決まった並びで、入れ替わらない
            // biome-ignore lint/suspicious/noArrayIndexKey: 並びの番号そのものが手順の番号
            <li key={i}>{s}</li>
          ))}
        </ol>
      </details>
      {children}
    </section>
  );
}
