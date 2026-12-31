import type { Launch, LaunchDevice, TryAppLinks, TryInfo, TrySession } from "@aidc/shared";
import { useEffect, useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { sendNote, TryRemote } from "./TryRemote.tsx";
import { Icon, Notice, RadioList, useNeedText } from "./ui.tsx";

// プレビュー（Q122）。プロジェクトの詳細の項目と、別の窓（アプリを重ねて示す窓）の操作の帯

const DEVICE: Record<LaunchDevice, string> = { iphone: "iPhone", ipad: "iPad", pc: "PC" };
const DEVICES: LaunchDevice[] = ["iphone", "ipad", "pc"];

const how = (l: Launch) =>
  [
    `${DEVICE[l.device]}向け`,
    l.server && "サーバーが要るアプリ",
    l.command && `ビルド ${l.command}`,
    l.folder === "." ? "" : l.folder,
  ]
    .filter(Boolean)
    .join("・");

/** 途中で止まったサーバーの理由と出力を示し、部長に送る（Q122 (13)）。プロジェクトの詳細と、別の窓で使う */
function ServerDown({ info, session }: { info: TryInfo; session: TrySession }) {
  const [text, setText] = useState("サーバーが途中で止まりました。原因を調べて直してください。");
  const words = useNeedText(text, "部長に伝えることを書いてください。");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string>();
  const send = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await sendNote(session.projectId, { text, shot: "", log: true, approval: info.approval ?? undefined });
      setSent(true);
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  return (
    <div className="try-failed">
      <p role="alert">
        「{session.launch.title}」が途中で動かなくなりました：{session.error}
      </p>
      {session.log && (
        <details>
          <summary>サーバーの出力</summary>
          <pre>{session.log}</pre>
        </details>
      )}
      <Notice text={error} />
      {!info.canSend ? (
        <p>
          このプロジェクトは終わっているため、部長は受け取れません。直しは、新しいプロジェクトとして依頼してください。
        </p>
      ) : sent ? (
        <p role="status">部長に送信しました。直す担当と内容は部長が決めます。</p>
      ) : (
        <>
          <label className="tryw-text">
            <span>部長に伝えること</span>
            <textarea ref={words.ref} rows={3} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          {words.note}
          <p className="muted small">
            上の理由と、サーバーの出力の終わりの部分を添えて送信します。
            {info.approval && "完了承認待ちのため、送信すると完了承認を差し戻し、部長が直しを始めます。"}
          </p>
          <button type="button" className="btn" disabled={busy} onClick={words.press(send)}>
            {info.approval ? "差し戻して送信" : "部長に送信"}
          </button>
        </>
      )}
    </div>
  );
}

/** スマホ・タブレット：動かしているサーバーに、iPhone・iPad のアプリからつなぐ（Q122 (13) の (g)）。リンクは押したときに作る */
function AppLinks({ projectId }: { projectId: string }) {
  const [links, setLinks] = useState<TryAppLinks>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const load = async () => {
    setBusy(true);
    setError(undefined);
    try {
      setLinks(await call<TryAppLinks>("POST", `/api/projects/${projectId}/try/app`));
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };
  return (
    <>
      <Notice text={error} />
      <div className="try-acts">
        {!links && (
          <button type="button" className="btn" onClick={() => void load()} disabled={busy}>
            アプリで開く
          </button>
        )}
        {links?.expo && (
          <a className="btn" href={links.expo}>
            Expo Go で開く
          </a>
        )}
        {links?.installed && (
          <a className="btn" href={links.installed}>
            インストールしたアプリで開く
          </a>
        )}
      </div>
      {links && (
        <p className="small">
          このプレビューのサーバーにつながります。
          {links.installed &&
            "インストールしたアプリが開かないときは、PCの「iPhone にインストール」で、この端末に入れ直してください。"}
        </p>
      )}
    </>
  );
}

/** プロジェクトの詳細の「プレビュー」。動かせるものがなければ出さない */
export function TrySection({ projectId }: { projectId: string }) {
  const res = useLive<TryInfo>(`/api/projects/${projectId}/try`, ["tryout", "projects"]);
  const [chosen, setChosen] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  /** スマホ・タブレット：アプリを画面いっぱいに出しているか。この画面で押して始めたときは、できしだい出す */
  const [view, setView] = useState<"off" | "waiting" | "on">("off");
  const info = res.data;
  const state = info?.session?.state;
  useEffect(() => {
    if (view === "waiting" && state === "ready") setView("on");
    if (view === "waiting" && state === "failed") setView("off");
  }, [view, state]);
  if (!info) return null;
  const { launches, session, note, other } = info;
  if (!launches.length && !session && !note) return null;
  const pc = Boolean(window.aidc?.tryWindow);
  const index = chosen < launches.length ? chosen : 0;
  const launch = launches[index];

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    }
    await res.reload();
    setBusy(false);
  };
  const start = () =>
    act(async () => {
      await call("POST", `/api/projects/${projectId}/try`, { index });
      if (!pc) setView("waiting");
    });
  const end = () => {
    setView("off");
    return act(() => call("DELETE", `/api/projects/${projectId}/try`));
  };
  const live = session && session.state !== "failed" ? session : null;
  const linked = info.apps.expo || info.apps.installed;

  return (
    <section className="pd-sec try" aria-label="プレビュー">
      <h3>プレビュー</h3>
      <Notice text={error} />
      {!launch && !session && <p className="muted">{note}</p>}
      {launch && !live && (
        <>
          {launches.length > 1 ? (
            <div className="choice-list">
              <RadioList
                label="プレビューするアプリ"
                options={launches.map((l, i) => ({ value: String(i), label: l.title, note: how(l) }))}
                value={String(index)}
                onChange={(v) => setChosen(Number(v))}
              />
            </div>
          ) : (
            <p className="try-one">
              {launch.title}
              <span className="sub">{how(launch)}</span>
            </p>
          )}
          {session?.crashed && <ServerDown key={session.id} info={info} session={session} />}
          {session?.state === "failed" && !session.crashed && (
            <div className="try-failed" role="alert">
              <p>
                「{session.launch.title}」を動かせませんでした：{session.error}
              </p>
              {session.log && (
                <details>
                  <summary>{session.launch.server ? "ビルドとサーバーの出力" : "ビルドの出力"}</summary>
                  <pre>{session.log}</pre>
                </details>
              )}
            </div>
          )}
          <div className="try-acts">
            <button type="button" className="btn" onClick={start} disabled={busy || Boolean(other)}>
              <Icon name="play" />
              プレビュー
            </button>
            {other && <span className="muted small">「{other}」を動かしています。終了すると使えます。</span>}
          </div>
          {pc ? (
            <p className="muted small">
              コピーを開くので、成果のファイルは変わりません。外への通信はできません。
              {launch.server && "サーバーが保存したもの（履歴など）は、終了すると消えます。"}
            </p>
          ) : (
            <p className="small">
              {launch.device === "pc" && "PC向けの大きさで作られたアプリです。指では操作できないことがあります。"}
              {launch.server
                ? "PCでサーバーを動かして、この画面で開きます。サーバーが保存したもの（履歴など）は、終了すると消えます。"
                : "PCでビルドして、この画面で開きます。"}
              <strong>アプリに、個人情報やパスワードを入力しないでください</strong>
              （短い文字が外へ出る道を、ブラウザの作りのため完全には止められません）。
            </p>
          )}
        </>
      )}
      {live && (
        <>
          <p role="status">
            {live.state === "copying" && `「${live.launch.title}」のコピーを作っています`}
            {live.state === "building" &&
              `「${live.launch.title}」をビルドしています（大きなアプリでは数分かかることがあります）`}
            {live.state === "starting" && `「${live.launch.title}」のサーバーを起動しています`}
            {live.state === "ready" &&
              (live.by
                ? `「${live.launch.title}」を${live.by}から動かしています`
                : `「${live.launch.title}」を${pc ? "" : "PCの"}別のウィンドウで動かしています`)}
          </p>
          <div className="try-acts">
            {live.state === "ready" && (
              <button
                type="button"
                className="btn"
                onClick={() => (pc ? void window.aidc?.tryWindow?.({ action: "open", projectId }) : setView("on"))}
              >
                {!pc ? "この画面で開く" : live.by ? "別のウィンドウで開く" : "ウィンドウを前面に表示"}
              </button>
            )}
            <button type="button" className="btn" onClick={end} disabled={busy}>
              {live.state === "ready" ? "終了" : "中止"}
            </button>
          </div>
          {live.state === "ready" && live.launch.server && (
            <p className="small">
              {pc
                ? "登録したスマホ・タブレットでこのプロジェクトを開き、「この画面で開く」を押すと、もう1人として入れます。"
                : "PCや、登録したほかの端末でもこのプロジェクトを開くと、もう1人として入れます。"}
              {pc && linked && "iPhone・iPad のアプリからつなぐときは、その端末の AIDC で「アプリで開く」を押します。"}
            </p>
          )}
          {!pc && live.state === "ready" && live.launch.server && linked && (
            <AppLinks key={live.id} projectId={projectId} />
          )}
          {!pc && <p className="small">アプリに、個人情報やパスワードを入力しないでください。</p>}
          {!pc && view === "on" && live.state === "ready" && (
            <TryRemote info={info} session={live} onBack={() => setView("off")} onEnd={() => void end()} />
          )}
        </>
      )}
    </section>
  );
}

