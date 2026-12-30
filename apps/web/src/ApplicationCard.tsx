import { type ApplicationData, applicationType, type DecisionInput } from "@aidc/shared";
import { ActionButtons, ActionPlace, useNeedText } from "./ui.tsx";

// この Mac への導入の依頼（Q118）。前の版の置き場の追加の申請（v0.108 で除いた）は、記録として内容だけを示す。
// 外部サービスの閲覧の申請（同じく除いた）は RequestCard が描く

/** 申請の内容 */
export function ToolApplicationFields({ a }: { a: ApplicationData }) {
  if (applicationType(a) === "install")
    return (
      <dl className="ask-fields">
        <dt>入れるもの</dt>
        <dd>{a.service}</dd>
        <dt>理由</dt>
        <dd>{a.purpose}</dd>
        <dt>入れ方</dt>
        <dd className="pre">{a.install?.how}</dd>
        <dt>確認するコマンド</dt>
        <dd className="mono">{a.install?.command}</dd>
        {a.approvedScope && (
          <>
            <dt>結果</dt>
            <dd>{a.approvedScope}</dd>
          </>
        )}
      </dl>
    );
  return (
    <dl className="ask-fields">
      <dt>足す置き場</dt>
      <dd>{a.language ? a.service : "ライブラリが部品を取りにいく場所"}</dd>
      <dt>場所</dt>
      <dd className="mono">{a.domains.join("、")}</dd>
      <dt>理由</dt>
      <dd>{a.purpose}</dd>
      {a.approvedScope && (
        <>
          <dt>結果</dt>
          <dd>{a.approvedScope}</dd>
        </>
      )}
    </dl>
  );
}

/** 対応のボタン：導入は「入れた」（AIDC が確かめる）。置き場の追加（除いた申請）には対応できない */
export function ToolApplicationActions({
  a,
  busy,
  comment,
  setComment,
  decide,
  slot,
}: {
  a: ApplicationData;
  busy: boolean;
  comment: string;
  setComment(v: string): void;
  decide(input: Omit<DecisionInput, "version">): Promise<void>;
  slot?: HTMLElement | null;
}) {
  const back = useNeedText(comment, "直してほしい点を、コメントに書いてください。");
  if (applicationType(a) !== "install")
    return (
      <p className="ask-body">
        置き場の追加の申請は、AIDC
        の更新で除きました。サンドボックス「作業フォルダだけ」での通信は、社員が許可するドメインの追加をしたときの確認で許します。
      </p>
    );
  return (
    <>
      <p className="ask-body">
        AIDC と社員は、この Mac に何も入れません。あなたが入れてから「入れた」を押すと、AIDC
        が確認して、作業を続きから進めます。
      </p>
      <ActionPlace slot={slot}>
        <textarea
          ref={back.ref}
          className="ask-input"
          aria-label="コメント（差し戻すときは理由）"
          placeholder="コメント（差し戻すときは理由を書きます）"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
        />
        {back.note}
        <ActionButtons slot={slot}>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => void decide({ decision: "approve", comment })}
          >
            {busy ? "確認中…" : "入れた"}
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={back.press(() => decide({ decision: "return", comment }))}
          >
            差し戻し
          </button>
        </ActionButtons>
      </ActionPlace>
    </>
  );
}
