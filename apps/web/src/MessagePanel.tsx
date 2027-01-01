import type { Employee, Message, Org, ProjectSummary } from "@aidc/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { AdvisorRoom, threadOf, useThreads } from "./Advisor.tsx";
import { call, useLive } from "./api.ts";
import { Composer, Sender, SenderLabel } from "./Chat.tsx";
import { type MessageTarget, useApp } from "./context.tsx";
import { DocChips } from "./FileBrowser.tsx";
import { isOpen, MESSAGE_KIND, personName, projectState, when } from "./labels.ts";
import { MessageText } from "./Markdown.tsx";
import { CeoNotices } from "./Notices.tsx";
import { isOpenOp, OpConfirmCard } from "./OpConfirmCard.tsx";
import { isPhone } from "./phone.ts";
import { bodyLines, RequestCard } from "./RequestCard.tsx";
import { shownThreads } from "./threads.ts";
import { Clamp, Icon, Notice } from "./ui.tsx";
import { useProjectTitles, useShownOpen } from "./useShown.ts";

export type { MessageTarget };

/** Message：受信箱、相談役の部屋、部署の部屋。CEOへの依頼には、ここから承認・差し戻しで応える */
// オフィスの上に浮かぶ Message の位置と大きさ（しまっても覚えておく）
type Geom = { x: number; y: number; w: number; h: number };
const MIN_W = 320;
const MIN_H = 320;
const DOCK_SPACE = 88;
const DIRS = ["l", "r", "t", "b", "tl", "tr", "bl", "br"] as const;
type Dir = (typeof DIRS)[number] | "move";

function area() {
  return { w: window.innerWidth, h: window.innerHeight };
}
/** 下のツールバーとその上の余白の高さ（折り返して2段になると高くなる） */
function dockSpace() {
  const dock = document.querySelector<HTMLElement>(".dock");
  return dock ? Math.max(DOCK_SPACE, window.innerHeight - dock.getBoundingClientRect().top + 16) : DOCK_SPACE;
}
/** 初めて開くときの大きさ。幅は画面の幅の55%（480まで）にし、狭い画面でもオフィスが見えるようにする */
function initialGeom(): Geom {
  const a = area();
  const w = Math.min(480, Math.max(MIN_W, Math.round(a.w * 0.55)), a.w - 32);
  return { x: a.w - w - 16, y: 16, w, h: a.h - 16 - dockSpace() };
}
/** 画面の中に収める。下端まで伸ばせる（重なったときはツールバーが上に出る） */
function clampGeom(g: Geom): Geom {
  const a = area();
  const w = Math.min(Math.max(g.w, MIN_W), a.w - 16);
  const h = Math.min(Math.max(g.h, MIN_H), a.h - 16);
  return {
    w,
    h,
    x: Math.min(Math.max(g.x, 8), a.w - w - 8),
    y: Math.min(Math.max(g.y, 8), a.h - 8 - h),
  };
}

function usePanelGeom() {
  const [g, setG] = useState<Geom>(() => clampGeom(initialGeom()));
  const [prev, setPrev] = useState<Geom | null>(null);
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    // タブレットで向きを変えたときは、入力欄がツールバーに隠れないよう、ツールバーの上に収め直す
    const onResize = () =>
      setG((x) => {
        const c = clampGeom(x);
        if (!isPhone()) return c;
        const bottom = area().h - dockSpace();
        if (c.y + c.h <= bottom) return c;
        const y = Math.max(8, Math.min(c.y, bottom - MIN_H));
        return { ...c, y, h: Math.max(MIN_H, bottom - y) };
      });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const start = (e: React.PointerEvent, dir: Dir) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const st = { x: e.clientX, y: e.clientY, g };
    setMoving(true);
    setPrev(null);
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - st.x;
      const dy = ev.clientY - st.y;
      const n = { ...st.g };
      if (dir === "move") {
        n.x += dx;
        n.y += dy;
      } else {
        if (dir.includes("r")) n.w = st.g.w + dx;
        if (dir.includes("b")) n.h = st.g.h + dy;
        if (dir.includes("l")) {
          n.w = Math.max(MIN_W, st.g.w - dx);
          n.x = st.g.x + st.g.w - n.w;
        }
        if (dir.includes("t")) {
          n.h = Math.max(MIN_H, st.g.h - dy);
          n.y = st.g.y + st.g.h - n.h;
        }
      }
      setG(clampGeom(n));
    };
    const up = () => {
      setMoving(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  /** 大きくする／元に戻す */
  const toggleMax = () => {
    if (prev) {
      setG(clampGeom(prev));
      setPrev(null);
      return;
    }
    setPrev(g);
    const a = area();
    const w = Math.min(800, a.w - 32);
    setG(clampGeom({ x: a.w - w - 16, y: 16, w, h: a.h - 32 }));
  };
  return { g, start, moving, maxed: prev !== null, toggleMax };
}

/**
 * 画面のキーボード（タブレット）。Message の入力欄を押してキーボードが出たら、見えている範囲（visualViewport）に
 * パネルを収め、入力欄と送信のボタンが隠れないようにする。iPad の Safari はキーボードを出すとページ全体を送るため、
 * 見えている範囲の上端に合わせて置き、キーボードを閉じたら送りを戻す
 */
function useKeyboardFit(ref: React.RefObject<HTMLElement | null>) {
  const [fit, setFit] = useState<{ top: number; height: number } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const inside = ref.current?.contains(document.activeElement) ?? false;
      const open = vv.height < window.innerHeight - 80;
      if (open && inside) setFit({ top: Math.round(vv.offsetTop) + 8, height: Math.round(vv.height) - 16 });
      else {
        setFit(null);
        if (!open && window.scrollY !== 0) window.scrollTo(0, 0);
      }
    };
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
    };
  }, [ref]);
  return fit;
}