/** プレビューのウィンドウの操作の帯と、気づいたことを送る欄。アプリは Electron のメインがこの上に重ねる */
export function TryWindow({ projectId, second }: { projectId: string; second: boolean }) {
  const res = useLive<TryInfo>(`/api/projects/${projectId}/try`, ["tryout", "projects", "inbox"]);
  const [device, setDevice] = useState<LaunchDevice>();
  const [panel, setPanel] = useState(false);
  const [shot, setShot] = useState("");
  const [text, setText] = useState("");
  const words = useNeedText(text, "どうなっていてほしいかを書いてください。");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string>();
  const info = res.data;
  const session = info?.session;
  const now = device ?? session?.launch.device ?? "pc";
  const win = window.aidc?.tryWindow;

  useEffect(() => {
    if (session) document.title = `プレビュー${second ? "（2人目）" : ""}：${session.launch.title}`;
  }, [session, second]);

  const capture = async () => setShot((await win?.({ action: "capture" }).catch(() => undefined)) ?? "");
  const toggle = async () => {
    const open = !panel;
    setSent(false);
    setError(undefined);
    if (open) await capture();
    await win?.({ action: "panel", open });
    setPanel(open);
  };
  const send = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await sendNote(projectId, { text, shot, approval: info?.approval ?? undefined });
      setText("");
      setSent(true);
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };

  const end = () => void call("DELETE", `/api/projects/${projectId}/try`).catch(() => {});

  if (info && session?.crashed)
    return (
      <div className="tryw">
        <header className="tryw-bar">
          <span className="tryw-space" />
          <button type="button" className="btn" onClick={end}>
            終了
          </button>
        </header>
        <main className="tryw-down">
          <ServerDown info={info} session={session} />
        </main>
      </div>
    );

  return (
    <div className="tryw">
      <header className="tryw-bar">
        {/* biome-ignore lint/a11y/useSemanticElements: 切り替えボタンの並び（見た目は他の画面の切り替えと同じ） */}
        <div className="seg" role="group" aria-label="ウィンドウサイズ">
          {DEVICES.map((d) => (
            <button
              key={d}
              type="button"
              className={now === d ? "active" : ""}
              aria-pressed={now === d}
              onClick={() => {
                setDevice(d);
                void win?.({ action: "device", device: d });
              }}
            >
              {DEVICE[d]}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn quiet icon"
          aria-label="縦と横を替える"
          title="縦と横を替える"
          disabled={now === "pc"}
          onClick={() => void win?.({ action: "rotate" })}
        >
          <Icon name="rotate" />
        </button>
        <button
          type="button"
          className="btn quiet icon"
          aria-label="再読み込み"
          title="再読み込み"
          onClick={() => void win?.({ action: "reload" })}
        >
          <Icon name="refresh" />
        </button>
        <span className="tryw-space" />
        {session?.launch.server && !second && (
          <button type="button" className="btn" onClick={() => void win?.({ action: "second" })}>
            もう1人の画面を開く
          </button>
        )}
        <button
          type="button"
          className={`btn${panel ? " on" : ""}`}
          aria-expanded={panel}
          onClick={() => void toggle()}
        >
          部長に送信
        </button>
        <button type="button" className="btn" onClick={() => (second ? void win?.({ action: "close" }) : end())}>
          {second ? "閉じる" : "終了"}
        </button>
      </header>
      {panel && (
        <aside className="tryw-panel" aria-label="気づいたことを部長に送信">
          <h2>気づいたことを部長に送信</h2>
          <Notice text={error} />
          {!info?.canSend ? (
            <p>
              このプロジェクトは終わっているため、部長は受け取れません。直しは、AIDC
              の画面で新しいプロジェクトとして依頼してください。
            </p>
          ) : sent ? (
            <>
              <p role="status">部長に送信しました。直す担当と内容は部長が決めます。</p>
              <div className="try-acts">
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setSent(false);
                    void capture();
                  }}
                >
                  続けて送信
                </button>
              </div>
            </>
          ) : (
            <>
              {shot ? (
                <img src={`data:image/png;base64,${shot}`} alt="添えるスクリーンショット" />
              ) : (
                <p className="muted small">スクリーンショットはありません。文だけを送信します。</p>
              )}
              <button type="button" className="btn sm" onClick={() => void capture()}>
                スクリーンショットを撮り直す
              </button>
              <label className="tryw-text">
                <span>どこが、どうなっていてほしいか</span>
                <textarea ref={words.ref} rows={6} value={text} onChange={(e) => setText(e.target.value)} />
              </label>
              {words.note}
              {info.approval && (
                <p className="muted small">完了承認待ちです。送信すると、完了承認を差し戻し、部長が直しを始めます。</p>
              )}
              <button type="button" className="btn primary" disabled={busy} onClick={words.press(send)}>
                {info.approval ? "差し戻して送信" : "部長に送信"}
              </button>
            </>
          )}
        </aside>
      )}
      <p className="tryw-note muted small">アプリから外への通信、カメラ・マイク・位置情報は止めています。</p>
    </div>
  );
}
