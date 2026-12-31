import type { TryInfo, TrySession } from "@aidc/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { call, errorText } from "./api.ts";
import { keepStore, readStore } from "./try-store.ts";
import { Icon, Notice, useNeedText } from "./ui.tsx";

// プレビューを、スマホ・タブレットの画面いっぱいに出す（Q122 の (7)）。
// アプリは枠の中に「だれでもない接続元」として開く（sandbox に allow-same-origin を付けない。理由は engine の try-remote.ts）。
// この形ではアプリが自分で保存できないため、保存したものはここで預かり、次に開くときに枠の名前で渡す。
// 画面ごとの記憶（sessionStorage）も、同じプレビューの間は渡し、読み直しても同じ人として戻れるようにする

/** 気づいたことを部長に送る。完了の承認待ちなら、差し戻す指摘として送る（スマホでは本人確認を求める） */
export const sendNote = (
  projectId: string,
  { approval, ...note }: { text: string; shot: string; log?: boolean; approval?: { id: string; version: number } },
) =>
  call("POST", `/api/projects/${projectId}/try/${approval ? "return" : "note"}`, {
    ...note,
    ...(approval && { approval }),
  });

/** 触っている間、30分の時計を戻す間隔 */
const TOUCH_MS = 2 * 60_000;

/** 枠の名前で渡すもの（受け取るのは engine の try-remote.ts） */
const frameName = (session: TrySession, key?: string) =>
  JSON.stringify({
    all: JSON.parse(readStore(session.projectId)),
    session: JSON.parse(readStore(session.id, sessionStorage)),
    key,
  });

/** 選んだ写真を、向きと大きさを整えて PNG にする（撮った場所などの情報も落とす） */
async function toPng(file: File): Promise<string> {
  const img = await createImageBitmap(file);
  const scale = Math.min(1, 2400 / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/png").split(",")[1] ?? "";
}

export function TryRemote({
  info,
  session,
  onBack,
  onEnd,
}: {
  info: TryInfo;
  session: TrySession;
  onBack(): void;
  onEnd(): void;
}) {
  const { projectId, id } = session;
  const server = Boolean(session.launch.server);
  const latest = useRef(session);
  latest.current = session;
  const [page, setPage] = useState<{ url: string; name: string; n: number }>();
  const [error, setError] = useState<string>();
  const [panel, setPanel] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const root = useRef<HTMLDivElement>(null);

  // 住所をもらって開く。読み直すときももらい直す（中継が切れていれば、PCが開き直す）
  const load = useCallback(async () => {
    setError(undefined);
    try {
      const { url, key } = await call<{ url: string; key?: string }>("POST", `/api/projects/${projectId}/try/open`);
      setPage((p) => ({ url, name: frameName(latest.current, key), n: (p?.n ?? 0) + 1 }));
    } catch (e) {
      setPage(undefined);
      setError(errorText(e));
    }
  }, [projectId]);
  useEffect(() => void load(), [load]);

  useEffect(() => {
    const touched = () => void call("POST", `/api/projects/${projectId}/try/touch`).catch(() => {});
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const d = e.data as { aidcTry?: unknown; all?: unknown } | null;
      if (d?.aidcTry === "store") keepStore(projectId, d.all);
      if (d?.aidcTry === "session") keepStore(id, d.all, sessionStorage);
      if (d?.aidcTry === "touch" && server) touched();
    };
    window.addEventListener("message", onMessage);
    // サーバーが要るアプリは、開いているだけでは触ったことに数えない（人が触ると、アプリの枠から届く）
    const touch = setInterval(() => {
      if (!server && document.visibilityState === "visible") touched();
    }, TOUCH_MS);
    return () => {
      window.removeEventListener("message", onMessage);
      clearInterval(touch);
    };
  }, [projectId, id, server]);

  useEffect(() => {
    const before = document.activeElement;
    root.current?.querySelector("button")?.focus();
    return () => (before instanceof HTMLElement ? before.focus() : undefined);
  }, []);

  return createPortal(
    <div ref={root} className="tryr" role="dialog" aria-modal="true" aria-label={`プレビュー：${session.launch.title}`}>
      <header className="tryr-bar">
        <button type="button" className="btn quiet icon" aria-label="戻る（動かしたまま）" onClick={onBack}>
          <Icon name="back" />
        </button>
        <span className="tryr-title">{session.launch.title}</span>
        <button type="button" className="btn quiet icon" aria-label="再読み込み" onClick={() => void load()}>
          <Icon name="refresh" />
        </button>
        <button
          type="button"
          className={`btn${panel ? " on" : ""}`}
          aria-expanded={panel}
          onClick={() => setPanel(!panel)}
        >
          部長に送信
        </button>
        <button type="button" className="btn" onClick={onEnd}>
          終了
        </button>
      </header>
      <div className="tryr-main">
        {page ? (
          <iframe
            key={page.n}
            ref={frame}
            className="tryr-app"
            title={session.launch.title}
            name={page.name}
            src={page.url}
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
          />
        ) : (
          !error && <p role="status">アプリを開いています</p>
        )}
        {error && (
          <div className="tryr-error">
            <Notice text={error} />
            <button type="button" className="btn" onClick={() => void load()}>
              もう一度開く
            </button>
          </div>
        )}
        {panel && <NotePanel info={info} projectId={projectId} onClose={() => setPanel(false)} />}
      </div>
    </div>,
    document.body,
  );
}