export function MessagePanel({
  target,
  hidden,
  onTarget,
  onClose,
}: {
  target: MessageTarget;
  hidden?: boolean;
  onTarget(t: MessageTarget): void;
  onClose(): void;
}) {
  const geom = usePanelGeom();
  const panelRef = useRef<HTMLElement>(null);
  const kbd = useKeyboardFit(panelRef);
  const { org, inbox, ops } = useApp();
  const openCount = (inbox ?? []).filter(isOpen).length + (ops ?? []).filter(isOpenOp).length;
  // 部署の部屋ごとの、CEOへの対応待ちの件数（受信箱と同じ依頼を、出した部署の部屋にも数える）
  const openIn = (departmentId: string) =>
    (inbox ?? []).filter((r) => isOpen(r) && r.departmentId === departmentId).length;
  const departments = (org?.departments ?? []).filter((d) => !d.dissolved);
  const dissolved = (org?.departments ?? []).filter((d) => d.dissolved);
  const inInbox = "inbox" in target;
  const inAdvisor = "advisor" in target;
  const roomId = "departmentId" in target ? target.departmentId : undefined;
  const threads = useThreads();
  const thread = "advisor" in target ? threadOf(threads.data, target.threadId) : undefined;
  const onThread = (threadId: string) => onTarget({ advisor: true, threadId });
  const [allThreads, setAllThreads] = useState(false);
  const short = shownThreads(threads.data ?? [], thread?.id);
  const more = (threads.data ?? []).length > short.length;

  return (
    <section
      ref={panelRef}
      className={geom.moving ? "msg moving" : "msg"}
      aria-label="Message"
      hidden={hidden}
      style={{
        left: geom.g.x,
        top: kbd ? kbd.top : geom.g.y,
        width: geom.g.w,
        height: kbd ? Math.min(geom.g.h, kbd.height) : geom.g.h,
      }}
    >
      {/* 見出しの帯をつかんで動かす（キーボードでは「大きくする」で代える） */}
      <div
        className="msg-top"
        onPointerDown={(e) => !(e.target as HTMLElement).closest("button") && geom.start(e, "move")}
      >
        <Icon name="message" />
        <b>Message</b>
        <button
          type="button"
          className="tool push"
          onClick={geom.toggleMax}
          aria-label={geom.maxed ? "Message を元の大きさに戻す" : "Message を大きくする"}
          title={geom.maxed ? "元の大きさに戻す" : "大きくする"}
        >
          <Icon name={geom.maxed ? "shrink" : "expand"} />
        </button>
        <button
          type="button"
          className="tool"
          onClick={onClose}
          aria-label="Message をしまう"
          title="しまう（下のツールバーから再表示）"
        >
          <Icon name="minus" />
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
          <div className="nav-row">
            <button
              type="button"
              className={inAdvisor && !thread ? "nav-item active" : "nav-item"}
              onClick={() => onTarget({ advisor: true, threadId: threads.data?.[0]?.id })}
            >
              <span>相談役</span>
            </button>
            <button
              type="button"
              className="nav-add"
              aria-label="新しい相談"
              title="新しい相談"
              onClick={() => void threads.create(onThread)}
            >
              <Icon name="plus" />
            </button>
          </div>
          {/* 相談役のスレッドは、相談役の下に字下げして並べる（要件 Q134） */}
          {/* biome-ignore lint/a11y/useSemanticElements: 入力欄のまとまりではなく、行き先の並び */}
          <div role="group" aria-label="相談役のスレッド">
            {(allThreads ? (threads.data ?? []) : short).map((t) => {
              const on = t.id === thread?.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  className={on ? "nav-item sub active" : "nav-item sub"}
                  aria-current={on ? "page" : undefined}
                  title={t.title}
                  onClick={() => onThread(t.id)}
                >
                  <span className="nav-text">{t.title}</span>
                  {t.openProposals > 0 && (
                    <span className="count" title="確認待ちの操作の案">
                      {t.openProposals}
                    </span>
                  )}
                </button>
              );
            })}
            {more && (
              <button
                type="button"
                className="nav-item sub nav-more"
                aria-expanded={allThreads}
                onClick={() => setAllThreads(!allThreads)}
              >
                {allThreads ? "たたむ" : "さらに表示"}
              </button>
            )}
          </div>
          <div className="nav-label">部署の部屋</div>
          {departments.map((d) => {
            const on = roomId === d.id;
            const n = openIn(d.id);
            return (
              <button
                key={d.id}
                type="button"
                className={on ? "nav-item active" : "nav-item"}
                aria-current={on ? "page" : undefined}
                onClick={() => onTarget({ departmentId: d.id })}
              >
                <span>{d.name}</span>
                {n > 0 && (
                  <span className="count" title="CEOへの対応待ち">
                    {n}
                  </span>
                )}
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
          {"advisor" in target && <AdvisorRoom threads={threads} threadId={target.threadId} onThread={onThread} />}
          {"departmentId" in target && <Room departmentId={target.departmentId} />}
        </div>
      </div>
      {DIRS.map((d) => (
        <div key={d} className="rz" data-dir={d} aria-hidden="true" onPointerDown={(e) => geom.start(e, d)} />
      ))}
    </section>
  );
}

function Inbox({ focusId }: { focusId?: string }) {
  const { inbox, ops } = useApp();
  const [all, setAll] = useState(false);
  const visible = useShownOpen(inbox);
  const titles = useProjectTitles();
  const list = (inbox ?? []).filter((r) => all || visible(r) || r.id === focusId);
  const opList = (ops ?? []).filter((c) => all || isOpenOp(c) || c.id === focusId);
  return (
    <>
      <div className="room-head with-act">
        <h2>受信箱</h2>
        {/* biome-ignore lint/a11y/useSemanticElements: 表示を絞るボタンの並び */}
        <div className="seg sm" role="group" aria-label="表示する依頼">
          <button type="button" className={all ? "" : "active"} aria-pressed={!all} onClick={() => setAll(false)}>
            対応待ち
          </button>
          <button type="button" className={all ? "active" : ""} aria-pressed={all} onClick={() => setAll(true)}>
            すべて
          </button>
        </div>
      </div>
      <div className="timeline inbox-list">
        <CeoNotices />
        {list.length === 0 && opList.length === 0 && <p className="empty">対応待ちの依頼はありません。</p>}
        {opList.map((c) => (
          <div key={c.id} className={c.id === focusId ? "inbox-entry focus" : "inbox-entry"}>
            <OpConfirmCard confirm={c} />
          </div>
        ))}
        {list.map((r) => (
          <div key={r.id} className={r.id === focusId ? "inbox-entry focus" : "inbox-entry"}>
            <RequestCard request={r} projectTitle={titles.get(r.projectId ?? "")} />
          </div>
        ))}
      </div>
    </>
  );
}

export function Room({ departmentId }: { departmentId: string }) {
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
            {/* 進行中（中断中を含む）の部署には通常のプロジェクトを依頼できないため出さない（要件 Q079・v0.128） */}
            {dept?.managerId && !dept.activeProjectId && (
              <button
                type="button"
                className="btn sm"
                onClick={() => nav.open({ kind: "request-to", departmentId: dept.id })}
              >
                プロジェクトを依頼
              </button>
            )}
          </div>
        )}
      </div>
      <div className="timeline" aria-live="polite">
        <Notice text={messages.error} />
        {messages.data && messages.data.length === 0 && (
          <p className="empty">
            メッセージはありません。プロジェクトが完了すると、部屋のメッセージは表示されなくなります。
          </p>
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
                {m.kind === "ceo_request" ? (
                  <Clamp lines={bodyLines(inbox?.find((x) => x.id === m.requestId)?.kind ?? "report")}>
                    <MessageText className="m-text" text={m.body} handles={handles} me={ceoHandle} />
                  </Clamp>
                ) : (
                  <MessageText className="m-text" text={m.body} handles={handles} me={ceoHandle} />
                )}
                {m.kind === "ceo_request" &&
                  m.requestId &&
                  (() => {
                    const r = inbox?.find((x) => x.id === m.requestId);
                    return r ? <RequestCard request={r} compact /> : null;
                  })()}
                <DocChips docs={m.attachments} label="提出した資料" />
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
          keepKey={`room.${departmentId}`}
          people={roomPeople(org, departmentId, messages.data ?? [])}
          peopleLabel={`${dept?.name ?? ""}の部屋にいる人`}
          placeholder={
            boss ? `@${boss.handle} へ送信（${dept?.name}の部長）` : "部長への指示や質問を書きます（@ID でメンション）"
          }
          hint="メンバーへの指示は、部長を経由します。"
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
