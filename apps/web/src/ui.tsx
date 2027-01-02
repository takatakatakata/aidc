import {
  Children,
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { currentLayout } from "./phone.ts";

// 線のアイコン（絵文字は使わない）
const PATHS = {
  message: "M4 5h16v11H9l-5 4z",
  folder: "M3 6h6l2 2h10v11H3z",
  inbox: "M3 13h5l1 3h6l1-3h5M5 5h14l2 8v6H3v-6z",
  close: "M6 6l12 12M18 6L6 18",
  back: "M15 5l-7 7 7 7",
  next: "M9 5l7 7-7 7",
  check: "M5 12l5 5 9-10",
  pulse: "M3 12h4l3-7 4 14 3-7h4",
  file: "M6 3h8l4 4v14H6zM14 3v4h4",
  doc: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9.5h.01",
  code: "M6 3h8l4 4v14H6zM14 3v4h4M10 12l-2 2 2 2M14 12l2 2-2 2",
  video: "M4 6h11v12H4zM15 10l5-3v10l-5-3",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  search: "M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.5 15.5L20 20",
  library: "M4 4h4v16H4zM10 4h4v16h-4zM16 5l3.5-1 3 15.5-3.5 1z",
  plus: "M12 5v14M5 12h14",
  history: "M12 7v5l3 2M3 12a9 9 0 1 0 3-6.7M3 4v4h4",
  settings: "M4 7h10M18 7h2M4 17h4M12 17h8M14 5v4M8 15v4",
  people: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM3 21v-1a6 6 0 0 1 12 0v1M16 3.5a4 4 0 0 1 0 7.5M21 21v-1a6 6 0 0 0-4-5.6",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  unlock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 6.8-1",
  play: "M8 5l11 7-11 7z",
  rotate: "M7 3h7v11H4V6a3 3 0 0 1 3-3zM18 10h3v11H10v-3M17 4a4 4 0 0 1 3 3",
  undo: "M9 14l-5-5 5-5M4 9h10a6 6 0 0 1 0 12h-3",
  refresh: "M21 12a9 9 0 1 1-3-6.7L21 8M21 3v5h-5",
  minus: "M5 12h14",
  fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  swap: "M4 8h14M14 4l4 4-4 4M20 16H6M10 12l-4 4 4 4",
  expand: "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7",
  shrink: "M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  list: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  building: "M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16M16 9h2a2 2 0 0 1 2 2v10M2 21h20M8 7h4M8 11h4M8 15h4",
  chart: "M3 3v18h18M8 17v-6M13 17V7M18 17v-4",
  help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.5v.4M12 16.5h.01",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5.5M12 7.5h.01",
  grip: "M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01",
  sortUp: "M6 15l6-6 6 6",
  sortDown: "M6 9l6 6 6-6",
  sortBoth: "M8 9l4-4 4 4M8 15l4 4 4-4",
  wrench: "M14.5 6.5a4 4 0 0 0-5.3 5L4 16.7V20h3.3l5.2-5.2a4 4 0 0 0 5-5.3L15 12l-3-3z",
  chip: "M7 7h10v10H7zM10 3v4M14 3v4M10 17v4M14 17v4M3 10h4M3 14h4M17 10h4M17 14h4",
  screen: "M3 5h18v12H3zM9 21h6M12 17v4",
  bell: "M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15zM10 21h4",
  phone: "M7 3h10v18H7zM11 18h2",
  data: "M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zM4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  window: "M3 5h18v14H3zM3 9h18M6 7h.01",
  alert: "M12 4l9 16H3zM12 10v4M12 17h.01",
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** 開いている画面の中で Tab を回す。後ろのオフィスへ出さない */
function keepInside(e: ReactKeyboardEvent, box: HTMLElement | null) {
  const all = [
    ...(box?.querySelectorAll<HTMLElement>(
      'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]',
    ) ?? []),
  ].filter((x) => x.tabIndex >= 0 && x.getClientRects().length > 0);
  const first = all[0];
  const last = all.at(-1);
  const at = document.activeElement;
  if (e.shiftKey ? at === first || at === box : at === last) {
    e.preventDefault();
    (e.shiftKey ? last : first)?.focus();
  }
}

/**
 * 画面の上に重ねるシート。見出し・タブ・下の操作を止め、内容だけを送る（要件 Q132 (1)。長い画面でも操作が隠れない）。
 * タブ（TabBar）を渡すと、内容を替えても大きさが変わらない
 */
export function Sheet({
  title,
  sub,
  onClose,
  onBack,
  footer,
  wide,
  side,
  tabs,
  actions,
  banner,
  contentRef,
  className,
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  onClose(): void;
  onBack?: () => void;
  footer?: ReactNode;
  wide?: boolean;
  /**
   * 左に止める分類の一覧（SideNav）。右の内容は、選んだ分類の tabpanel になる。nav がなければ内容だけを同じ見た目で出す。
   * id を渡さなければ、左は目次ではなくデータの一覧（部署、役割）
   */
  side?: { id?: string; value?: string; nav?: ReactNode };
  /** 見出しの下に止めるタブ。内容は TabPanel で包む。左の一覧があるときも、その上に置く */
  tabs?: ReactNode;
  /** 見出しの右（閉じるの左）に置く操作 */
  actions?: ReactNode;
  /** 見出しのすぐ下に止めて出す確認や知らせ */
  banner?: ReactNode;
  contentRef?: Ref<HTMLDivElement>;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    // スマホではページ全体を送るため、フォーカスで送る位置を動かさない（上の操作から見せる）
    // 閉じたら、開いたボタンに戻す
    const from = document.activeElement;
    ref.current?.focus({ preventScroll: true });
    return () => {
      if (from instanceof HTMLElement && from.isConnected) from.focus({ preventScroll: true });
    };
  }, []);
  // 押したボタンが送っている間だけ無効になると、キーボードの位置がシートの外（body）に外れる。そのときも Esc で閉じる
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      const top = [...document.querySelectorAll(".sheet")].at(-1);
      if (e.key === "Escape" && e.target === document.body && top === ref.current) latest.current();
    };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, []);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 背景を押したら閉じる。キーボードでは Esc と「閉じる」で閉じられる
    <div className="scrim" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <section
        className={["sheet", wide && "wide", (tabs || side) && "tabbed", className].filter(Boolean).join(" ")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        ref={ref}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          } else if (e.key === "Tab" && currentLayout() !== "phone") keepInside(e, ref.current);
        }}
      >
        <header>
          {onBack && (
            <button type="button" className="btn quiet icon" onClick={onBack} aria-label="戻る">
              <Icon name="back" />
            </button>
          )}
          <div className="sheet-title">
            <h2 id={id}>{title}</h2>
            {sub && <p>{sub}</p>}
          </div>
          {actions && <div className="sheet-acts">{actions}</div>}
          <button type="button" className="btn quiet icon close" onClick={onClose} aria-label="閉じる">
            <Icon name="close" />
          </button>
        </header>
        {banner && <div className="sheet-banner">{banner}</div>}
        {side && tabs && <div className="sheet-tabs">{tabs}</div>}
        {side ? (
          <div className="sheet-body">
            {side.nav && <div className="sheet-side">{side.nav}</div>}
            <div
              className="sheet-main"
              {...(side.nav && side.id
                ? { role: "tabpanel", id: `${side.id}-panel`, "aria-labelledby": `${side.id}-${side.value}` }
                : {})}
            >
              <div className="content" ref={contentRef}>
                {children}
              </div>
              {/* 左の一覧を下まで見せるため、操作の帯は右の内容の下に置く */}
              {footer && currentLayout() !== "phone" && <footer>{footer}</footer>}
            </div>
          </div>
        ) : (
          <>
            {tabs && <div className="sheet-tabs">{tabs}</div>}
            <div className="content" ref={contentRef}>
              {children}
            </div>
          </>
        )}
        {footer && (!side || currentLayout() === "phone") && <footer>{footer}</footer>}
      </section>
    </div>
  );
}

