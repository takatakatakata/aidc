import type { AdvisorThread, Employee, Message, Org, ProjectSummary } from "@aidc/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { AdvisorRoom } from "./Advisor.tsx";
import { call, useLive } from "./api.ts";
import { Composer, Sender, SenderLabel } from "./Chat.tsx";
import { type MessageTarget, useApp } from "./context.tsx";
import { isOpen, MESSAGE_KIND, personName, projectState, when } from "./labels.ts";
import { ProjectControls } from "./ProjectControls.tsx";
import { RequestCard } from "./RequestCard.tsx";
import { Icon, Mentions, Notice } from "./ui.tsx";

export type { MessageTarget };

/** Message：受信箱、相談役の部屋、部署の部屋。CEOへの依頼には、ここから承認・差し戻しで応える */
export function MessagePanel({
  target,
  onTarget,
  onClose,
}: {
  target: MessageTarget;
  onTarget(t: MessageTarget): void;
  onClose(): void;
}) {
  const { org, inbox } = useApp();
  const openCount = (inbox ?? []).filter(isOpen).length;
  const departments = (org?.departments ?? []).filter((d) => !d.dissolved);
  const dissolved = (org?.departments ?? []).filter((d) => d.dissolved);
  const inInbox = "inbox" in target;
  const inAdvisor = "advisor" in target;
  const roomId = "departmentId" in target ? target.departmentId : undefined;
  const advThreads = useLive<AdvisorThread[]>("/api/advisor/threads", ["advisor"]);
  const proposals = (advThreads.data ?? []).reduce((n, t) => n + t.openProposals, 0);

  return (
    <section className="msg" aria-label="Message">
      <div className="msg-top">
        <b>Message</b>
        <button type="button" className="tool" onClick={onClose} aria-label="Message を閉じる">
          <Icon name="close" />
        </button>
      </div>
      <div className="msg-inner">
        <nav className="msg-nav" aria-label="部屋">
          <button
            type="button"
            className={inInbox ? "nav-item active" : "nav-item"}
            aria-current={inInbox ? "page" : undefined}
            onClick={() => onTarget({ inbox: true })}
          >
            <span>受信箱</span>
            {openCount > 0 && <span className="count">{openCount}</span>}
          </button>
          <button
            type="button"
            className={inAdvisor ? "nav-item active" : "nav-item"}
            aria-current={inAdvisor ? "page" : undefined}
            onClick={() => onTarget({ advisor: true })}
          >
            <span>相談役</span>
            {proposals > 0 && (
              <span className="count" title="確認待ちの操作の案">
                {proposals}
              </span>
            )}
          </button>
          <div className="nav-label">部署の部屋</div>
          {departments.map((d) => {
            const on = roomId === d.id;
            return (
              <button
                key={d.id}
                type="button"
                className={on ? "nav-item active" : "nav-item"}
                aria-current={on ? "page" : undefined}
                onClick={() => onTarget({ departmentId: d.id })}
              >
                <span>{d.name}</span>
              </button>
            );
          })}
          {dissolved.length > 0 && <div className="nav-label">解体した部署</div>}
          {dissolved.map((d) => {
            const on = roomId === d.id;
            return (
              <button
                key={d.id}
                type="button"
                className={on ? "nav-item active gone" : "nav-item gone"}
                aria-current={on ? "page" : undefined}
                onClick={() => onTarget({ departmentId: d.id })}
              >
                <span>{d.name}</span>
              </button>
            );
          })}
        </nav>
        <div className="msg-body">
          {"inbox" in target && <Inbox focusId={target.requestId} />}
          {"advisor" in target && (
            <AdvisorRoom threadId={target.threadId} onThread={(threadId) => onTarget({ advisor: true, threadId })} />
          )}
          {"departmentId" in target && <Room departmentId={target.departmentId} />}
        </div>
      </div>
    </section>
  );
}

function Inbox({ focusId }: { focusId?: string }) {
  const { inbox } = useApp();
  const [all, setAll] = useState(false);
  const list = (inbox ?? []).filter((r) => all || isOpen(r) || r.id === focusId);
  return (
    <>
      <div className="room-head">
        <h2>受信箱</h2>
        <p>部長からCEOへの依頼（計画書の確認・承認・質問・報告）</p>
        <div className="threads">
          <button
            type="button"
            className={all ? "thread" : "thread active"}
            aria-pressed={!all}
            onClick={() => setAll(false)}
          >
            対応待ち
          </button>
          <button
            type="button"
            className={all ? "thread active" : "thread"}
            aria-pressed={all}
            onClick={() => setAll(true)}
          >
            すべて
          </button>
        </div>
      </div>
      <div className="timeline inbox-list">
        {list.length === 0 && <p className="empty">対応待ちの依頼はありません。</p>}
        {list.map((r) => (
          <div key={r.id} className={r.id === focusId ? "inbox-entry focus" : "inbox-entry"}>
            <RequestCard request={r} />
          </div>
        ))}
      </div>
    </>
  );
}

