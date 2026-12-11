import {
  type Appearance,
  COLOR_KEYS,
  COLOR_LABEL,
  COLORS,
  type ColorKey,
  GENDERS,
  type Gender,
  generateLook,
  type LookKey,
  type LookParts,
  type LookSpec,
  lookSummary,
  NO_BANGS,
  NO_BOTTOM,
  newSeed,
  PAD,
  PAD_TOP,
  PART_KEYS,
  PART_LABEL,
  PARTS,
  type PartKey,
  type Position,
  paintPart,
  withPart,
} from "@aidc/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Avatar, Figure } from "./Avatar.tsx";
import { Icon, Notice, Sheet } from "./ui.tsx";

// 見た目を作る（要件「見た目の生成」）・見た目を選ぶ（要件 Q107）。
// パーツは名前だけでなく、そのパーツだけを灰色の人形に付けた絵を見て選ぶ

/** おまかせで作り直す。固定した項目は変えない。hints（AIの案）があれば、固定していない項目に使う */
function remake(look: Appearance | null, gender: Gender, hints?: LookSpec): Appearance {
  const spec: LookSpec = { ...hints, gender };
  for (const k of look?.fixed ?? []) spec[k] = look?.parts[k];
  return generateLook(spec, newSeed(), look?.fixed ?? []);
}

function GenderButtons({ value, onChange }: { value: Gender; onChange(g: Gender): void }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: 切り替えボタンの並び（見た目は他の画面の切り替えと同じ）
    <div className="seg" role="group" aria-label="性別">
      {GENDERS.map((g) => (
        <button
          key={g}
          type="button"
          className={value === g ? "active" : ""}
          aria-pressed={value === g}
          onClick={() => onChange(g)}
        >
          {g}
        </button>
      ))}
    </div>
  );
}

/** 雇用・編集の画面の左側：いまの見た目と、「おまかせで作る」「見た目を選ぶ」 */
export function LookPanel({
  value,
  onChange,
  onPick,
  position,
  hints,
  saves,
}: {
  value: Appearance | null;
  onChange(look: Appearance): void;
  /** 見た目を選ぶ画面を開く */
  onPick(start: Appearance): void;
  position: Position;
  /** AIが担当業務と人材像から選んだ組み合わせ（次に作るときに使う） */
  hints?: LookSpec;
  /** 見た目を選ぶ画面で決めると、その場で社員に保存する（編集） */
  saves?: boolean;
}) {
  const [chosen, setChosen] = useState<Gender>();
  const gender = value?.gender ?? chosen ?? hints?.gender ?? "女性";
  // AIの案は、届いたあとの最初の1回だけ使う
  const used = useRef<LookSpec>(undefined);
  const make = () => {
    const fresh = hints && used.current !== hints ? hints : undefined;
    used.current = hints;
    return remake(value, gender, fresh);
  };
  return (
    <aside className="look-panel" aria-label="見た目">
      <h3 className="pf-h">
        見た目<span className="req">必須</span>
      </h3>
      <Figure look={value} position={position} big label={value ? "できあがりの見た目" : undefined} />
      {value && <p className="lksum">{lookSummary(value)}</p>}
      <GenderButtons
        value={gender}
        onChange={(g) => {
          setChosen(g);
          if (value) onChange({ ...value, gender: g });
        }}
      />
      <div className="lk-acts">
        <button type="button" className={value ? "btn" : "btn primary"} onClick={() => onChange(make())}>
          <Icon name="refresh" />
          おまかせで作る
        </button>
        <button type="button" className="btn" onClick={() => onPick(value ?? make())}>
          見た目を選ぶ
        </button>
      </div>
      <p className="lkhelp">
        「おまかせで作る」は、押すたびに違う組み合わせになります。髪型や服、色を1つずつ決めるときは「見た目を選ぶ」を押します。
        {saves && "「見た目を選ぶ」で決めた見た目は、すぐに保存されます。"}
      </p>
    </aside>
  );
}

// ── 見た目を選ぶ画面 ─────────────────────────────

/** パーツの絵の切り取り方：左、上、幅、高さ（ドット）と、1ドットの大きさ */
type Crop = [x: number, y: number, w: number, h: number, scale: number];
const FACE: Crop = [2, 1, 20, 20, 4];
interface Section {
  part?: PartKey;
  crop?: Crop;
  colors?: ColorKey[];
}
const TABS: { name: string; sections: Section[] }[] = [
  {
    name: "髪",
    sections: [
      { part: "style", crop: [0, 0, 24, 31, 3], colors: ["hair"] },
      { part: "bangs", crop: FACE },
      { part: "beard", crop: [2, 2, 20, 20, 4] },
    ],
  },
  {
    name: "顔",
    sections: [
      { colors: ["skin"] },
      { part: "eyes", crop: FACE, colors: ["eyeColor"] },
      { part: "brow", crop: FACE },
      { part: "mouth", crop: FACE },
      { part: "mark", crop: FACE },
    ],
  },
  {
    name: "服",
    sections: [
      { part: "outfit", crop: [2, 18, 20, 22, 3], colors: ["outfitColor", "accent"] },
      { part: "bottom", crop: [3, 27, 18, 13, 4], colors: ["bottomColor"] },
    ],
  },
  {
    name: "小物",
    sections: [
      { part: "glasses", crop: FACE, colors: ["glassesColor"] },
      { part: "head", crop: [-1, -4, 26, 25, 3], colors: ["headColor"] },
      { part: "neck", crop: [2, 4, 20, 27, 3], colors: ["neckColor"] },
    ],
  },
];

