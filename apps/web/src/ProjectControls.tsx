import type { ProjectSummary } from "@aidc/shared";
import { useEffect, useRef, useState } from "react";
import { ApiError, call, errorText } from "./api.ts";
import { useKept } from "./kept-text.ts";
import { Notice } from "./ui.tsx";

// プロジェクトの中断・再開・中止（要件 Q080）。プロジェクトの詳細に置く（v0.128 で Message の部屋から外した）。
// 中断・再開は題名の横、中止は「…」の中に置く（v0.131）。中止は元に戻せないため、確認してから行う

type Target = Pick<
  ProjectSummary,
  "id" | "title" | "status" | "phase" | "paused" | "cancelling" | "version" | "recurring"
>;

/** 回が進行中か */
const inRound = (p: Target) => p.phase !== null && p.phase !== "completed" && p.phase !== "cancelled";

/** 進行中のプロジェクトを中断・再開・中止できるか。定期プロジェクトは回の合間（待機中を含む）でもできる */
export const controllable = (p: Target | undefined): p is Target =>
  Boolean(p && p.status === "requested" && !p.cancelling && (Boolean(p.recurring) || inRound(p)));

/** 中断・再開のボタン。断られた理由は onError で画面に渡す（見出しの中には出す場所がないため） */
export function PauseButton({
  project,
  onDone,
  onError,
}: {
  project: Target;
  onDone(): void;
  onError(text: string | undefined): void;
}) {
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    onError(undefined);
    try {
      await call("POST", `/api/projects/${project.id}/${project.paused ? "resume" : "pause"}`, {
        version: project.version,
      });
      onDone();
    } catch (e) {
      onError(errorText(e));
      if (e instanceof ApiError && e.stale) onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="btn" disabled={busy} onClick={() => void send()}>
      {project.paused ? "再開" : "中断"}
    </button>
  );
}

/** 中止の確認 */
export function CancelConfirm({ project, onDone, onClose }: { project: Target; onDone(): void; onClose(): void }) {
  const [reason, setReason] = useKept(`cancel:${project.id}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    back.current?.focus();
  }, []);
  const cancel = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", `/api/projects/${project.id}/cancel`, { version: project.version, reason });
      setReason("");
      onDone();
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
      if (e instanceof ApiError && e.stale) onDone();
    }
  };
  return (
    <section className="ask-first" aria-label="中止の確認">
      <p className="confirm-text">
        「{project.title}」を中止します。
        {inRound(project) &&
          "依頼中の作業を取り消し、CEOへの未対応の依頼を取り下げます。部長が中止時点の実績書を作って資料室に保管し、部屋のメッセージは表示されなくなります。"}
        {project.recurring && "定期実行も止まり、以後の回は始めません。"}
        中止したプロジェクトは再開できません。
      </p>
      <label className="ctl-reason">
        <span>中止の理由（任意。{inRound(project) ? "部長に伝わり、実績書に残ります" : "業務履歴に残ります"}）</span>
        <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <Notice text={error} />
      <div className="btns">
        <button
          type="button"
          className="btn"
          ref={back}
          aria-label="戻る（中止しない）"
          disabled={busy}
          onClick={onClose}
        >
          戻る
        </button>
        <button type="button" className="btn danger" disabled={busy} onClick={() => void cancel()}>
          中止する
        </button>
      </div>
    </section>
  );
}
