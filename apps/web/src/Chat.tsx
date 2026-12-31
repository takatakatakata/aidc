import type { Employee, Org } from "@aidc/shared";
import { type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import { Avatar } from "./Avatar.tsx";
import { errorText } from "./api.ts";
import { useKept } from "./kept-text.ts";
import { POSITION } from "./labels.ts";
import { isPhone } from "./phone.ts";
import { Notice, WithMore } from "./ui.tsx";

// 部署の部屋と相談役の部屋で使う、送信者の表示と送信欄

/** 送信者のアイコン（役職の背景色） */
export function Sender({ org, id }: { org?: Org; id: string }) {
  const e = org?.employees.find((x) => x.id === id);
  return (
    <div className="av">
      <Avatar look={e?.appearance ?? null} position={e?.position ?? "member"} size={32} dimmed={e?.dismissed} />
    </div>
  );
}

/** 送信者のIDと、メンバーは役割、それ以外は役職。解雇済みの社員は「解雇済み」 */
export function SenderLabel({ org, id }: { org?: Org; id: string }) {
  const e = org?.employees.find((x) => x.id === id);
  if (!e) return null;
  return (
    <>
      <span className="handle">@{e.handle}</span>
      <span>{roleLabel(e)}</span>
    </>
  );
}

export const roleLabel = (e: Employee) =>
  e.dismissed ? "解雇済み" : e.position === "member" ? e.roleName : POSITION[e.position];

/** 送信欄の高さ。下は2行分、上は画面の半分まで */
const MIN_H = 56;
const maxHeight = () => Math.max(MIN_H, Math.round(window.innerHeight / 2));
const fit = (h: number) => Math.min(maxHeight(), Math.max(MIN_H, Math.round(h)));

/**
 * 送信欄。文の長さに合わせて伸びる。上の縁を引くと好きな高さにでき、ダブルクリックで自動に戻る。
 * 「@」の後の入力で、部屋にいる人を候補に出す（ID・名前・役割で絞り込む）。
 * ↑↓で選び、Enter・Tab・クリックで「@ID」を入れる。Esc で閉じる。送信は Command（Ctrl）+ Enter
 */
export function Composer({
  people,
  peopleLabel,
  placeholder,
  hint,
  keepKey,
  onSend,
}: {
  /** 候補に出す人（並び順のまま） */
  people: Employee[];
  peopleLabel: string;
  placeholder: string;
  hint: string;
  /** 書きかけを残す印。宛先（部屋・スレッド）ごとに分ける */
  keepKey: string;
  onSend(body: string): Promise<void>;
}) {
  const [body, setBody] = useKept(keepKey);
  const ta = useRef<HTMLTextAreaElement>(null);
  const [mention, setMention] = useState<{ start: number; items: Employee[]; sel: number }>();
  const update = (value: string, caret: number) => {
    const m = value.slice(0, caret).match(/(^|\s)@([^\s@]*)$/);
    if (!m) return setMention(undefined);
    const q = (m[2] ?? "").toLowerCase();
    const items = people
      .filter(
        (e) =>
          !q || e.handle.startsWith(q) || e.name.toLowerCase().includes(q) || roleLabel(e).toLowerCase().includes(q),
      )
      .slice(0, 6);
    if (!items.length) return setMention(undefined);
    setMention((prev) => {
      const keep = prev ? items.findIndex((x) => x.id === prev.items[prev.sel]?.id) : -1;
      return { start: caret - q.length - 1, items, sel: Math.max(0, keep) };
    });
  };
  const pick = (i: number) => {
    const el = ta.current;
    const x = mention?.items[i];
    if (!el || !mention || !x) return;
    const caret = el.selectionStart;
    const next = `${body.slice(0, mention.start)}@${x.handle} ${body.slice(caret)}`;
    const pos = mention.start + x.handle.length + 2;
    setBody(next);
    setMention(undefined);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  };
  // 手で決めた高さ。なければ文の長さに合わせる
  const [height, setHeight] = useState<number>();
  const [shown, setShown] = useState(MIN_H);
  const drag = useRef<{ y: number; h: number }>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 文が変わるたびに測り直す
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "0";
    const next = height ?? fit(el.scrollHeight + 2);
    el.style.height = `${next}px`;
    setShown(next);
  }, [body, height]);
  const onDrag = (e: PointerEvent) => {
    if (drag.current) setHeight(fit(drag.current.h + drag.current.y - e.clientY));
  };
  const endDrag = () => {
    drag.current = undefined;
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const send = async () => {
    if (!body.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await onSend(body);
      setBody("");
      setHeight(undefined);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="composer">
      {/* biome-ignore lint/a11y/useSemanticElements: 引いて動かす境目。hr は操作できない */}
      <div
        className="composer-grip"
        role="separator"
        aria-orientation="horizontal"
        aria-label="入力欄の高さ"
        aria-valuemin={MIN_H}
        aria-valuemax={maxHeight()}
        aria-valuenow={shown}
        title="上下に引くと、入力欄の高さが変わります"
        tabIndex={0}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { y: e.clientY, h: shown };
        }}
        onPointerMove={onDrag}
        onPointerUp={(e) => {
          onDrag(e);
          endDrag();
        }}
        onPointerCancel={endDrag}
        onDoubleClick={() => setHeight(undefined)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          setHeight(fit(shown + (e.key === "ArrowUp" ? 24 : -24)));
        }}
      />
      {mention && (
        <div className="mention-pop" role="listbox" id="mention-pop" aria-label="メンションの候補">
          <div className="mp-head">{peopleLabel}</div>
          {mention.items.map((e, i) => (
            <button
              key={e.id}
              type="button"
              role="option"
              aria-selected={i === mention.sel}
              className={i === mention.sel ? "mp-item sel" : "mp-item"}
              tabIndex={-1}
              onMouseDown={(ev) => {
                ev.preventDefault();
                pick(i);
              }}
            >
              <Avatar look={e.appearance} position={e.position} />
              <b>{e.name}</b>
              <span className="handle">@{e.handle}</span>
              <span className="mp-role">{roleLabel(e)}</span>
            </button>
          ))}
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          ref={ta}
          aria-label="メッセージ"
          aria-autocomplete="list"
          aria-controls={mention ? "mention-pop" : undefined}
          aria-expanded={Boolean(mention)}
          role="combobox"
          placeholder={placeholder}
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            update(e.target.value, e.target.selectionStart);
          }}
          onBlur={() => setMention(undefined)}
          onKeyDown={(e) => {
            if (mention) {
              const n = mention.items.length;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setMention({ ...mention, sel: (mention.sel + (e.key === "ArrowDown" ? 1 : n - 1)) % n });
                return;
              }
              if ((e.key === "Enter" && !e.metaKey && !e.ctrlKey) || e.key === "Tab") {
                e.preventDefault();
                pick(mention.sel);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setMention(undefined);
                return;
              }
            }
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button type="submit" className="btn primary" disabled={busy || !body.trim()}>
          送信
        </button>
      </form>
      <div className="hint">
        <WithMore more={`「@」で宛先の候補が出ます。${isPhone() ? "" : "Command + Enter でも送信できます。"}`}>
          <span>{hint}</span>
        </WithMore>
      </div>
      <Notice text={error} />
    </div>
  );
}
