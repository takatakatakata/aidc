import {
  type Appearance,
  AUTO,
  type Gender,
  generateLook,
  LOOK,
  LOOK_KEYS,
  type LookKey,
  type LookSpec,
  lookChoices,
  lookSummary,
  newSeed,
  type Position,
} from "@aidc/shared";
import { useState } from "react";
import { Figure } from "./Avatar.tsx";
import { Icon } from "./ui.tsx";

// 見た目の生成（要件「見た目の生成」）。性別と条件を選んで「生成する」。おまかせの項目は、
// AIの雇用の案に見た目の条件があればそれを使い、なければ乱数で決める。色は選んだ色から少しずらして作る

const COLOR_KEYS = new Set<LookKey>(["hairColor", "eye", "skin"]);

/** 保存された見た目から、CEOが選んだ条件を取り出す（おまかせの項目は「おまかせ」） */
function initialSpec(look: Appearance | null): Required<LookSpec> {
  const spec = { gender: look?.gender ?? "女性" } as Required<LookSpec>;
  for (const [k] of LOOK_KEYS) spec[k] = look?.spec?.[k] ?? AUTO;
  return spec;
}

export function LookEditor({
  value,
  onChange,
  position,
  hints,
}: {
  value: Appearance | null;
  onChange(look: Appearance): void;
  position: Position;
  /** AIが担当業務と人材像から決めた条件（おまかせの項目に使う） */
  hints?: Partial<LookSpec>;
}) {
  const [spec, setSpec] = useState(() => initialSpec(value));
  const set = (k: LookKey, v: string) => setSpec((s) => ({ ...s, [k]: v }));
  const setGender = (g: Gender) =>
    setSpec((s) => {
      const next = { ...s, gender: g };
      for (const k of ["style", "outfit"] as const) if (!lookChoices(k, g).includes(next[k])) next[k] = AUTO;
      return next;
    });

  const generate = () => {
    const merged: LookSpec = { gender: spec.gender };
    for (const [k] of LOOK_KEYS) {
      const mine = spec[k];
      const ai = hints?.gender === undefined || hints.gender === spec.gender ? hints?.[k] : undefined;
      merged[k] = mine !== AUTO ? mine : ai && lookChoices(k, spec.gender).includes(ai) ? ai : undefined;
    }
    onChange(generateLook(merged, newSeed(), spec));
  };

  return (
    <aside className="look-editor" aria-label="見た目">
      <h3 className="pf-h">
        見た目<span className="req">必須</span>
      </h3>
      <Figure look={value} position={position} big label={value ? "生成したドット絵" : undefined} />
      {value && <p className="lksum">{lookSummary(value)}</p>}
      {/* biome-ignore lint/a11y/useSemanticElements: 切り替えボタンの並び（見た目は他の画面の切り替えと同じ） */}
      <div className="seg" role="group" aria-label="性別">
        {LOOK.gender.map((g) => (
          <button
            key={g}
            type="button"
            className={spec.gender === g ? "active" : ""}
            aria-pressed={spec.gender === g}
            onClick={() => setGender(g)}
          >
            {g}
          </button>
        ))}
      </div>
      {LOOK_KEYS.map(([k, label]) =>
        COLOR_KEYS.has(k) ? (
          <div key={k} className="lkrow">
            <span id={`lk-${k}`}>{label}</span>
            {/* biome-ignore lint/a11y/useSemanticElements: 色見本のボタンの並び。行の見出しで名前を付ける */}
            <div className="sws" role="group" aria-labelledby={`lk-${k}`}>
              <button
                type="button"
                className={spec[k] === AUTO ? "sw-any on" : "sw-any"}
                aria-pressed={spec[k] === AUTO}
                onClick={() => set(k, AUTO)}
              >
                おまかせ
              </button>
              {Object.entries(LOOK[k as "hairColor" | "eye" | "skin"]).map(([name, color]) => (
                <button
                  key={name}
                  type="button"
                  className={spec[k] === name ? "sw-c on" : "sw-c"}
                  style={{ background: color }}
                  title={name}
                  aria-label={`${label} ${name}`}
                  aria-pressed={spec[k] === name}
                  onClick={() => set(k, name)}
                />
              ))}
            </div>
          </div>
        ) : (
          <label key={k} className="lkrow">
            <span>{label}</span>
            <select value={spec[k]} onChange={(e) => set(k, e.target.value)}>
              {[AUTO, ...lookChoices(k, spec.gender)].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
        ),
      )}
      <button type="button" className={value ? "btn lkgen" : "btn primary lkgen"} onClick={generate}>
        <Icon name="refresh" />
        {value ? "再生成する" : "生成する"}
      </button>
      <p className="lkhelp">
        性別を選んで「生成する」を押すと、ドット絵を作ります。色は選んだ色をもとに少し変えて作ります。「おまかせ」の項目は、AIが担当業務と人材像から決めます（案がなければ自動で選びます）。
      </p>
    </aside>
  );
}
