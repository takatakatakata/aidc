import type { RuleOffer } from "@aidc/shared";
import { useId, useState } from "react";

/** 権限プロンプトに答えながら、許可ルールに足す（要件 Q135 (7)）。形と効く範囲を選び、足すルールをその場に示す */

type Part = RuleOffer["parts"][number];
type Pick = { form: "wide" | "exact" | "skip"; text?: string };
export interface RuleDraft {
  to: "project" | "employee";
  picks: Record<string, Pick>;
}

/** 初めの選択。取り消せない操作は、このコマンドだけにする */
export const firstDraft = (o: RuleOffer | null): RuleDraft => ({
  to: "project",
  picks: Object.fromEntries(
    (o?.parts ?? []).map((p): [string, Pick] => [p.command, { form: p.wide && !p.irreversible ? "wide" : "exact" }]),
  ),
});

const patternOf = (p: Part, d: RuleDraft): string | null => {
  const k = d.picks[p.command] ?? { form: "exact" };
  if (k.form === "skip") return null;
  return k.text ?? (k.form === "wide" && p.wide ? p.wide : p.command);
};

/** 送る形。1つも選んでいない・空の文字があるときは undefined */
export function draftRules(o: RuleOffer, d: RuleDraft) {
  const rules = o.parts.flatMap((p) => {
    const pattern = patternOf(p, d);
    return pattern === null ? [] : [{ command: p.command, pattern: pattern.trim() }];
  });
  return rules.length && rules.every((r) => r.pattern) ? rules : undefined;
}

const WHY: Record<Part["why"], string> = {
  "": "",
  runs: "。中で何でも実行できるコマンドのため、広い形は選べません",
  deletes: "。消す操作のため、広い形は選べません",
};

export function RuleAdd({
  offer,
  who,
  draft,
  onChange,
}: {
  offer: RuleOffer;
  who: string;
  draft: RuleDraft;
  onChange(d: RuleDraft): void;
}) {
  const id = useId();
  const [editing, setEditing] = useState<string>();
  const many = offer.parts.length > 1;
  const pick = (p: Part, k: Pick) => onChange({ ...draft, picks: { ...draft.picks, [p.command]: k } });
  const chosen = draftRules(offer, draft) ?? [];
  return (
    <div className="op-add">
      {many && (
        <p className="from">
          つないだコマンドは、1つずつ追加します。{offer.outside && "追加しない部分があると、次も確認が届きます。"}
        </p>
      )}
      {offer.parts.map((p, i) => {
        const k = draft.picks[p.command] ?? { form: "exact" };
        const radio = (form: Pick["form"], title: React.ReactNode, note: string) => (
          <label>
            <input
              type="radio"
              name={`${id}-form-${i}`}
              checked={k.form === form}
              onChange={() => {
                setEditing(undefined);
                pick(p, { form });
              }}
            />
            <span>
              {title}
              {note && <span className="sub">{note}</span>}
            </span>
          </label>
        );
        return (
          <fieldset key={p.command}>
            <legend>{many ? `許可する形（${i + 1}つ目）` : "許可する形"}</legend>
            {p.wide && radio("wide", <code>{p.wide}</code>, `「${p.wide.replace(/ \*$/, "")}」で始まるコマンドすべて`)}
            {radio(
              "exact",
              <code>{p.command}</code>,
              p.command.includes("*")
                ? "このコマンド。「*」のところは、何が入っても通ります"
                : `このコマンドだけ${WHY[p.why]}`,
            )}
            {k.form !== "skip" &&
              !p.why &&
              (editing === p.command || k.text !== undefined ? (
                <>
                  <label className="pat-l" htmlFor={`${id}-pat-${i}`}>
                    直した形（* は「ここから先は何でも」）
                  </label>
                  <input
                    type="text"
                    className="pat"
                    id={`${id}-pat-${i}`}
                    value={patternOf(p, draft) ?? ""}
                    maxLength={500}
                    spellCheck={false}
                    autoCapitalize="off"
                    onChange={(e) => pick(p, { ...k, text: e.target.value })}
                  />
                </>
              ) : (
                <button type="button" className="link small" onClick={() => setEditing(p.command)}>
                  文字を直す
                </button>
              ))}
            {many && radio("skip", "追加しない", "")}
          </fieldset>
        );
      })}
      <fieldset>
        <legend>効く範囲</legend>
        <label>
          <input
            type="radio"
            name={`${id}-to`}
            checked={draft.to === "project" || offer.outside}
            onChange={() => onChange({ ...draft, to: "project" })}
          />
          <span>このプロジェクトの社員全員</span>
        </label>
        <label className={offer.outside ? "off" : ""}>
          <input
            type="radio"
            name={`${id}-to`}
            checked={draft.to === "employee" && !offer.outside}
            disabled={offer.outside}
            onChange={() => onChange({ ...draft, to: "employee" })}
          />
          <span>
            {who}だけ（ほかのプロジェクトでも）
            {offer.outside && (
              <span className="sub">サンドボックスの外で動くコマンドは、社員ごとには決められません</span>
            )}
          </span>
        </label>
      </fieldset>
      {chosen.length > 0 && (
        <p className="from">
          追加するルール：
          {chosen.map((r, i) => (
            <span key={r.command}>
              {i > 0 && "、"}
              <code>{r.pattern}</code>
            </span>
          ))}{" "}
          を「許可」{offer.outside && "、サンドボックスの外で動かす"}。許可ルールの一覧から、いつでも外せます。
        </p>
      )}
      {offer.parts.some((p) => p.irreversible && draft.picks[p.command]?.form !== "skip") && (
        <p className="op-warn">公開・送信・削除は、取り消せないことがあります。次から確認は届きません。</p>
      )}
    </div>
  );
}
