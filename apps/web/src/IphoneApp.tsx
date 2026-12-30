import type { IphoneDeviceView, IphoneInfo, IphoneJobState, IphoneSetupView, ProjectDetail } from "@aidc/shared";
import { type ReactNode, useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { when } from "./labels.ts";
import { isPhone } from "./phone.ts";
import { EditButtons, SettingRow } from "./SettingRow.tsx";
import { ToolSection } from "./ToolSection.tsx";
import { Icon, Notice, SectionHead, WithMore } from "./ui.tsx";

// iPhone に入れる（要件 Q122 (9)）。プロジェクトの詳細の項目と、設定 › 外部ツールの署名と iPhone の準備の様子。
// チームの ID・証明書の名前・端末の名前は、API が返さないため画面にも出ない

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("ja-JP", { year: "numeric", month: "long", day: "numeric" });

const STATE: Record<Exclude<IphoneJobState, "done" | "failed">, string> = {
  checking: "署名と iPhone の準備を確認しています",
  preparing: "Xcode で開発用のプロファイルを用意しています（iPhone の登録を含みます）",
  building: "コピーを作り、Xcode でビルドしています（1〜2分かかることがあります）",
  signing: "署名しています",
  installing: "iPhone にインストールしています",
  launching: "iPhone で起動しています",
};

/** 端末の状態の言い方 */
/** iOS の版（古い端末では分からないことがある）と状態 */
const deviceText = (d: IphoneDeviceView) => `${d.os ? `iOS ${d.os}・` : ""}${deviceState(d)}`;

const deviceState = (d: IphoneDeviceView) =>
  d.tooOld
    ? "iOS 17 以降に上げると使えます"
    : !d.paired
      ? "ペアリングしていません"
      : !d.developerMode
        ? "デベロッパモードがオフです"
        : d.connected
          ? "つながっています"
          : "つながっていません";

/** 確かめの間に端末を止めないための案内（Q128 (5)） */
export const LOCK_NOTE =
  "端末がロックされていると起動できません。確認の間は、端末を電源につなぎ、設定 › 画面表示と明るさ › 自動ロック を「なし」にしてください。";

/** プロジェクトの詳細の「iPhone にインストール」。入れられるアプリがなければ出さない */
export function IphoneSection({ projectId }: { projectId: string }) {
  const res = useLive<IphoneInfo>(`/api/projects/${projectId}/iphone`, ["tryout", "projects"]);
  const pcSide = !isPhone();
  // 入れる先を選ぶため、つないだ端末を見る（PC で、入れられるアプリがあるときだけ。v0.126）
  const setup = useLive<IphoneSetupView>(pcSide && res.data?.apps.length ? "/api/connections/iphone" : null, [
    "settings",
  ]);
  const [target, setTarget] = useState<string>();
  const [chosen, setChosen] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const info = res.data;
  if (!info || (!info.apps.length && !info.job)) return null;
  const pc = !isPhone();
  const { apps, job, blocked } = info;
  const index = chosen < apps.length ? chosen : 0;
  const working = job && job.state !== "done" && job.state !== "failed";
  const devices = setup.data?.devices ?? [];
  const device = devices.find((d) => d.key === target) ?? devices.find((d) => d.ready) ?? devices[0];
  const install = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", `/api/projects/${projectId}/iphone`, { index, ...(device && { device: device.key }) });
    } catch (e) {
      setError(errorText(e));
    }
    await res.reload();
    setBusy(false);
  };

  return (
    <section className="pd-sec iphone" aria-label="iPhone にインストール">
      <SectionHead
        title="iPhone にインストール"
        note="この Mac につないだ iPhone に入れて、起動します。"
        more="社員がビルドしたアプリに、AIDC が署名します。ケーブルか同じ Wi-Fi でつなぎます（Wi-Fi はケーブルより時間がかかります）。Web 版ではなく iPhone のアプリとして動きます。成果のファイルは変わりません。"
      />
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
      {pc && devices.length > 1 && !working && (
        <fieldset className="try-list">
          <legend className="muted small">入れる端末を選んでください</legend>
          {devices.map((d) => (
            <label key={d.key} className="try-item">
              <input
                type="radio"
                name={`iphone-device-${projectId}`}
                checked={d.key === device?.key}
                onChange={() => setTarget(d.key)}
              />
              <span>
                {d.model}
                <span className="sub">{deviceText(d)}</span>
              </span>
            </label>
          ))}
        </fieldset>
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
          <p className="muted small">署名と iPhone の準備の様子は、設定 › 外部ツールで確認できます。</p>
        </div>
      )}
      {!working && apps.length > 0 && (
        <>
          {blocked && <p className="muted small">{blocked}</p>}
          {pc ? (
            <div className="try-acts">
              <button type="button" className="btn" onClick={() => void install()} disabled={busy || Boolean(blocked)}>
                <Icon name="play" />
                {job?.state === "done" ? "再インストール" : "iPhone にインストール"}
              </button>
            </div>
          ) : (
            <p className="muted small">iPhone へのインストールは、iPhone をつないだ PC で行います。</p>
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
  "「再確認」を押します。初めて入れるときは、キーチェーンが署名の鍵を使ってよいかを聞くので、許可します。",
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
      purpose="作ったアプリを、つないだ iPhone・iPad に入れるために使います。"
      more="Xcode のプロジェクト（Godot の書き出しなど）を、プロジェクトの詳細の「iPhone にインストール」で、AIDC がビルドして署名します。プロジェクトの「実機での確認」で端末を選ぶと、部署が自分でインストールして起動し、記録を持ち帰れます。署名の鍵はこの Mac のキーチェーンにあり、社員は使えません。チームの ID・証明書の名前・端末の名前は、画面・記録に出さず、保存しません。"
      steps={IPHONE_STEPS}
    >
      <Notice text={error ?? res.error} />
      {!s && !res.error && <p className="muted">この Mac を確認しています…</p>}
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
            {(s.devices ?? []).length === 0 ? (
              <Row
                name="iPhone・iPad"
                ok={Boolean(d?.connected && d.paired && d.developerMode)}
                text={d ? `${d.model}・iOS ${d.os}` : "つながっていません"}
              />
            ) : (
              s.devices.map((x) => (
                <Row
                  key={x.key}
                  name="iPhone・iPad"
                  ok={x.ready}
                  text={`${x.model}・${deviceText(x)}${x.inProfile ? "" : "（プロファイルに入っていません。入れるときに用意します）"}`}
                />
              ))
            )}
          </ul>
          <p className="muted small">{LOCK_NOTE}</p>
          {s.missing.length > 0 && (
            <ul className="iphone-missing">
              {s.missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          )}
          <button type="button" className="btn sm" disabled={busy} onClick={() => void recheck()}>
            再確認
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

/**
 * プロジェクトの「実機での確認」（Q128 (2)）。部署が使ってよい端末を選ぶ。変えるのは PC だけ（CEO の決定）
 */
export function ProjectDevices({
  project: p,
  busy,
  act,
  notice,
}: {
  project: ProjectDetail;
  busy: boolean;
  act: (f: () => Promise<unknown>) => Promise<boolean>;
  notice: ReactNode;
}) {
  return (
    <SettingRow
      label="実機での確認"
      value={
        <>
          {p.devices.length ? `端末 ${p.devices.length}台` : "使わない"}
          {isPhone() && <span className="sub">端末を変える操作は、端末をつないだ PC で行います。</span>}
        </>
      }
      edit={
        isPhone()
          ? undefined
          : (close) => (
              <>
                <DevicesEdit
                  value={p.devices}
                  busy={busy}
                  onCancel={close}
                  onSave={(devices) =>
                    void act(() => call("PUT", `/api/projects/${p.id}/devices`, { devices })).then(
                      (ok) => ok && close(),
                    )
                  }
                />
                {notice}
              </>
            )
      }
    />
  );
}

/** 端末を確かめるのは、開いたときだけ（キーチェーンと devicectl を読むため） */
function DevicesEdit({
  value,
  busy,
  onCancel,
  onSave,
}: {
  value: string[];
  busy: boolean;
  onCancel(): void;
  onSave(devices: string[]): void;
}) {
  const [picked, setPicked] = useState(value);
  const res = useLive<IphoneSetupView>("/api/connections/iphone", ["settings"]);
  const known = res.data?.devices ?? [];
  const away = res.data ? picked.filter((k) => !known.some((d) => d.key === k)) : [];
  return (
    <>
      <WithMore
        more={
          <ul>
            <li>端末は、この Mac にケーブルか同じ Wi-Fi でつないだ iPhone・iPad（iOS 17 以降）です。</li>
            <li>部長とメンバーが、アプリをインストールして起動し、記録とスクリーンショットを持ち帰れます。</li>
            <li>起動するのは、このプロジェクトのアプリだけです。</li>
            <li>{LOCK_NOTE}</li>
          </ul>
        }
      >
        <p className="muted small">
          選んだ端末で、部署がアプリを確かめられます。アプリの通信は止められないため、外部への送信が「権限のとおり」のときだけ使えます。
        </p>
      </WithMore>
      <Notice text={res.error} />
      {!res.data && !res.error && <p className="muted small">つないだ端末を確認しています…</p>}
      {res.data && known.length === 0 && (
        <p className="muted small">
          つないだことのある端末がありません。設定 › 外部ツールの「Xcode と iPhone」で確認してください。
        </p>
      )}
      {known.length > 0 && (
        <fieldset className="try-list">
          <legend className="muted small">部署が使ってよい端末</legend>
          {known.map((d) => (
            <label key={d.key} className="try-item">
              <input
                type="checkbox"
                className="chk"
                checked={picked.includes(d.key)}
                onChange={(e) => setPicked(e.target.checked ? [...picked, d.key] : picked.filter((k) => k !== d.key))}
              />
              <span>
                {d.model}
                <span className="sub">{deviceText(d)}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {away.length > 0 && (
        <p className="muted small">
          現在つながっていない端末が{away.length}台選ばれています。
          <button type="button" className="btn sm" onClick={() => setPicked(picked.filter((k) => !away.includes(k)))}>
            外す
          </button>
        </p>
      )}
      <EditButtons onCancel={onCancel} onSave={() => onSave(picked)} disabled={busy} />
    </>
  );
}
