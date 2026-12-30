import type { FormDraft, FormDraftKind } from "@aidc/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { when } from "./labels.ts";

// 作成の下書き（Q106）。プロジェクトの作成・部署の作成・新規雇用で、入力の途中を実行サービスに残す。
// 入力を変えたまま閉じようとしたら、保存して閉じる・保存せずに閉じる・入力に戻る を選んでもらう。

export interface DraftOptions<T> {
  /** いまの入力（下書きに残す値） */
  data(): T;
  /** 一覧に出す名前（未入力なら空） */
  title: string;
  /** 何も入力していない（保存しない・閉じるときに尋ねない） */
  empty: boolean;
  /** 下書きを入力欄に読み込む。使えなくなった値を外したら、その説明を返す */
  load(data: Partial<T>): string[] | Promise<string[]>;
  /** 下書きを使うか（既にあるものの編集では使わない） */
  enabled?: boolean;
}

export interface Draft {
  kind: FormDraftKind;
  drafts: FormDraft[];
  /** 開いている下書き（作成のAPIに draftId として渡す） */
  id: string | undefined;
  empty: boolean;
  busy: boolean;
  savedAt: string | undefined;
  error: string | undefined;
  stale: boolean;
  /** 下書きを開いたときに外した値の説明 */
  notes: string[];
  /** 入力が変わった（入力欄の変化は onChangeCapture で拾う。ボタンで変える値は各画面で呼ぶ） */
  touch(): void;
  save(): Promise<boolean>;
  open(d: FormDraft): Promise<void>;
  remove(d: FormDraft): Promise<void>;
  reloadStale(): Promise<void>;
  /** 作成を終えた。以後は閉じるときに尋ねない */
  finish(): void;
}

export function useFormDraft<T extends object>(kind: FormDraftKind, opts: DraftOptions<T>): Draft {
  const { setGuard } = useApp();
  const enabled = opts.enabled !== false;
  const list = useLive<FormDraft[]>(enabled ? `/api/form-drafts?kind=${kind}` : null, ["drafts"]);
  const [cur, setCur] = useState<{ id: string; version: number }>();
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [savedAt, setSavedAt] = useState<string>();
  const [error, setError] = useState<string>();
  const [stale, setStale] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const done = useRef(false);
  const ref = useRef(opts);
  ref.current = opts;
  const curRef = useRef(cur);
  curRef.current = cur;
  const dirtyRef = useRef(false);
  dirtyRef.current = touched && !opts.empty && !done.current;

  const save = useCallback(async (): Promise<boolean> => {
    if (ref.current.empty) return false;
    setBusy(true);
    setError(undefined);
    setStale(false);
    const body = { kind, title: ref.current.title.trim(), data: ref.current.data() };
    const c = curRef.current;
    try {
      let d: FormDraft;
      try {
        d = c
          ? await call<FormDraft>("PUT", `/api/form-drafts/${c.id}`, { ...body, version: c.version })
          : await call<FormDraft>("POST", "/api/form-drafts", body);
      } catch (e) {
        // ほかの端末で削除された・作成を終えた下書きは、新しい下書きとして残す
        if (!(c && e instanceof ApiError && e.status === 404)) throw e;
        d = await call<FormDraft>("POST", "/api/form-drafts", body);
      }
      setCur({ id: d.id, version: d.version });
      setTouched(false);
      setSavedAt(d.updatedAt);
      return true;
    } catch (e) {
      setError(errorText(e));
      setStale(e instanceof ApiError && e.stale);
      return false;
    } finally {
      setBusy(false);
    }
  }, [kind]);

  useEffect(() => {
    if (!enabled) return;
    setGuard({ dirty: () => dirtyRef.current, save });
    return () => setGuard(null);
  }, [enabled, setGuard, save]);

  const open = async (d: FormDraft) => {
    setError(undefined);
    setStale(false);
    setSavedAt(undefined);
    const n = await ref.current.load(d.data as Partial<T>);
    setNotes(n);
    setCur({ id: d.id, version: d.version });
    setTouched(n.length > 0);
  };

  const remove = async (d: FormDraft) => {
    setError(undefined);
    try {
      await call("DELETE", `/api/form-drafts/${d.id}`, { version: d.version });
      if (curRef.current?.id === d.id) {
        setCur(undefined);
        setSavedAt(undefined);
        // 入力欄には残っているので、閉じるときは尋ねる
        setTouched(true);
      }
    } catch (e) {
      setError(errorText(e));
      setStale(e instanceof ApiError && e.stale);
    }
  };

  // ほかの端末で保存された内容を読み込み直す
  const reloadStale = async () => {
    const c = curRef.current;
    const fresh = await call<FormDraft[]>("GET", `/api/form-drafts?kind=${kind}`);
    await list.reload();
    const d = c && fresh.find((x) => x.id === c.id);
    if (d) await open(d);
    else {
      setError(undefined);
      setStale(false);
    }
  };

  return {
    kind,
    drafts: list.data ?? [],
    id: cur?.id,
    empty: opts.empty,
    busy,
    savedAt,
    error: error ?? list.error,
    stale,
    notes,
    touch: () => {
      setTouched(true);
      setSavedAt(undefined);
    },
    save,
    open,
    remove,
    reloadStale,
    finish: () => {
      done.current = true;
      dirtyRef.current = false;
    },
  };
}

