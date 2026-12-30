import type { ProjectSummary } from "@aidc/shared";
import { useState } from "react";
import { ApiError, call, errorText } from "./api.ts";
import { Notice } from "./ui.tsx";

type Target = Pick<
  ProjectSummary,
  "id" | "title" | "status" | "phase" | "paused" | "cancelling" | "version" | "recurring"
>;

/** 回が進行中か */
const inRound = (p: Target) => p.phase !== null && p.phase !== "completed" && p.phase !== "cancelled";

/** 進行中のプロジェクトを中断・再開・中止できるか。定期プロジェクトは回の合間（待機中を含む）でもできる */
export const controllable = (p: Target | undefined): p is Target =>
  Boolean(p && p.status === "requested" && !p.cancelling && (Boolean(p.recurring) || inRound(p)));

/**
 * プロジェクトの中断・再開・中止のボタン。プロジェクトの詳細に置く（要件 Q080。v0.128 で Message の部屋から外した）。
 * 中止は元に戻せないため、確認してから行う。誤って押さないよう、中止は小さくして中断から離して置く
 */
export function ProjectControls({ project, onDone }: { project: Target; onDone?: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const send = async (action: "pause" | "resume" | "cancel") => {
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", `/api/projects/${project.id}/${action}`, {
        version: project.version,
        ...(action === "cancel" && { reason }),
      });
      setConfirm(false);
      setReason("");
      onDone?.();
    } catch (e) {
      setError(errorText(e));
      if (e instanceof ApiError && e.stale) onDone?.();
    } finally {
      setBusy(false);
    }
  };

  if (!controllable(project)) return null;
  if (confirm) {
    return (
      <div className="controls confirm">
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
        <div className="btns">
          <button
            type="button"
            className="btn"
            aria-label="戻る（中止しない）"
            disabled={busy}
            onClick={() => setConfirm(false)}
          >
            戻る
          </button>
          <button type="button" className="btn danger" disabled={busy} onClick={() => void send("cancel")}>
            中止する
          </button>
        </div>
        <Notice text={error} />
      </div>
    );
  }
  return (
    <div className="controls">
      {project.paused ? (
        <button type="button" className="btn" disabled={busy} onClick={() => void send("resume")}>
          再開
        </button>
      ) : (
        <button type="button" className="btn" disabled={busy} onClick={() => void send("pause")}>
          中断
        </button>
      )}
      <button type="button" className="btn sm danger quiet ctl-cancel" disabled={busy} onClick={() => setConfirm(true)}>
        中止
      </button>
      <Notice text={error} />
    </div>
  );
}
