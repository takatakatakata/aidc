import type { IphoneInfo, IphoneJobState, IphoneSetupView } from "@aidc/shared";
import { useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { when } from "./labels.ts";
import { isPhone } from "./phone.ts";
import { ToolSection } from "./ToolSection.tsx";
import { Icon, Notice } from "./ui.tsx";

// iPhone に入れる（要件 Q122 (9)）。プロジェクトの詳細の項目と、設定 › 外部ツールの署名と iPhone の準備の様子。
// チームの ID・証明書の名前・端末の名前は、API が返さないため画面にも出ない

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("ja-JP", { year: "numeric", month: "long", day: "numeric" });

const STATE: Record<Exclude<IphoneJobState, "done" | "failed">, string> = {
  checking: "署名と iPhone の準備を確かめています",
  preparing: "Xcode で開発用のプロファイルを用意しています（iPhone の登録を含みます）",
  building: "写しを作り、Xcode で組み立てています（1〜2分かかることがあります）",
  signing: "署名しています",
  installing: "iPhone に入れています",
  launching: "iPhone で起動しています",
};

/** プロジェクトの詳細の「iPhone に入れる」。入れられるアプリがなければ出さない */
export function IphoneSection({ projectId }: { projectId: string }) {
  const res = useLive<IphoneInfo>(`/api/projects/${projectId}/iphone`, ["tryout", "projects"]);
  const [chosen, setChosen] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const info = res.data;
  if (!info || (!info.apps.length && !info.job)) return null;
  const pc = !isPhone();
  const { apps, job, blocked } = info;
  const index = chosen < apps.length ? chosen : 0;
  const working = job && job.state !== "done" && job.state !== "failed";
  const install = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", `/api/projects/${projectId}/iphone`, { index });
    } catch (e) {
      setError(errorText(e));
    }
    await res.reload();
    setBusy(false);
  };

  return (
    <section className="pd-sec iphone" aria-label="iPhone に入れる">
      <h3>iPhone に入れる</h3>
      <p className="muted small">
        社員が組み立てたアプリを、AIDC が署名して、この Mac にケーブルでつないだ iPhone に入れて起動します。Web
        版ではなく iPhone のアプリとして動きます。成果のファイルは変わりません。
      </p>
      <Notice text={error} />
      {apps.length > 1 && !working && (
        <fieldset className="try-list">
          <legend className="muted small">入れるものを選んでください</legend>
          {apps.map((a, i) => (
            <label key={a.folder} className="try-item">
              <input type="radio" name={`iphone-${projectId}`} checked={i === index} onChange={() => setChosen(i)} />
              <span>
                {a.title}
                <span className="sub">{a.folder}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {apps.length === 1 && !working && (
        <p className="try-one">
          {apps[0]?.title}
          <span className="sub">{apps[0]?.folder}</span>
        </p>
      )}
      {working && (
        <p role="status">
          「{job.title}」：{STATE[job.state as keyof typeof STATE]}…
        </p>
      )}
      {job?.state === "done" && (
        <p role="status">
          {job.finishedAt ? when(job.finishedAt) : ""}に「{job.title}」を{job.model ?? "iPhone"}
          に入れて起動しました。iPhone のホーム画面からも開けます。
        </p>
      )}
      {job?.state === "failed" && (
        <div className="try-failed" role="alert">
          <p>
            「{job.title}」を入れられませんでした：{job.error}
          </p>
          {job.log && (
            <details>
              <summary>出力</summary>
              <pre>{job.log}</pre>
            </details>
          )}
          <p className="muted small">署名と iPhone の準備の様子は、設定 › 外部ツールで確かめられます。</p>
        </div>
      )}
      {!working && apps.length > 0 && (
        <>
          {blocked && <p className="muted small">{blocked}</p>}
          {pc ? (
            <div className="try-acts">
              <button type="button" className="btn" onClick={() => void install()} disabled={busy || Boolean(blocked)}>
                <Icon name="play" />
                {job?.state === "done" ? "もう一度入れる" : "iPhone に入れる"}
              </button>
            </div>
          ) : (
            <p className="muted small">iPhone に入れる操作は、iPhone をつないだ PC で行います。</p>
          )}
        </>
      )}
    </section>
  );
}

const IPHONE_STEPS = [
  "有料の開発者登録（Apple Developer Program）をした Apple ID を用意します。無料のアカウントでは使えません。",
  "開発者のサイト（developer.apple.com）で新しい規約への同意を求められているときは、先に同意します（同意するまで、開発用のプロファイルを作れません）。",
  "App Store から Xcode を入れて開きます。",
  "Xcode の「設定」（Settings）の「Accounts」で、その Apple ID でサインインします。",
  "同じ画面でチームを選び、「Manage Certificates…」で「Apple Development」の証明書を作ります。",
  "iPhone をケーブルでこの Mac につなぎ、iPhone に出る「このコンピュータを信頼しますか？」で「信頼」を選びます。",
  "iPhone の「設定」の「プライバシーとセキュリティ」で「デベロッパモード」をオンにし、再起動します（この項目は、Mac とつないだあとに出ます）。",
  "「確かめ直す」を押します。初めて入れるときは、キーチェーンが署名の鍵を使ってよいかを聞くので、許可します。",
];

/** 設定 › 外部ツールの「Xcode と iPhone」（Q122 (9)、v0.117 でアクセス権限から移した） */
export function IphoneSettings() {
  const res = useLive<IphoneSetupView>("/api/connections/iphone", ["settings"]);
  const [fresh, setFresh] = useState<IphoneSetupView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const s = fresh ?? res.data;
  const recheck = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setFresh(await call<IphoneSetupView>("GET", "/api/connections/iphone?fresh=1"));
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  const d = s?.device;
  return (
    <ToolSection
      id="iphone"
      title="Xcode と iPhone"
      ready={s ? s.missing.length === 0 : undefined}
      purpose="社員が作った Xcode のプロジェクト（Godot の書き出しなど）を、プロジェクトの詳細の「iPhone に入れる」で、AIDC が組み立てて署名し、この Mac につないだ iPhone に入れるために使います。署名の鍵はこの Mac のキーチェーンにあり、社員には使わせません。チームの ID・証明書の名前・端末の名前は、画面・記録に出さず、保存しません。"
      steps={IPHONE_STEPS}
    >
      <Notice text={error ?? res.error} />
      {!s && !res.error && <p className="muted">この Mac を確かめています…</p>}
      {s && (
        <>
          <p>
            {s.missing.length
              ? "足りないものがあります。そろうと入れられます。"
              : s.willPrepare
                ? "入れられます。初めて入れるときに、AIDC が Xcode で開発用のプロファイルを用意します。"
                : "必要なものはすべてそろっています。"}
          </p>
          <ul className="ios-parts">
            <Row name="Xcode" ok={s.xcode} text={s.xcode ? "あります" : "ありません"} />
            <Row
              name="開発者登録のチーム"
              ok={s.team === "paid"}
              text={
                s.team === "paid"
                  ? "有料のチーム（Apple Developer Program）"
                  : s.team === "free"
                    ? "無料のアカウント（使えません）"
                    : "Xcode にログインしていません"
              }
            />
            <Row
              name="開発用の証明書"
              ok={Boolean(s.certificate)}
              text={s.certificate ? `${day(s.certificate.expires)}まで` : "ありません"}
            />
            <Row
              name="開発用のプロファイル"
              ok
              text={
                s.profile
                  ? `${day(s.profile.expires)}まで${s.profile.device ? "（つないだ iPhone を含みます）" : "（つないだ iPhone を含みません。入れるときに用意します）"}`
                  : "ありません（入れるときに用意します）"
              }
            />
            <Row
              name="iPhone"
              ok={Boolean(d?.connected && d.paired && d.developerMode)}
              text={
                !d
                  ? "つながっていません"
                  : `${d.model}・iOS ${d.os}・${
                      !d.paired
                        ? "ペアリングしていません"
                        : !d.developerMode
                          ? "デベロッパモードがオフです"
                          : d.connected
                            ? "つながっています"
                            : "つながっていません"
                    }`
              }
            />
          </ul>
          {s.missing.length > 0 && (
            <ul className="iphone-missing">
              {s.missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
          <button type="button" className="btn sm" disabled={busy} onClick={() => void recheck()}>
            確かめ直す
          </button>
        </>
      )}
    </ToolSection>
  );
}

export function Row({ name, ok, text }: { name: string; ok: boolean; text: string }) {
  return (
    <li>
      <div className="ios-part">
        <span className="cap-name">{name}</span>
        <span className={ok ? "muted" : "ios-missing"}>{text}</span>
      </div>
    </li>
  );
}