/** その項目がいまの組み合わせで選べないときの理由 */
function blocked(p: LookParts, part?: PartKey): string | undefined {
  if (part === "bangs" && NO_BANGS.has(p.style)) return `「${p.style}」には前髪がありません`;
  if (part === "bottom" && NO_BOTTOM.has(p.outfit)) return `「${p.outfit}」は足元まであるため選べません`;
  return undefined;
}

/** パーツ単体の絵 */
function PartThumb({ parts, part, crop }: { parts: LookParts; part: PartKey; crop: Crop }) {
  const ref = useRef<HTMLCanvasElement>(null);
  // 前髪とズボンの絵は、それが見える髪型と服にそろえて描く
  const shown: LookParts = {
    ...parts,
    ...(part === "bangs" ? { style: "ショート" } : part === "bottom" ? { outfit: "シャツ" } : {}),
  };
  const key = JSON.stringify(shown);
  const [x0, y0, w, h, scale] = crop;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 組み合わせは中身（key）で比べる
  useEffect(() => {
    const g = ref.current?.getContext("2d");
    if (!g) return;
    g.clearRect(0, 0, w, h);
    paintPart(shown, part).forEach((row, y) => {
      row.forEach((c, x) => {
        if (!c) return;
        g.fillStyle = c;
        g.fillRect(x - PAD - x0, y - PAD_TOP - y0, 1, 1);
      });
    });
  }, [key, part, x0, y0, w, h]);
  return <canvas ref={ref} width={w} height={h} style={{ width: w * scale, height: h * scale }} />;
}

function LockButton({ on, label, onClick }: { on: boolean; label: string; onClick(): void }) {
  return (
    <button
      type="button"
      className={on ? "lp-lock on" : "lp-lock"}
      aria-label={`${label}を${on ? "固定中" : "固定する"}`}
      aria-pressed={on}
      onClick={onClick}
    >
      <Icon name={on ? "lock" : "unlock"} />
      {on ? "固定中" : "固定する"}
    </button>
  );
}

