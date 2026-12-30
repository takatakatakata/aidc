import type { SettingsResponse, UsageResponse, UsageWindow } from "@aidc/shared";
import { useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { subagentText, when } from "./labels.ts";
import { Notice, Sheet } from "./ui.tsx";

// CEO業務 › 利用枠（要件「使用量の表示」）。ツールバーの円形の表示（中央に使用率）から開く。

const UNKNOWN = "取得不可";

/** 使用率の円。アクセント色は上限に近い枠の強調にだけ使う */
export function Ring({ percent, size = 28, label }: { percent: number | null; size?: number; label?: string }) {
  const r = size / 2 - 3;
  const c = 2 * Math.PI * r;
  const p = percent === null ? 0 : Math.min(Math.max(percent, 0), 100);
  return (
    <span className="ring" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className="ring-track" cx={size / 2} cy={size / 2} r={r} />
        {percent !== null && (
          <circle
            className={p >= 80 ? "ring-bar high" : "ring-bar"}
            cx={size / 2}
            cy={size / 2}
            r={r}
            strokeDasharray={`${(c * p) / 100} ${c}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        )}
      </svg>
      <span className={String(label ?? p).length > 2 ? "ring-text long" : "ring-text"}>
        {label ?? (percent === null ? "—" : p)}
      </span>
    </span>
  );
}

/** 枠のうち、いちばん使っているもの（ツールバーに出す） */
const busiest = (windows: UsageWindow[]) =>
  windows.reduce<UsageWindow | undefined>(
    (a, w) => (w.percent !== null && (a?.percent ?? -1) < w.percent ? w : a),
    undefined,
  );

export function useUsage() {
  return useLive<UsageResponse>("/api/usage", ["usage"]);
}

/** ツールバーの利用枠のボタン */
export function UsageButton({ usage, error }: { usage?: UsageResponse; error?: string }) {
  const { nav } = useApp();
  const top = usage && busiest(usage.windows);
  const percent = top?.percent ?? null;
  const limited = Boolean(usage?.limitedUntil);
  // 取得不可（まだ値がない）と、更新の失敗（読み直せない。前回の値のまま）を分けて見せる
  const failed = Boolean(error);
  return (
    <button
      type="button"
      className="tool usage-tool"
      aria-label={`使用量 ${percent === null ? UNKNOWN : `${percent}%`}${limited ? "（上限に達しています）" : ""}${failed ? "（更新できません）" : ""}`}
      title={failed ? `使用量を更新できません：${error}` : top ? `${top.label} ${percent}%` : "使用量"}
      onClick={() => nav.open({ kind: "usage" })}
    >
      <Ring percent={limited ? 100 : percent} />
      <span className={failed ? "usage-fail" : undefined}>{failed ? "使用量（更新できません）" : "使用量"}</span>
    </button>
  );
}

const AUTH: Record<string, string> = {
  "claude.ai": "Claude Code のログイン（サブスクリプション）",
  claudeai: "Claude Code のログイン（サブスクリプション）",
  oauth_token: "Claude Code のログイン（サブスクリプション）",
  api_key: "APIキー",
  apiKey: "APIキー",
};

export function authText(u: UsageResponse["auth"]) {
  if (u.mode === "replay") return "試験用の応答（AIに接続していません）";
  if (u.loggedIn === false) return "ログインしていません";
  const method = u.method ? (AUTH[u.method] ?? u.method) : UNKNOWN;
  return u.plan ? `${method}・${u.plan}` : method;
}

/** 枠ごとの使用率とリセット予定 */
export function UsageWindows({ usage }: { usage: UsageResponse }) {
  if (usage.windows.length === 0) {
    return <p className="empty">{UNKNOWN}（AIが一度動くと、Claude Code が出す使用量の状態を記録します）</p>;
  }
  return (
    <ul className="windows">
      {usage.windows.map((w) => (
        <li key={w.name}>
          <Ring percent={w.percent} size={44} />
          <div>
            <b>{w.label}</b>
            <span className={w.reached ? "bad" : undefined}>
              {w.percent === null ? `使用率 ${UNKNOWN}` : `${w.percent}%を使用`}
              {w.reached && "・上限に達しています"}
            </span>
            <span className="muted">リセット予定 {w.resetsAt ? when(w.resetsAt) : UNKNOWN}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function UsageSheet({ onBack }: { onBack?: () => void }) {
  const { nav } = useApp();
  const usage = useUsage();
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  // 参考の料金を出すか（設定 › 実行管理）
  const cost = settings.data?.values["run.showCost"] !== "0";
  const u = usage.data;
  return (
    <Sheet title="使用量" sub="Claude Code が実行ごとに出す使用制限の状態" onClose={nav.close} onBack={onBack}>
      {usage.error && (
        <Notice
          text={`使用量を更新できません（${usage.error}）。${u?.fetchedAt ? `表示は${when(u.fetchedAt)}に取得した値です。` : ""}`}
          onRetry={() => void usage.reload()}
        />
      )}
      {u && (
        <>
          {u.limitedUntil && (
            <p className="limit-banner" role="status">
              使用制限に達したため、新しい作業を止めています。{when(u.limitedUntil)}
              ごろのリセット後、回復を確認してから再開します。
            </p>
          )}
          <section className="section">
            <h3>使用率</h3>
            <UsageWindows usage={u} />
            <dl className="kv usage-kv">
              <dt>最終取得</dt>
              <dd>{u.fetchedAt ? when(u.fetchedAt) : UNKNOWN}</dd>
              <dt>認証の種類</dt>
              <dd>{authText(u.auth)}</dd>
            </dl>
          </section>
          <section className="section">
            <h3>使用制限の解除待ちの仕事</h3>
            {u.waiting.length === 0 ? (
              <p className="empty">ありません</p>
            ) : (
              <table className="t">
                <thead>
                  <tr>
                    <th>部署</th>
                    <th>プロジェクト</th>
                    <th>担当</th>
                    <th>待っている仕事</th>
                  </tr>
                </thead>
                <tbody>
                  {u.waiting.map((w) => (
                    <tr key={`${w.kind}-${w.employeeId}-${w.what}`}>
                      <td>{w.departmentName}</td>
                      <td>{w.projectTitle}</td>
                      <td>{w.employeeName}</td>
                      <td>{w.what}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <section className="section">
            <h3>今日の使用量</h3>
            {cost && (
              <p>
                料金はAPIで実行した場合の参考値で、サブスクリプションで請求される額ではありません。仕事ごとの利用量を比べる目安です。
              </p>
            )}
            {u.today.length === 0 ? (
              <p className="empty">今日はまだAIを動かしていません</p>
            ) : (
              <table className="t">
                <thead>
                  <tr>
                    <th>部署・相談役</th>
                    <th>実行の回数</th>
                    {cost && <th>参考の料金</th>}
                  </tr>
                </thead>
                <tbody>
                  {u.today.map((t) => (
                    <tr key={t.departmentId ?? "other"}>
                      <td>{t.name}</td>
                      <td className="num">
                        {t.runs}回
                        {t.subagentTokens ? <div className="muted small">{subagentText(t.subagentTokens)}</div> : null}
                      </td>
                      {cost && <td className="num">{t.costUsd > 0 ? `$${t.costUsd.toFixed(2)}` : UNKNOWN}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}
    </Sheet>
  );
}
