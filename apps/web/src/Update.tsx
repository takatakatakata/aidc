import type { UpdateInfo, UpdateResult, UpdateStatus } from "@aidc/shared";
import { useEffect, useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { Icon, Notice, Sheet } from "./ui.tsx";

// アプリの中からの更新（要件定義書 Q011）。メニューの「アップデートを確認…」と、左上のお知らせから開く（PCでだけ）

/** アップデートの画面。開いたときに最新の版を確かめ、押したときだけ取り込んで入れ替える */
export function UpdateSheet({ onBack }: { onBack?: () => void }) {
  const { nav } = useApp();
  const live = useLive<UpdateStatus>("/api/update/status", ["update", "runs"]);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState<string>();
  const reload = live.reload;
  const act = async (path: string, body?: unknown) => {
    setError(undefined);
    try {
      await call<UpdateStatus>("POST", path, body);
    } catch (e) {
      setError(errorText(e));
    }
    await reload();
  };
  const check = async () => {
    setChecking(true);
    await act("/api/update/check");
    setChecking(false);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: 開いたときに1回だけ確かめる
  useEffect(() => {
    void check();
  }, []);

  const s = live.data;
  const latest = s?.latest;
  const phase = s?.phase ?? "idle";
  const busy = phase === "downloading" || phase === "installing";
  const problem = error ?? s?.error ?? (checking || latest ? undefined : s?.checkError);
  const percent = Math.round((s?.progress ?? 0) * 100);

  let action: React.ReactNode = null;
  if (!checking && latest && s?.blocked)
    action = (
      <a className="btn primary" href={latest.url} target="_blank" rel="noreferrer">
        リリースページを開く
      </a>
    );
  else if (phase === "ready" && latest)
    action = (
      <button
        type="button"
        className="btn primary"
        onClick={() => void act("/api/update/install", { version: latest.version })}
      >
        再起動して更新
      </button>
    );
  else if (!checking && latest)
    action = (
      <button
        type="button"
        className="btn primary"
        disabled={busy}
        onClick={() => void act("/api/update/download", { version: latest.version })}
      >
        {phase === "downloading" ? "ダウンロード中…" : phase === "installing" ? "再起動しています…" : "ダウンロード"}
      </button>
    );
  else if (!checking)
    action = (
      <button type="button" className="btn" onClick={() => void check()}>
        再確認
      </button>
    );

  return (
    <Sheet
      title="アップデート"
      sub={s && `現在のバージョンは ${s.current} です`}
      onClose={nav.close}
      onBack={onBack}
      footer={action}
    >
      <section className="section" aria-live="polite">
        <Notice text={problem} />
        {checking && !busy && phase !== "ready" ? (
          <p className="muted">最新の版を確認しています…</p>
        ) : latest ? (
          <>
            <h3>新しいバージョン {latest.version} があります</h3>
            {latest.changes.length > 0 && (
              <ul className="update-changes">
                {latest.changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            )}
            <p>
              <a className="setup-link" href={latest.url} target="_blank" rel="noreferrer">
                リリースページを開く
              </a>
            </p>
            {s?.blocked ? (
              <p>
                {s.blocked}。リリースページから <code>.dmg</code> をダウンロードし、AIDC
                を終了してから置き換えてください。データは残ります。
              </p>
            ) : phase === "downloading" ? (
              <div className="progress update-progress">
                <span
                  className="bar"
                  role="progressbar"
                  aria-label="ダウンロードの進み"
                  aria-valuenow={percent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <i style={{ width: `${percent}%` }} />
                </span>
                <span className="num">{percent === 100 ? "確認中…" : `${percent}%`}</span>
              </div>
            ) : phase === "ready" || phase === "installing" ? (
              <>
                <p>
                  ダウンロードできました。「再起動して更新」を押すと、AIDC
                  を終了し、新しいバージョンに入れ替えて開き直します。仕事の記録や設定は残ります。
                </p>
                {(s?.running ?? 0) > 0 && (
                  <p>
                    <b>AIが {s?.running}件の作業をしています。</b>
                    再起動すると作業を止め、開き直したあとに続きから進めます。
                  </p>
                )}
              </>
            ) : (
              <p className="muted">ダウンロードしても、「再起動して更新」を押すまでは入れ替わりません。</p>
            )}
          </>
        ) : (
          s?.checkedAt && !problem && <p>お使いの AIDC は最新の版です。</p>
        )}
      </section>
    </Sheet>
  );
}

const useUpdateNews = () =>
  useLive<{ update: UpdateInfo | null; result: UpdateResult | null }>("/api/update", ["settings", "update"]).data;

/** 新しい版（GitHub の最新リリースを確かめた結果。設定で止めると出ない） */
export const useUpdate = () => useUpdateNews()?.update ?? null;

/** 画面の左上のお知らせ：更新の結果と、新しい版。閉じた版は、次の新しい版が出るまで出さない */
export function UpdateNotice() {
  const { nav } = useApp();
  const news = useUpdateNews();
  const result = news?.result;
  const update = news?.update;
  const close = (path: string, body?: unknown) => (
    <button
      type="button"
      className="btn quiet icon"
      aria-label="お知らせを閉じる"
      onClick={() => void call("POST", path, body).catch(() => undefined)}
    >
      <Icon name="close" />
    </button>
  );
  if (result)
    return (
      <div className="update-chip" role="status">
        <span>
          {result.ok
            ? `${result.to} に更新しました`
            : `${result.to} に更新できませんでした：${result.reason ?? "理由は分かりません"}（${result.from} のまま動いています）`}
        </span>
        {!result.ok && (
          <button type="button" className="btn sm" onClick={() => nav.open({ kind: "update" })}>
            アップデートを開く
          </button>
        )}
        {close("/api/update/result/dismiss")}
      </div>
    );
  if (!update) return null;
  return (
    <div className="update-chip" role="status">
      <span>
        新しいバージョン {update.latest} があります（現在は {update.current}）
      </span>
      <button type="button" className="btn sm" onClick={() => nav.open({ kind: "update" })}>
        アップデートを開く
      </button>
      {close("/api/update/dismiss", { version: update.latest })}
    </div>
  );
}