/** 見た目を選ぶ画面。「この見た目にする」を押すまで、見た目は変わらない（押した後に社員へ保存するかは onDone が決める） */
export function LookPicker({
  start,
  name,
  position,
  busy,
  error,
  onRetry,
  onDone,
  onCancel,
}: {
  start: Appearance;
  /** 社員の名前（新規雇用で未入力なら空） */
  name: string;
  position: Position;
  /** 保存している間 */
  busy?: boolean;
  /** 保存できなかった理由 */
  error?: string;
  onRetry?: () => void;
  onDone(look: Appearance): void;
  onCancel(): void;
}) {
  const [look, setLook] = useState(start);
  const [history, setHistory] = useState<Appearance[]>([]);
  const [tab, setTab] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  // 色を自由に選ぶ間は値が次々に変わるので、まとめて1回の変更として戻せるようにする
  const last = useRef<string>(undefined);

  const change = (next: Appearance, run?: string) => {
    if (!run || last.current !== run) setHistory((h) => [...h, look]);
    last.current = run;
    setLook(next);
  };
  const set = (k: LookKey, v: string, run?: string) =>
    change(
      {
        ...look,
        parts: withPart(look.parts, k, v, look.fixed),
        fixed: look.fixed.includes(k) ? look.fixed : [...look.fixed, k],
      },
      run,
    );
  const toggle = (k: LookKey) =>
    setLook({ ...look, fixed: look.fixed.includes(k) ? look.fixed.filter((x) => x !== k) : [...look.fixed, k] });
  const undo = () => {
    const prev = history.at(-1);
    if (!prev) return;
    last.current = undefined;
    setHistory(history.slice(0, -1));
    setLook(prev);
  };
  const allFixed = [...PART_KEYS, ...COLOR_KEYS].every((k) => look.fixed.includes(k));

  const lock = (k: LookKey, label: string): ReactNode => (
    <LockButton on={look.fixed.includes(k)} label={label} onClick={() => toggle(k)} />
  );

  /** 色の見本の行。short は、項目の色が1つだけで見出しから何の色か分かるとき */
  const colorRow = (k: ColorKey, short: boolean) => {
    const now = look.parts[k];
    const label = COLOR_LABEL[k];
    const known = COLORS[k].some(([, c]) => c === now);
    return (
      <div key={k} className="lp-color">
        <span className="lp-label">{short ? "色" : label}</span>
        {/* biome-ignore lint/a11y/useSemanticElements: 色見本のボタンの並び */}
        <div className="sws" role="group" aria-label={label}>
          {COLORS[k].map(([n, c]) => (
            <button
              key={n}
              type="button"
              className={now === c ? "sw-c on" : "sw-c"}
              style={{ backgroundColor: c }}
              title={n}
              aria-label={`${label} ${n}`}
              aria-pressed={now === c}
              onClick={() => set(k, c)}
            />
          ))}
          <label className={known ? "lp-free" : "lp-free on"}>
            <input
              type="color"
              value={now}
              aria-label={`${label}を自由に選ぶ`}
              onChange={(e) => set(k, e.target.value, k)}
            />
            自由に選ぶ
          </label>
        </div>
        {lock(k, label)}
      </div>
    );
  };

  const section = ({ part, crop, colors }: Section) => {
    const why = blocked(look.parts, part);
    const now = part && look.parts[part];
    const options: string[] = part ? [...PARTS[part]] : [];
    // 前の版で付いた、いまは選べないパーツも、使っている間は並べる
    if (now && !options.includes(now)) options.push(now);
    return (
      <section key={part ?? colors?.join()} className="lp-section">
        {part && (
          <div className="lp-head">
            <h3>{PART_LABEL[part]}</h3>
            {!why && <span className="lp-now">{now}</span>}
            {lock(part, PART_LABEL[part])}
          </div>
        )}
        {!why && colors?.map((k) => colorRow(k, Boolean(part) && colors.length === 1))}
        {why && <p className="lp-why">{why}</p>}
        {part && crop && !why && (
          // biome-ignore lint/a11y/useSemanticElements: パーツの絵のボタンの並び
          <div className="lp-grid" role="group" aria-label={PART_LABEL[part]}>
            {options.map((v) => (
              <button
                key={v}
                type="button"
                className={now === v ? "lp-part on" : "lp-part"}
                aria-pressed={now === v}
                onClick={() => set(part, v)}
              >
                <PartThumb parts={withPart(look.parts, part, v, look.fixed)} part={part} crop={crop} />
                <span>{v}</span>
              </button>
            ))}
          </div>
        )}
      </section>
    );
  };

  return (
    <Sheet
      title="見た目を選ぶ"
      sub={name || undefined}
      onClose={onCancel}
      onBack={onCancel}
      wide
      className="look-sheet"
      footer={
        <>
          <Notice text={error} onRetry={onRetry} />
          <button type="button" className="btn" onClick={onCancel}>
            キャンセル
          </button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => onDone(look)}>
            この見た目にする
          </button>
        </>
      }
    >
      <aside className="lp-view" aria-label="できあがり">
        <Figure look={look} position={position} big label="できあがりの見た目" />
        <div className="lp-sizes">
          {[40, 32, 24].map((n) => (
            <Avatar key={n} look={look} position={position} size={n} />
          ))}
          <span>Messageでの大きさ</span>
        </div>
        <div className="lp-acts">
          <GenderButtons value={look.gender} onChange={(gender) => setLook({ ...look, gender })} />
          <button type="button" className="btn" disabled={allFixed} onClick={() => change(remake(look, look.gender))}>
            <Icon name="refresh" />
            おまかせで作る
          </button>
          <button type="button" className="btn" disabled={history.length === 0} onClick={undo}>
            <Icon name="undo" />
            1つ戻す
          </button>
        </div>
        <p className="lkhelp">
          自分で選んだ項目は固定され、「おまかせで作る」を押しても変わりません。性別は「おまかせで作る」で出やすいパーツを変えるだけで、どのパーツも選べます。
        </p>
      </aside>
      <div className="lp-parts">
        {/* biome-ignore lint/a11y/useSemanticElements: 切り替えボタンの並び */}
        <div className="seg lp-tabs" role="group" aria-label="パーツの種類">
          {TABS.map((t, i) => (
            <button
              key={t.name}
              type="button"
              className={tab === i ? "active" : ""}
              aria-pressed={tab === i}
              onClick={() => {
                setTab(i);
                scroll.current?.scrollTo(0, 0);
                // スマホでは画面全体が流れる
                scroll.current?.closest(".scrim")?.scrollTo(0, 0);
              }}
            >
              {t.name}
            </button>
          ))}
        </div>
        <div className="lp-scroll" ref={scroll}>
          {TABS[tab]?.sections.map(section)}
        </div>
      </div>
    </Sheet>
  );
}