function Room({ departmentId }: { departmentId: string }) {
  const { org, inbox, nav } = useApp();
  const messages = useLive<Message[]>(`/api/rooms/${departmentId}/messages`, ["messages", "inbox"]);
  const projects = useLive<ProjectSummary[]>("/api/projects", ["projects"]);
  const dept = org?.departments.find((d) => d.id === departmentId);
  const project = projects.data?.find((p) => p.id === dept?.activeProjectId);
  const handles = useMemo(() => new Set((org?.employees ?? []).map((e) => e.handle)), [org]);
  const ceoHandle = org?.employees.find((e) => e.id === org.company.ceoId)?.handle;
  const boss = org?.employees.find((e) => e.id === dept?.managerId);
  const working = (org?.employees ?? []).filter((e) => e.departmentId === departmentId && e.state === "作業中");
  const end = useRef<HTMLDivElement>(null);
  const count = messages.data?.length ?? 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 新しいメッセージが来たら下まで送る
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [count]);

  return (
    <>
      <div className="room-head">
        <h2>
          {dept?.name ?? "部署"}
          {dept?.dissolved && <span className="gone-tag">解体済み</span>}
        </h2>
        <p>{dept?.domain}</p>
        {dept?.dissolved ? (
          <p className="gone-note">
            {dept.dissolvedAt ? `${when(dept.dissolvedAt)}に解体しました。` : "解体した部署です。"}
            やり取りは読み取り専用で残しています。
          </p>
        ) : (
          <div className="room-stats">
            {project ? (
              <>
                <span>
                  プロジェクト{" "}
                  <button type="button" className="link" onClick={() => nav.open({ kind: "project", id: project.id })}>
                    {project.title}
                  </button>
                </span>
                <span>
                  段階 <strong>{projectState(project)}</strong>
                </span>
                {project.stepsTotal > 0 && (
                  <span>
                    ステップ{" "}
                    <strong>
                      {project.stepsDone} / {project.stepsTotal}
                    </strong>
                  </span>
                )}
              </>
            ) : (
              <span>進行中のプロジェクトはありません</span>
            )}
          </div>
        )}
        {project && !dept?.dissolved && <ProjectControls project={project} onDone={() => void projects.reload()} />}
      </div>
      <div className="timeline" aria-live="polite">
        <Notice text={messages.error} />
        {messages.data && messages.data.length === 0 && (
          <p className="empty">メッセージはありません。プロジェクトが完了すると、部屋のメッセージは整理されます。</p>
        )}
        {messages.data?.map((m) =>
          m.kind === "system" ? (
            <div key={m.id} className="sys">
              {m.body}
            </div>
          ) : (
            <article key={m.id} className="m">
              <Sender org={org} id={m.senderId} />
              <div>
                <div className="m-head">
                  <b>{personName(org, m.senderId)}</b>
                  <SenderLabel org={org} id={m.senderId} />
                  {MESSAGE_KIND[m.kind] && (
                    <span className={m.kind === "decision" || m.kind === "ceo_request" ? "kind ceo" : "kind"}>
                      {MESSAGE_KIND[m.kind]}
                    </span>
                  )}
                  <span>{when(m.createdAt)}</span>
                </div>
                <div className="m-text">
                  <Mentions text={m.body} handles={handles} me={ceoHandle} />
                </div>
                {m.kind === "ceo_request" &&
                  m.requestId &&
                  (() => {
                    const r = inbox?.find((x) => x.id === m.requestId);
                    return r ? <RequestCard request={r} compact /> : null;
                  })()}
                {m.attachments.map((a) => (
                  <button
                    key={`${a.documentId}-${a.version}`}
                    type="button"
                    className="file"
                    onClick={() => nav.open({ kind: "document", id: a.documentId, version: a.version })}
                  >
                    <Icon name="file" />
                    {a.title}（第{a.version}版）
                  </button>
                ))}
                {m.documentId && (
                  <button
                    type="button"
                    className="file"
                    onClick={() => m.documentId && nav.open({ kind: "document", id: m.documentId })}
                  >
                    <Icon name="file" />
                    資料を開く
                  </button>
                )}
              </div>
            </article>
          ),
        )}
        {working.map((e) => (
          <div key={e.id} className="typing">
            {e.name}が作業中です{e.stateDetail ? `（${e.stateDetail}）` : ""}
          </div>
        ))}
        <div ref={end} />
      </div>
      {!dept?.dissolved && (
        <Composer
          people={roomPeople(org, departmentId, messages.data ?? [])}
          peopleLabel={`${dept?.name ?? ""}の部屋にいる人`}
          placeholder={
            boss ? `@${boss.handle} へ送る（${dept?.name}の部長）` : "部長への指示や質問を書きます（@ID でメンション）"
          }
          hint="メンバーへの指示は部長を経由します。「@」で部屋にいる人の候補が出ます"
          onSend={async (body) => {
            await call("POST", `/api/rooms/${departmentId}/messages`, { body });
          }}
        />
      )}
    </>
  );
}

/** 部屋にいる人（CEOを除く）。部長、最近発言した人、それ以外の順 */
function roomPeople(org: Org | undefined, departmentId: string, messages: Message[]) {
  const dept = org?.departments.find((d) => d.id === departmentId);
  const list = (org?.employees ?? []).filter(
    (e) => e.departmentId === departmentId && !e.dismissed && e.position !== "ceo",
  );
  const recent = [...messages].reverse().map((m) => m.senderId);
  const rank = (e: Employee) => {
    if (e.id === dept?.managerId) return -1;
    const i = recent.indexOf(e.id);
    return i < 0 ? 999 : i;
  };
  return list
    .map((e, i) => ({ e, i }))
    .sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i)
    .map((x) => x.e);
}
