import type { Employee, Message, Org, ProjectSummary } from "@aidc/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { Avatar } from "./Avatar.tsx";
import { call, errorText, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { isOpen, MESSAGE_KIND, POSITION, personName, projectState, when } from "./labels.ts";
import { ProjectControls } from "./ProjectControls.tsx";
import { RequestCard } from "./RequestCard.tsx";
import { Icon, Mentions, Notice } from "./ui.tsx";

export type MessageTarget = { departmentId: string } | { inbox: true; requestId?: string };

/** Message：部署の部屋と受信箱。CEOへの依頼には、ここから承認・差し戻しで応える */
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
          <div className="nav-label">部署の部屋</div>
          {departments.map((d) => {
            const on = !inInbox && target.departmentId === d.id;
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
            const on = !inInbox && target.departmentId === d.id;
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
          {inInbox ? <Inbox focusId={target.requestId} /> : <Room departmentId={target.departmentId} />}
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
      {!dept?.dissolved && <Composer departmentId={departmentId} messages={messages.data ?? []} />}
    </>
  );
}

/** 送信者のアイコン（役職の背景色） */
function Sender({ org, id }: { org?: Org; id: string }) {
  const e = org?.employees.find((x) => x.id === id);
  return (
    <div className="av">
      <Avatar look={e?.appearance ?? null} position={e?.position ?? "member"} size={32} dimmed={e?.dismissed} />
    </div>
  );
}

/** 送信者のIDと、メンバーは役割、それ以外は役職。解雇済みの社員は「解雇済み」 */
function SenderLabel({ org, id }: { org?: Org; id: string }) {
  const e = org?.employees.find((x) => x.id === id);
  if (!e) return null;
  return (
    <>
      <span className="handle">@{e.handle}</span>
      <span>{roleLabel(e)}</span>
    </>
  );
}

const roleLabel = (e: Employee) =>
  e.dismissed ? "解雇済み" : e.position === "member" ? e.roleName : POSITION[e.position];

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

function Composer({ departmentId, messages }: { departmentId: string; messages: Message[] }) {
  const { org } = useApp();
  const [body, setBody] = useState("");
  const ta = useRef<HTMLTextAreaElement>(null);
  const [mention, setMention] = useState<{ start: number; items: Employee[]; sel: number }>();
  const dept = org?.departments.find((d) => d.id === departmentId);
  const boss = org?.employees.find((e) => e.id === dept?.managerId);

  // 「@」の後の入力で、部屋にいる人を候補に出す（ID・名前・役割で絞り込む）
  const update = (value: string, caret: number) => {
    const m = value.slice(0, caret).match(/(^|\s)@([^\s@]*)$/);
    if (!m) return setMention(undefined);
    const q = (m[2] ?? "").toLowerCase();
    const items = roomPeople(org, departmentId, messages)
      .filter(
        (e) =>
          !q || e.handle.startsWith(q) || e.name.toLowerCase().includes(q) || roleLabel(e).toLowerCase().includes(q),
      )
      .slice(0, 6);
    if (!items.length) return setMention(undefined);
    setMention((prev) => {
      const keep = prev ? items.findIndex((x) => x.id === prev.items[prev.sel]?.id) : -1;
      return { start: caret - q.length - 1, items, sel: Math.max(0, keep) };
    });
  };
  const pick = (i: number) => {
    const el = ta.current;
    const x = mention?.items[i];
    if (!el || !mention || !x) return;
    const caret = el.selectionStart;
    const next = `${body.slice(0, mention.start)}@${x.handle} ${body.slice(caret)}`;
    const pos = mention.start + x.handle.length + 2;
    setBody(next);
    setMention(undefined);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const send = async () => {
    if (!body.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await call("POST", `/api/rooms/${departmentId}/messages`, { body });
      setBody("");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="composer">
      {mention && (
        <div className="mention-pop" role="listbox" id="mention-pop" aria-label="メンションの候補">
          <div className="mp-head">{dept?.name}の部屋にいる人</div>
          {mention.items.map((e, i) => (
            <button
              key={e.id}
              type="button"
              role="option"
              aria-selected={i === mention.sel}
              className={i === mention.sel ? "mp-item sel" : "mp-item"}
              tabIndex={-1}
              onMouseDown={(ev) => {
                ev.preventDefault();
                pick(i);
              }}
            >
              <Avatar look={e.appearance} position={e.position} />
              <b>{e.name}</b>
              <span className="handle">@{e.handle}</span>
              <span className="mp-role">{roleLabel(e)}</span>
            </button>
          ))}
        </div>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          ref={ta}
          aria-label="メッセージ"
          aria-autocomplete="list"
          aria-controls={mention ? "mention-pop" : undefined}
          aria-expanded={Boolean(mention)}
          role="combobox"
          placeholder={
            boss ? `@${boss.handle} へ送る（${dept?.name}の部長）` : "部長への指示や質問を書きます（@ID でメンション）"
          }
          value={body}
          onChange={(e) => {
            setBody(e.target.value);
            update(e.target.value, e.target.selectionStart);
          }}
          onBlur={() => setMention(undefined)}
          onKeyDown={(e) => {
            if (mention) {
              const n = mention.items.length;
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setMention({ ...mention, sel: (mention.sel + (e.key === "ArrowDown" ? 1 : n - 1)) % n });
                return;
              }
              if ((e.key === "Enter" && !e.metaKey && !e.ctrlKey) || e.key === "Tab") {
                e.preventDefault();
                pick(mention.sel);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setMention(undefined);
                return;
              }
            }
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button type="submit" className="btn primary" disabled={busy || !body.trim()}>
          送信
        </button>
      </form>
      <div className="hint">
        メンバーへの指示は部長を経由します。「@」で部屋にいる人の候補が出ます（Command + Enter でも送信できます）
      </div>
      <Notice text={error} />
    </div>
  );
}