/** 気づいたことを部長に送る。画面の写しは、この端末で撮ったスクリーンショットから選ぶ */
function NotePanel({ info, projectId, onClose }: { info: TryInfo; projectId: string; onClose(): void }) {
  const [text, setText] = useState("");
  const words = useNeedText(text, "どうなっていてほしいかを書いてください。");
  const [shot, setShot] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string>();
  const file = useRef<HTMLInputElement>(null);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setError(undefined);
    try {
      setShot(await toPng(f));
    } catch {
      setError("画像を読めませんでした。スクリーンショットを選んでください");
    }
  };
  const send = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await sendNote(projectId, { text, shot, approval: info.approval ?? undefined });
      setText("");
      setShot("");
      setSent(true);
    } catch (e) {
      setError(errorText(e));
    }
    setBusy(false);
  };

  return (
    <aside className="tryr-panel" aria-label="気づいたことを部長に送信">
      <h2>気づいたことを部長に送信</h2>
      <Notice text={error} />
      {!info.canSend ? (
        <p>
          このプロジェクトは終わっているため、部長は受け取れません。直しは、新しいプロジェクトとして依頼してください。
        </p>
      ) : sent ? (
        <>
          <p role="status">部長に送信しました。直す担当と内容は部長が決めます。</p>
          <button type="button" className="btn" onClick={() => setSent(false)}>
            続けて送信
          </button>
        </>
      ) : (
        <>
          <label className="tryw-text">
            <span>どこが、どうなっていてほしいか</span>
            <textarea ref={words.ref} rows={5} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          {words.note}
          {shot && <img src={`data:image/png;base64,${shot}`} alt="添えるスクリーンショット" />}
          <div className="try-acts">
            <button type="button" className="btn" onClick={() => file.current?.click()}>
              {shot ? "選び直す" : "スクリーンショットを選ぶ"}
            </button>
            {shot && (
              <button type="button" className="btn quiet" onClick={() => setShot("")}>
                外す
              </button>
            )}
          </div>
          <input
            ref={file}
            type="file"
            accept="image/*"
            hidden
            aria-label="添えるスクリーンショット"
            onChange={(e) => {
              void pick(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          {info.approval && (
            <p className="muted small">
              完了承認待ちです。送信すると、完了承認を差し戻し、部長が直しを始めます。送信する前に本人確認をします。
            </p>
          )}
          <button type="button" className="btn primary" disabled={busy} onClick={words.press(send)}>
            {info.approval ? "差し戻して送信" : "部長に送信"}
          </button>
        </>
      )}
      <button type="button" className="btn quiet" onClick={onClose}>
        アプリに戻る
      </button>
    </aside>
  );
}
