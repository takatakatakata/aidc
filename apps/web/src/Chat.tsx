import type { Employee, Org } from "@aidc/shared";
import { useRef, useState } from "react";
import { Avatar } from "./Avatar.tsx";
import { errorText } from "./api.ts";
import { POSITION } from "./labels.ts";
import { isPhone } from "./phone.ts";
import { Notice } from "./ui.tsx";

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

/**
 * 送信欄。「@」の後の入力で、部屋にいる人を候補に出す（ID・名前・役割で絞り込む）。
 * ↑↓で選び、Enter・Tab・クリックで「@ID」を入れる。Esc で閉じる。送信は Command（Ctrl）+ Enter
 */
export function Composer({
  people,
  peopleLabel,
  placeholder,
  hint,
  onSend,
}: {
  /** 候補に出す人（並び順のまま） */
  people: Employee[];
  peopleLabel: string;
  placeholder: string;
  hint: string;
  onSend(body: string): Promise<void>;
}) {
  const [body, setBody] = useState("");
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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const send = async () => {
    if (!body.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await onSend(body);
      setBody("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="composer">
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
        {hint}
        {isPhone() ? "" : "（Command + Enter でも送信できます）"}
      </div>
      <Notice text={error} />
    </div>
  );
}
