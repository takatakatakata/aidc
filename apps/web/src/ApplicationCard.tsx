import { type ApplicationData, applicationType, type DecisionInput, isOpenHost } from "@aidc/shared";

// この Mac への導入と、ライブラリの置き場の追加の申請（Q118）。外部サービスの閲覧の申請は RequestCard が描く

/** 申請の内容 */
export function ToolApplicationFields({ a }: { a: ApplicationData }) {
  const open = a.domains.filter(isOpenHost);
  if (applicationType(a) === "install")
    return (
      <dl className="ask-fields">
        <dt>入れるもの</dt>
        <dd>{a.service}</dd>
        <dt>理由</dt>
        <dd>{a.purpose}</dd>
        <dt>入れ方</dt>
        <dd className="pre">{a.install?.how}</dd>
        <dt>確かめるコマンド</dt>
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
      <dt>通信の範囲</dt>
      <dd>
        ライブラリの取得とコマンド実行を持つすべての社員のコマンドが、この場所と通信できるようになります。読むだけでなく、送ることもできます。
        {open.length > 0 && `${open.join("、")} は、だれでもファイルを置ける場所です。`}
      </dd>
      {a.approvedScope && (
        <>
          <dt>結果</dt>
          <dd>{a.approvedScope}</dd>
        </>
      )}
    </dl>
  );
}

/** 対応のボタン：導入は「入れた」（AIDC が確かめる）、置き場は「置き場に足す」（PC でだけ） */
export function ToolApplicationActions({
  a,
  busy,
  comment,
  setComment,
  decide,
}: {
  a: ApplicationData;
  busy: boolean;
  comment: string;
  setComment(v: string): void;
  decide(input: Omit<DecisionInput, "version">): Promise<void>;
}) {
  const install = applicationType(a) === "install";
  // 通信できる範囲を広げる操作は PC でだけ行う（Q114）
  const remote = !window.aidc?.pickFolder;
  return (
    <>
      <p className="ask-body">
        {install
          ? "AIDC と社員は、この Mac に何も入れません。あなたが入れてから「入れた」を押すと、AIDC が確かめて、作業を続きから進めます。"
          : remote
            ? "通信できる範囲を広げる操作のため、承認はPCで行います。差し戻しはここからできます。"
            : "足した置き場は、設定 › アクセス権限でいつでも外せます。"}
      </p>
      <textarea
        className="ask-input"
        aria-label="コメント（差し戻すときは理由）"
        placeholder="コメント（差し戻すときは理由を書きます）"
        value={comment}
        onChange={(e) => setComment(e.target.value)}
      />
      <div className="btns">
        {(install || !remote) && (
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => void decide({ decision: "approve", comment })}
          >
            {install ? (busy ? "確かめています…" : "入れた") : "置き場に足す"}
          </button>
        )}
        <button
          type="button"
          className="btn"
          disabled={busy || !comment.trim()}
          onClick={() => void decide({ decision: "return", comment })}
        >
          差し戻す
        </button>
      </div>
    </>
  );
}
