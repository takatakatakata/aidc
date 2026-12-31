import { type ReactNode, useId, useRef, useState } from "react";

// プロジェクトの設定の1行（要件 Q078 (4)）。今の値だけを示し、「変更」で開いて「保存」で反映する。
// めったに変えない設定の説明と選択肢が、いつも場所を取らないようにするため

/** edit があれば「変更」を出す。edit には、閉じるときに呼ぶ関数を渡す */
export function SettingRow({
  label,
  value,
  edit,
  action,
  children,
}: {
  label: string;
  value: ReactNode;
  edit?: (close: () => void) => ReactNode;
  /** 別の画面を開くボタンなど。「変更」の代わりに置く */
  action?: ReactNode;
  /** 値の下にいつも出すもの（「今後も許可」した操作の一覧など） */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  return (
    <section className="set-row" aria-label={label}>
      <div className="set-line">
        <h3>{label}</h3>
        <div className="set-value">{value}</div>
        {action}
        {edit && (
          <button
            type="button"
            ref={button}
            className="btn sm"
            aria-label={`${label}を変更`}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            変更
          </button>
        )}
      </div>
      {children}
      {open && edit && <div className="set-edit">{edit(close)}</div>}
    </section>
  );
}

/** 開いた設定の下の「キャンセル」「保存」 */
export function EditButtons({
  onCancel,
  onSave,
  disabled,
  danger,
  label = "保存",
}: {
  onCancel(): void;
  onSave(): void;
  disabled?: boolean;
  danger?: boolean;
  label?: string;
}) {
  return (
    <div className="row-end set-btns">
      <button type="button" className="btn" onClick={onCancel}>
        キャンセル
      </button>
      <button type="button" className={danger ? "btn danger" : "btn primary"} disabled={disabled} onClick={onSave}>
        {label}
      </button>
    </div>
  );
}

export interface Choice {
  value: string;
  label: string;
  note?: string;
  /** 選んでいる間だけ下に出す続き */
  more?: string;
  disabled?: boolean;
}

/** 1つを選んで保存する */
export function ChoiceEdit({
  label,
  choices,
  value,
  busy,
  note,
  extra,
  onSave,
  onCancel,
}: {
  label: string;
  choices: Choice[];
  value: string;
  busy: boolean;
  note?: ReactNode;
  /** 選んだものに応じて出す確認。ready が false の間は保存できない */
  extra?: (picked: string) => { node: ReactNode; ready: boolean; label: string } | undefined;
  onSave(picked: string): void;
  onCancel(): void;
}) {
  const name = useId();
  const [picked, setPicked] = useState(value);
  const more = picked === value ? undefined : extra?.(picked);
  const detail = choices.find((c) => c.value === picked)?.more;
  return (
    <>
      <fieldset className="ask-options" aria-label={label}>
        {choices.map((c) => (
          <label key={c.value} className={picked === c.value ? "opt on" : "opt"}>
            <input
              type="radio"
              name={name}
              checked={picked === c.value}
              disabled={c.disabled}
              onChange={() => setPicked(c.value)}
            />
            <span>{c.label}</span>
            {c.note && <span className="impact">{c.note}</span>}
          </label>
        ))}
      </fieldset>
      {detail && <p className="muted small">{detail}</p>}
      {note && <p className="muted small">{note}</p>}
      {more?.node}
      <EditButtons
        onCancel={onCancel}
        onSave={() => onSave(picked)}
        disabled={busy || picked === value || more?.ready === false}
        danger={Boolean(more)}
        label={more?.label}
      />
    </>
  );
}