/**
 * 対応の操作（コメントの欄とボタン）を置く場所。slot があれば、そこ（画面の下に止めた帯）に出す。
 * 帯ではコメントの左から順に読めるよう、主な操作を右の端に置く。slot が null（まだ描かれていない）の間は出さない
 */
export function ActionPlace({ slot, children }: { slot?: HTMLElement | null; children: ReactNode }) {
  if (slot === undefined) return <>{children}</>;
  return slot && createPortal(children, slot);
}

export function ActionButtons({ slot, children }: { slot?: HTMLElement | null; children: ReactNode }) {
  return <div className="btns">{slot === undefined ? children : Children.toArray(children).reverse()}</div>;
}

export interface MenuItem {
  label: string;
  danger?: boolean;
  /** 今は選べない理由。名前の下に示す */
  block?: string;
  onSelect(): void;
}

/** 「…」（その他の操作）。上下の矢印で選び、Esc で閉じる */
export function MoreMenu({ items, className }: { items: MenuItem[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  if (!items.length) return null;
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 中のボタンから届くキーを受ける
    <div
      className={["more-ops", className].filter(Boolean).join(" ")}
      ref={box}
      onKeyDown={(e) => {
        if (!open) return;
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        } else if (e.key === "Tab") setOpen(false);
        else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const all = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
          const at = all.indexOf(document.activeElement as HTMLElement);
          all[(at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
        }
      }}
    >
      <button
        type="button"
        ref={button}
        className="btn quiet icon"
        aria-label="その他の操作"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        <Icon name="more" />
      </button>
      {open && (
        <div className="more-menu" role="menu" id={id}>
          {items.map((m) => (
            <button
              key={m.label}
              type="button"
              role="menuitem"
              className={m.danger ? "btn quiet danger" : "btn quiet"}
              aria-disabled={m.block ? true : undefined}
              onClick={() => {
                if (m.block) return;
                close();
                m.onSelect();
              }}
            >
              {m.label}
              {m.block && <small>{m.block}</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** タブ。左右の矢印で移る。中身は `<id>-panel` に置く */
export function TabBar<T extends string>({
  id,
  label,
  tabs,
  value,
  marked,
  onChange,
}: {
  id: string;
  label: string;
  tabs: readonly (readonly [T, string])[];
  value: T;
  /** 保存していない変更があるタブ */
  marked?: ReadonlySet<T>;
  onChange(v: T): void;
}) {
  const row = useRef<HTMLDivElement>(null);
  // 横に送る幅のタブでは、選んだタブが見える位置まで送る
  // biome-ignore lint/correctness/useExhaustiveDependencies: 選んだタブが変わるたびに確かめる
  useEffect(() => {
    const box = row.current;
    const on = box?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!box || !on) return;
    const a = box.getBoundingClientRect();
    const b = on.getBoundingClientRect();
    if (b.left < a.left) box.scrollLeft -= a.left - b.left + 16;
    else if (b.right > a.right) box.scrollLeft += b.right - a.right + 16;
  }, [value]);
  return (
    <div className="tabbar" role="tablist" aria-label={label} ref={row}>
      {tabs.map(([k, name], i) => (
        <button
          key={k}
          type="button"
          role="tab"
          id={`${id}-${k}`}
          aria-selected={k === value}
          aria-controls={`${id}-panel`}
          tabIndex={k === value ? 0 : -1}
          onClick={() => onChange(k)}
          onKeyDown={(e) => {
            const to =
              e.key === "ArrowRight"
                ? (i + 1) % tabs.length
                : e.key === "ArrowLeft"
                  ? (i - 1 + tabs.length) % tabs.length
                  : e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? tabs.length - 1
                      : -1;
            const next = tabs[to];
            if (!next) return;
            e.preventDefault();
            onChange(next[0]);
            row.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus();
          }}
        >
          {name}
          {marked?.has(k) && <UnsavedMark />}
        </button>
      ))}
    </div>
  );
}

/** 保存していない変更がある分類の印 */
const UnsavedMark = () => (
  <span className="side-mark" title="保存していない変更があります">
    <span className="sr-only">（未保存）</span>
  </span>
);

/** 目次のひとまとまり。まとまりの間には線だけを引き、見出しは付けない */
export type SideGroup<T extends string> = readonly (readonly [T, string, IconName?])[];

/**
 * 左に止める目次（設定、使い方）。項目名は短い1語にし、内容の説明は右の見出しに任せる。分類が多く、横のタブでは折れるときに使う。上下の矢印で移る。
 * スマホでは幅が足りないため、横に送るタブにする。marked の分類には、保存していない変更の印を付ける
 */
export function SideNav<T extends string>({
  id,
  label,
  groups,
  value,
  marked,
  onChange,
}: {
  id: string;
  label: string;
  groups: readonly SideGroup<T>[];
  value: T;
  marked?: ReadonlySet<T>;
  onChange(v: T): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const all = groups.flat();
  if (currentLayout() === "phone")
    return (
      <TabBar
        id={id}
        label={label}
        tabs={all.map(([k, name]) => [k, name] as const)}
        value={value}
        marked={marked}
        onChange={onChange}
      />
    );
  const move = (to: number) => {
    const next = all[(to + all.length) % all.length];
    if (!next) return;
    onChange(next[0]);
    box.current?.querySelector<HTMLElement>(`[data-k="${next[0]}"]`)?.focus();
  };
  return (
    <div className="side-nav" role="tablist" aria-orientation="vertical" aria-label={label} ref={box}>
      {groups.map((g) => (
        <div key={g[0]?.[0]} role="presentation" className="side-group">
          {g.map(([k, name, icon]) => (
            <button
              key={k}
              type="button"
              role="tab"
              id={`${id}-${k}`}
              data-k={k}
              aria-selected={k === value}
              aria-controls={`${id}-panel`}
              tabIndex={k === value ? 0 : -1}
              onClick={() => onChange(k)}
              onKeyDown={(e) => {
                const i = all.findIndex(([x]) => x === k);
                const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
                if (to === undefined) return;
                e.preventDefault();
                move(to);
              }}
            >
              {icon && <Icon name={icon} />}
              {name}
              {marked?.has(k) && <UnsavedMark />}
            </button>
          ))}
        </div>
      ))}
    </div>
  );
}

/** 操作の結果や断られた理由 */
export function Notice({ text, onRetry }: { text?: string; onRetry?: () => void }) {
  if (!text) return null;
  return (
    <div className="notice" role="alert">
      <span>{text}</span>
      {onRetry && (
        <button type="button" className="btn sm" onClick={onRetry}>
          最新の状態に更新
        </button>
      )}
    </div>
  );
}

/** 本文中の @ID を目立たせる */
export function Mentions({ text, handles, me }: { text: string; handles: ReadonlySet<string>; me?: string }) {
  const parts = text.split(/(@[a-z0-9][a-z0-9.-]*)/g);
  return (
    <>
      {parts.map((p, i) =>
        p.startsWith("@") && handles.has(p.slice(1)) ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: 分割した文字列は並びが変わらない
          <span key={i} className={p.slice(1) === me ? "mention me" : "mention"}>
            {p}
          </span>
        ) : (
          p
        ),
      )}
    </>
  );
}

/** TabBar で切り替える内容 */
export function TabPanel({ id, value, children }: { id: string; value: string; children: ReactNode }) {
  return (
    <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${value}`}>
      {children}
    </div>
  );
}

/**
 * 長い本文を決まった行数で切り、「続きを読む」でその場に全部を開く。収まるときは何も足さない。
 * 全文を読む画面へのボタンがすぐ下にあるときは、more を外す
 */
export function Clamp({ lines, more = true, children }: { lines: number; more?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || open) return;
    const check = () => setLong(el.scrollHeight > el.clientHeight + 4);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);
  return (
    <>
      <div
        ref={box}
        id={id}
        className={open ? "clamp open" : "clamp"}
        style={{ WebkitLineClamp: open ? undefined : lines }}
      >
        {children}
      </div>
      {long && more && (
        <button
          type="button"
          className="link clamp-more"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          {open ? "たたむ" : "続きを読む"}
        </button>
      )}
    </>
  );
}

/**
 * 補足（要件 Q132 (4)）。項目名や見出しの横に「i」の印を置き、押すとその場に続きを開く。
 * 危険、費用と使用制限、元に戻せないこと、入力できる範囲、操作できない理由は補足に入れず、いつも見える説明に書く
 */
export function WithMore({ more, children }: { more?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (!more) return <>{children}</>;
  return (
    <>
      <div className="with-more">
        {children}
        <button
          type="button"
          className="more-q"
          aria-label="補足"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpen(!open)}
        >
          <Icon name="info" />
        </button>
      </div>
      {open && (
        <div className="more-text" id={id}>
          {more}
        </div>
      )}
    </>
  );
}

/** 節の見出しと、2行までの説明。続きは「i」の補足に入れる */
export function SectionHead({
  title,
  id,
  note,
  more,
}: {
  title: ReactNode;
  id?: string;
  note?: ReactNode;
  more?: ReactNode;
}) {
  return (
    <div className="sec-head">
      <WithMore more={more}>
        <h3 id={id}>{title}</h3>
      </WithMore>
      {note && <p className="muted">{note}</p>}
    </div>
  );
}

/**
 * 書き足りないだけのボタンを押せるままにする（要件 Q132 (6)）。
 * 空のまま押すと、足りない欄へ移して理由（note）を示す
 */
export function useNeedText(text: string, message: string) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [asked, setAsked] = useState(false);
  const empty = !text.trim();
  const press = (run: () => unknown) => () => {
    setAsked(empty);
    if (!empty) return void run();
    ref.current?.focus();
    ref.current?.scrollIntoView({ block: "nearest" });
  };
  const note =
    asked && empty ? (
      <p className="need-text" role="alert">
        {message}
      </p>
    ) : null;
  return { ref, press, note };
}

/** スマホの一覧の1行（要件 Q132 (5)）。題名、補足、右に状態や件数を置き、行のどこを押しても開く */
export function PhoneRow({
  title,
  sub,
  lead,
  end,
  gone,
  onClick,
}: {
  title: ReactNode;
  sub?: ReactNode;
  /** 題名の左（アバターなど） */
  lead?: ReactNode;
  /** 右端（状態、件数） */
  end?: ReactNode;
  gone?: boolean;
  onClick(): void;
}) {
  return (
    <li>
      <button type="button" className={gone ? "ph-row gone" : "ph-row"} onClick={onClick}>
        {lead}
        <span className="ph-row-text">
          <span className="ph-row-title">{title}</span>
          {sub && <span className="ph-row-sub">{sub}</span>}
        </span>
        {end}
        <svg className="ph-row-go" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 5l7 7-7 7" />
        </svg>
      </button>
    </li>
  );
}

export type RadioOption<T extends string = string> = {
  value: T;
  label: string;
  /** 選ぶ前に見比べるための説明（1文） */
  note?: string;
  disabled?: boolean;
  /** 選べない理由 */
  title?: string;
  /** 選んだときだけ、すぐ下に出す続きの選択 */
  more?: ReactNode;
};

/**
 * いくつかから1つを選ぶ。保存で反映する設定に使う（同じ内容の見せ方の切り替えは、つながったボタンの .seg）。
 * 説明があれば縦に並べ、なければ横に並べる
 */
export function RadioList<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly RadioOption<T>[];
  value: string;
  onChange(v: T): void;
}) {
  const name = useId();
  return (
    <fieldset className={options.some((o) => o.note) ? "ask-options" : "ask-options plain"} aria-label={label}>
      {options.map((o) => (
        <Fragment key={o.value}>
          <label
            className={["opt", value === o.value && "on", o.disabled && "off"].filter(Boolean).join(" ")}
            title={o.title}
          >
            <input
              type="radio"
              name={name}
              checked={value === o.value}
              disabled={o.disabled}
              onChange={() => onChange(o.value)}
            />
            <span>{o.label}</span>
            {o.note && <span className="impact">{o.note}</span>}
          </label>
          {value === o.value && o.more}
        </Fragment>
      ))}
    </fieldset>
  );
}

/** 分類の中から、長い一覧やときどき使う操作の画面を開く1行。k は戻ったときにキーボードの位置を戻す印 */
export function OpenRow({
  name,
  note,
  label,
  k,
  disabled,
  children,
  onOpen,
}: {
  name: string;
  note?: ReactNode;
  /** ボタンの読み上げの名前 */
  label: string;
  /** 閉じたときに、フォーカスを戻すための目印 */
  k?: string;
  disabled?: boolean;
  /** ボタンの左に出す状態 */
  children?: ReactNode;
  onOpen(): void;
}) {
  return (
    <div className="open-row">
      <div className="tool-main">
        <span className="cap-name">{name}</span>
        {note && <div className="cap-what">{note}</div>}
      </div>
      {children}
      <button type="button" className="btn sm" data-open={k} aria-label={label} disabled={disabled} onClick={onOpen}>
        開く
      </button>
    </div>
  );
}