/** 作成画面の上部：その種類の下書きの一覧と、開いた下書きで外した値の説明 */
export function DraftList({ draft }: { draft: Draft }) {
  const { leave } = useApp();
  const [ask, setAsk] = useState<FormDraft>();
  const head = useId();
  const others = draft.drafts;
  return (
    <>
      {draft.error && (
        <div className="notice" role="alert">
          <span>{draft.error}</span>
          {draft.stale && (
            <button type="button" className="btn sm" onClick={() => void draft.reloadStale()}>
              最新の内容を読み込む
            </button>
          )}
        </div>
      )}
      {others.length > 0 && (
        <section className="draft-list" aria-labelledby={head}>
          <h3 id={head}>
            下書き<span className="sec-n">{others.length}件</span>
          </h3>
          <ul>
            {others.map((d) => (
              <li key={d.id} className={d.id === draft.id ? "draft-item draft-item-current" : "draft-item"}>
                <button
                  type="button"
                  className="link draft-open"
                  aria-current={d.id === draft.id ? "true" : undefined}
                  onClick={() => leave(() => void draft.open(d))}
                >
                  {d.title || "名前なし"}
                </button>
                <span className="muted small draft-when">
                  {d.id === draft.id ? "編集中・" : ""}
                  {when(d.updatedAt)}に保存
                </span>
                <button
                  type="button"
                  className="btn sm quiet"
                  aria-label={`下書き「${d.title || "名前なし"}」を削除`}
                  onClick={() => setAsk(d)}
                >
                  削除
                </button>
              </li>
            ))}
          </ul>
          {ask && (
            <div className="confirm-bar" role="alert">
              <span className="confirm-text">下書き「{ask.title || "名前なし"}」を削除します。元に戻せません。</span>
              <button type="button" className="btn sm" onClick={() => setAsk(undefined)}>
                キャンセル
              </button>
              <button
                type="button"
                className="btn sm danger-fill"
                onClick={() => {
                  setAsk(undefined);
                  void draft.remove(ask);
                }}
              >
                削除する
              </button>
            </div>
          )}
        </section>
      )}
      {draft.notes.length > 0 && (
        <div className="notice" role="status">
          <span>
            下書きを開いたときに、使えなくなった値を外しました。
            {draft.notes.map((n) => (
              <span key={n} className="draft-note">
                {n}
              </span>
            ))}
          </span>
        </div>
      )}
    </>
  );
}

/** 下書きに保存した時刻の知らせ（作成画面の下部の左に出す） */
export const savedText = (draft: Draft) => (draft.savedAt ? `下書きに保存しました（${when(draft.savedAt)}）` : "");

/** 作成画面の下部：「下書きに保存」 */
export function DraftSaveButton({ draft }: { draft: Draft }) {
  return (
    <button
      type="button"
      className="btn"
      disabled={draft.empty || draft.busy}
      title={draft.empty ? "入力すると保存できます" : undefined}
      onClick={() => void draft.save()}
    >
      下書きに保存
    </button>
  );
}

/** 入力を変えたまま閉じようとしたときの確認 */
export function LeaveDialog({
  plain,
  onSave,
  onDiscard,
  onCancel,
}: {
  /** 下書きに残せない画面。失われることだけを確かめる */
  plain?: boolean;
  onSave(): Promise<boolean>;
  onDiscard(): void;
  onCancel(): void;
}) {
  const head = useId();
  const desc = useId();
  const primary = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    primary.current?.focus();
  }, []);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 背景を押したら入力に戻る。キーボードでは Esc で戻る
    <div
      className="scrim leave-scrim"
      role="presentation"
      onMouseDown={(e) => e.target === e.currentTarget && onCancel()}
    >
      <section
        className="sheet leave-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={head}
        aria-describedby={desc}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onCancel();
          }
        }}
      >
        <div className="content">
          <h2 id={head} className="leave-title">
            {plain ? "保存していない変更があります" : "入力した内容を下書きに保存しますか？"}
          </h2>
          <p id={desc} className="leave-text">
            {plain
              ? "このまま移ると、変更した内容は失われます。"
              : failed
                ? "下書きに保存できませんでした。画面に戻って理由を確認してください。"
                : "保存しないで閉じると、保存していない入力は消えます。下書きは作成画面の上部から開けます。"}
          </p>
        </div>
        <footer>
          <button type="button" className="btn" ref={plain ? primary : undefined} onClick={onCancel}>
            入力に戻る
          </button>
          {plain ? (
            <button type="button" className="btn danger-fill" onClick={onDiscard}>
              保存せずに移る
            </button>
          ) : (
            <>
              <button type="button" className="btn" onClick={onDiscard}>
                保存せずに閉じる
              </button>
              <button
                type="button"
                className="btn primary"
                ref={primary}
                disabled={busy || failed}
                onClick={async () => {
                  setBusy(true);
                  const ok = await onSave();
                  setBusy(false);
                  if (!ok) setFailed(true);
                }}
              >
                下書きに保存して閉じる
              </button>
            </>
          )}
        </footer>
      </section>
    </div>
  );
}
