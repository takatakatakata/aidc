import { type ReactNode, useEffect, useId, useRef } from "react";

// 線のアイコン（絵文字は使わない）
const PATHS = {
  message: "M4 5h16v11H9l-5 4z",
  folder: "M3 6h6l2 2h10v11H3z",
  inbox: "M3 13h5l1 3h6l1-3h5M5 5h14l2 8v6H3v-6z",
  close: "M6 6l12 12M18 6L6 18",
  back: "M15 5l-7 7 7 7",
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
  expand: "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7",
  shrink: "M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7",
  list: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  building: "M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16M16 9h2a2 2 0 0 1 2 2v10M2 21h20M8 7h4M8 11h4M8 15h4",
  chart: "M3 3v18h18M8 17v-6M13 17V7M18 17v-4",
  help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.5v.4M12 16.5h.01",
  grip: "M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01",
  sortUp: "M6 15l6-6 6 6",
  sortDown: "M6 9l6 6 6-6",
  sortBoth: "M8 9l4-4 4 4M8 15l4 4 4-4",
} as const;

export function Icon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** 画面の上に重ねるシート。見出し・内容・下の操作 */
export function Sheet({
  title,
  sub,
  onClose,
  onBack,
  footer,
  wide,
  className,
  children,
}: {
  title: ReactNode;
  sub?: ReactNode;
  onClose(): void;
  onBack?: () => void;
  footer?: ReactNode;
  wide?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: 背景を押したら閉じる。キーボードでは Esc と「閉じる」で閉じられる
    <div className="scrim" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <section
        className={["sheet", wide && "wide", className].filter(Boolean).join(" ")}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        ref={ref}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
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
          <button type="button" className="btn quiet icon close" onClick={onClose} aria-label="閉じる">
            <Icon name="close" />
          </button>
        </header>
        <div className="content">{children}</div>
        {footer && <footer>{footer}</footer>}
      </section>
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
          最新の状態を読み直す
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
