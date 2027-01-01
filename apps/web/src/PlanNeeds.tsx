import {
  applicationType,
  NEED_ANSWER_LABEL,
  type NeedAnswer,
  type PlanShortage,
  type ProjectDetail,
  stepList,
} from "@aidc/shared";
import { useApp } from "./context.tsx";
import { personName } from "./labels.ts";
import { MessageText } from "./Markdown.tsx";
import { isPhone } from "./phone.ts";
import { RadioList } from "./ui.tsx";

// 計画書の確認に出す、足りない権限と、CEOの準備（要件 Q138）

const blocked = (s: PlanShortage, a: NeedAnswer) => isPhone() && s.pcOnly.includes(a);

/** 初めの選択。スマホで選べないものは選ばずにおく */
export const firstAnswer = (s: PlanShortage): NeedAnswer | undefined => {
  const first = s.options[0];
  return first && !blocked(s, first) ? first : undefined;
};

/** 足りない権限：1件ごとに、だれが・どのステップで・何に使うかを示し、許し方を選ぶ */
export function PlanShortages({
  list,
  answers,
  onChange,
}: {
  list: PlanShortage[];
  answers: Record<string, NeedAnswer>;
  onChange(key: string, a: NeedAnswer): void;
}) {
  const { org } = useApp();
  return (
    <div className="section">
      <h3>足りない権限</h3>
      <p className="muted small">
        この計画に要り、担当がまだ使えないものです。承認すると、選んだとおりに付与して作業を始めます。
      </p>
      <ul className="need-list">
        {list.map((s) => {
          const who = s.employeeIds.map((id) => personName(org, id)).join("、");
          const title =
            s.kind === "command"
              ? `コマンド ${s.label}`
              : `${who} に${s.label.includes("「") ? ` ${s.label}` : `「${s.label}」`}`;
          const differs = s.recommend && s.recommend !== s.options[0];
          return (
            <li key={s.key} className="need-item">
              <div className="need-head">
                <b>
                  {s.kind === "command" ? (
                    <>
                      コマンド <code>{s.label}</code>
                    </>
                  ) : (
                    title
                  )}
                </b>
                <span className="muted">
                  {stepList(s.steps)}
                  {s.kind === "command" && `・${who}`}
                </span>
              </div>
              {s.why.map((w) => (
                <p key={w}>{w}</p>
              ))}
              {s.notes.map((n) => (
                <p key={n} className="muted small">
                  {n}
                </p>
              ))}
              {differs && s.recommend && (
                <p className="muted small">
                  部長の勧め：{NEED_ANSWER_LABEL[s.recommend]}
                  {s.recommendWhy && `（${s.recommendWhy.replace(/。$/, "")}）`}
                </p>
              )}
              <RadioList
                label={`${title}の許し方`}
                options={s.options.map((o) => ({
                  value: o,
                  label: blocked(s, o) ? `${NEED_ANSWER_LABEL[o]}（PC で選べます）` : NEED_ANSWER_LABEL[o],
                  disabled: blocked(s, o),
                }))}
                value={answers[s.key] ?? ""}
                onChange={(a) => onChange(s.key, a)}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** ログイン・契約・この Mac への導入など、CEOの準備が要るもの（受信箱の依頼で答える） */
export function PlanPreparations({ project }: { project: ProjectDetail }) {
  const { inbox } = useApp();
  const list = (inbox ?? []).filter(
    (r) =>
      r.projectId === project.id &&
      r.status === "open" &&
      r.application &&
      ["install", "prepare"].includes(applicationType(r.application)),
  );
  if (!list.length) return null;
  return (
    <div className="section">
      <h3>あなたの準備が要るもの</h3>
      <p className="muted small">
        済んだら、受信箱に届いている依頼で「済ませた」か「入れた」を押すと、部長に伝わります。
      </p>
      <ul className="need-list">
        {list.map((r) => {
          const a = r.application;
          return (
            a && (
              <li key={r.id} className="need-item">
                <div className="need-head">
                  <b>{a.service}</b>
                </div>
                <p>{a.purpose}</p>
                <MessageText text={a.prepare?.how ?? a.install?.how ?? ""} />
              </li>
            )
          );
        })}
      </ul>
    </div>
  );
}
