import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { call, errorText } from "./api.ts";
import type { LayoutEngine } from "./office/edit.ts";

const GUIDE = "動かす部署の札か社員を選びます";

/** オフィスのレイアウトの変更中に、ツールバーの場所に出すバー（要件 Q133）。出ている間が変更中 */
export function LayoutBar({
  engine,
  version,
  onEnd,
}: {
  engine: LayoutEngine;
  /** 開いたときのレイアウトの版（ほかの端末で先に変えられたら、保存を断る） */
  version: number;
  onEnd(saved: boolean): void;
}) {
  const ref = useRef<HTMLElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const opened = useRef(version);
  const [text, setText] = useState("");
  const [canUndo, setCanUndo] = useState(false);
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  const leaveRef = useRef(() => {});
  leaveRef.current = () => {
    if (saving) return;
    if (asking) setAsking(false);
    else if (engine.dirty) setAsking(true);
    else onEnd(false);
  };
  useEffect(() => {
    engine.begin({
      onSay: (t) => {
        setText(t);
        setError(undefined);
        // 確認を出したまま社員や部署を動かしたら、変更を続けたものとする
        if (t) setAsking(false);
      },
      onChange: () => setCanUndo(engine.canUndo),
      onLeave: () => leaveRef.current(),
    });
    ref.current?.focus();
    return () => engine.finish(false);
  }, [engine]);
  // 高さを、拡大・縮小のボタンと Message の置き場所に使う（ツールバーと同じ）
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty("--dock-h", `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    if (asking) keepRef.current?.focus();
  }, [asking]);

  const save = async () => {
    if (!engine.dirty) return onEnd(false);
    setSaving(true);
    setError(undefined);
    try {
      await call("PUT", "/api/office/layout", engine.submit(opened.current));
      engine.finish(true);
      onEnd(true);
    } catch (e) {
      engine.resume();
      setSaving(false);
      setError(errorText(e));
    }
  };

  return createPortal(
    <section className="dock layout-bar" aria-label="レイアウトの変更" tabIndex={-1} ref={ref}>
      {asking ? (
        <>
          <span>保存せずに終えますか</span>
          <button
            type="button"
            className="btn"
            ref={keepRef}
            onClick={() => {
              setAsking(false);
              ref.current?.focus();
            }}
          >
            変更を続ける
          </button>
          <button type="button" className="btn danger" onClick={() => onEnd(false)}>
            保存しない
          </button>
        </>
      ) : (
        <>
          <p role={error ? "alert" : "status"} className={error ? "bad" : undefined}>
            {error ?? (text || GUIDE)}
          </p>
          <button
            type="button"
            className="btn"
            disabled={!canUndo || saving}
            onClick={() => {
              engine.undo();
              if (!engine.canUndo) ref.current?.focus();
            }}
          >
            元に戻す
          </button>
          <button type="button" className="btn" disabled={saving} onClick={() => leaveRef.current()}>
            キャンセル
          </button>
          <button type="button" className="btn primary" disabled={saving} onClick={() => void save()}>
            保存
          </button>
        </>
      )}
    </section>,
    document.body,
  );
}
