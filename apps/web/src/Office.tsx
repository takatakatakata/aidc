import {
  type CeoRequest,
  type Employee,
  generateLook,
  hashSeed,
  type Message,
  type ProjectSummary,
  type SettingsResponse,
} from "@aidc/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Avatar } from "./Avatar.tsx";
import { call, useChanges, useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { LayoutBar } from "./LayoutBar.tsx";
import { modelText, POSITION, projectState } from "./labels.ts";
import { LayoutEngine } from "./office/edit.ts";
import type { OfficeDept, OfficePerson } from "./office/engine.ts";
import { Icon } from "./ui.tsx";

// オフィス：部署ごとの部屋と社員の配置。社員の動きは状態と Message のやり取りから決める（要件「オフィスとMessage」）

const isOpen = (r: CeoRequest) => r.status === "open";

/** オフィスに出す役割（メンバーは役割、それ以外は役職） */
const roleOf = (e: Employee) => (e.position === "member" ? e.roleName : POSITION[e.position]);

export function Office({
  visible,
  editing,
  onEditing,
}: {
  visible: () => { w: number; h: number };
  /** レイアウトを変更しているか（ツールバーを、変更中のバーに替える） */
  editing: boolean;
  onEditing(on: boolean): void;
}) {
  const { org, inbox, nav } = useApp();
  const projects = useLive<ProjectSummary[]>("/api/projects", ["projects"]);
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const vpRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<LayoutEngine | null>(null);
  const layoutRef = useRef<HTMLButtonElement>(null);
  const [saved, setSaved] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [doing, setDoing] = useState("");
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const navRef = useRef(nav);
  navRef.current = nav;

  // オフィスの再生を始める
  useEffect(() => {
    const vp = vpRef.current;
    if (!vp) return;
    const engine = new LayoutEngine(vp, {
      onSelect: setSelected,
      onRoom: (departmentId) => navRef.current.message({ departmentId }),
      onArea: (kind) => navRef.current.open(kind === "hr" ? { kind: "hr" } : { kind: "library" }),
      visible: () => visibleRef.current(),
    });
    engineRef.current = engine;
    engine.start();
    (window as unknown as { __aidcOffice?: LayoutEngine }).__aidcOffice = engine;
    return () => {
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  // 部署と社員
  const depts = useMemo<OfficeDept[]>(() => {
    if (!org) return [];
    return org.departments
      .filter((d) => !d.dissolved)
      .map((d) => {
        const p = projects.data?.find((x) => x.id === d.activeProjectId);
        const members = d.memberIds.filter((id) => id !== d.managerId).length;
        const room = d.room ?? 0;
        if (!p) return { id: d.id, name: d.name, status: "待機中", members, room };
        // 同時に作業しているときは「完了2/7・作業中3」（M13 段階B）。中断・中止の手続き中はその状態を出す
        const many = p.working > 0 && !p.paused && !p.cancelling;
        const step = p.stepsTotal > 0 ? `${many ? "完了" : "ステップ"}${p.stepsDone}/${p.stepsTotal}・` : "";
        return {
          id: d.id,
          name: d.name,
          status: `${step}${many ? `作業中${p.working}` : projectState(p)}`,
          members,
          room,
        };
      });
  }, [org, projects.data]);
  const people = useMemo<OfficePerson[]>(() => {
    if (!org) return [];
    const active = new Set(org.departments.filter((d) => !d.dissolved).map((d) => d.id));
    return org.employees
      .filter((e) => !e.dismissed)
      .map((e) => ({
        id: e.id,
        name: e.name,
        handle: e.handle,
        position: e.position,
        role: roleOf(e),
        departmentId: e.departmentId && active.has(e.departmentId) ? e.departmentId : null,
        seat: e.seat,
        state: e.state,
        look: e.appearance ?? generateLook({ gender: "女性" }, hashSeed(e.id)),
      }));
  }, [org]);
  useEffect(() => {
    engineRef.current?.setData(depts, people);
  }, [depts, people]);

  // 設定 › 表示（名前の札、状態の吹き出し、動き、部署の札、最初に開くエリア）
  const v = settings.data?.values;
  const names = v?.["office.names"] === "hover" ? "hover" : "always";
  const bubbles = v?.["office.bubbles"] !== "0";
  const motion = v ? v["office.motion"] !== "0" : undefined;
  const plate = v?.["office.plate"] === "name" ? "name" : "status";
  const start = v ? (v["office.start"] === "all" ? null : (v["office.start"] ?? null)) : undefined;
  useEffect(() => {
    engineRef.current?.setOptions({ names, bubbles, motion, plate });
  }, [names, bubbles, motion, plate]);
  // 最初に開くエリアは、開いたときに1回だけ寄せる（あとから設定を変えたときは、次に開くときに使う）
  const startedRef = useRef(false);
  useEffect(() => {
    if (start === undefined || startedRef.current) return;
    startedRef.current = true;
    engineRef.current?.setOptions({ start });
  }, [start]);

  // Message のやり取り（最初はこれまでの投稿を覚えるだけ。新しい投稿をオフィスの動きにする）
  const deptKey = depts.map((d) => d.id).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: 部署が増えたら読み直す
  useEffect(() => {
    for (const d of depts) void loadRoom(d.id);
  }, [deptKey]);
  useChanges((events) => {
    for (const e of events) if (e.topic === "messages" && e.departmentId) void loadRoom(e.departmentId);
  });
  const loadRoom = async (departmentId: string) => {
    try {
      const list = await call<Message[]>("GET", `/api/rooms/${departmentId}/messages`);
      engineRef.current?.setMessages(departmentId, list);
    } catch {
      // 部屋を読めないときはオフィスの動きにしないだけ
    }
  };

  // 選んだ社員のいまの行動を更新する
  useEffect(() => {
    if (!selected) return;
    const tick = () => setDoing(engineRef.current?.doingOf(selected) ?? "");
    tick();
    const t = setInterval(tick, 400);
    return () => clearInterval(t);
  }, [selected]);
  useEffect(() => {
    engineRef.current?.setPopElement(selected ? popRef.current : null);
    if (!selected) return;
    // Esc で全体に戻る（シートや Message の入力中は除く）
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(".scrim")) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, select, .msg")) return;
      engineRef.current?.select(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);

  // レイアウトを保存した知らせ
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), 3000);
    return () => clearTimeout(t);
  }, [saved]);
  const endEditing = (kept: boolean) => {
    onEditing(false);
    setSaved(kept);
    layoutRef.current?.focus();
  };

  const person = selected ? org?.employees.find((e) => e.id === selected) : undefined;
  const close = () => engineRef.current?.select(null);
  const go = (fn: () => void) => {
    close();
    fn();
  };

  return (
    <div className="of-viewport" ref={vpRef}>
      {/* 拡大・縮小と全体を表示（指でもマウスでも使える。2本指・Command + スクロールでも変えられる） */}
      <fieldset className="of-zoom" aria-label="オフィスの表示">
        <button
          type="button"
          className="tool"
          aria-label="拡大"
          title="拡大"
          onClick={() => engineRef.current?.zoomStep(1)}
        >
          <Icon name="plus" />
        </button>
        <button
          type="button"
          className="tool"
          aria-label="縮小"
          title="縮小"
          onClick={() => engineRef.current?.zoomStep(-1)}
        >
          <Icon name="minus" />
        </button>
        <button
          type="button"
          className="tool"
          aria-label="全体を表示"
          title="全体を表示"
          onClick={() => engineRef.current?.showAll()}
        >
          <Icon name="fit" />
        </button>
        <span className="zoom-sep" />
        <button
          type="button"
          className={editing ? "tool on" : "tool"}
          aria-label="レイアウトを変更"
          title={depts.length ? "レイアウトを変更" : "レイアウトを変更（部署を作成すると使えます）"}
          aria-pressed={editing}
          disabled={!editing && !depts.length}
          ref={layoutRef}
          onClick={() => {
            if (editing) return engineRef.current?.leave();
            setSaved(false);
            onEditing(true);
          }}
        >
          <Icon name="swap" />
        </button>
      </fieldset>
      {editing && org && engineRef.current && (
        <LayoutBar engine={engineRef.current} version={org.officeVersion} onEnd={endEditing} />
      )}
      {createPortal(
        <div className="layout-saved" role="status">
          {saved && <span>レイアウトを保存しました</span>}
        </div>,
        document.body,
      )}
      {person && (
        <>
          <button type="button" className="btn of-back" onClick={close}>
            全体に戻る
          </button>
          <PersonPop
            ref={popRef}
            e={person}
            doing={doing}
            dept={org?.departments.find((d) => d.id === person.departmentId)?.name}
            asks={(inbox ?? []).filter(isOpen)}
            running={(projects.data ?? []).filter((p) => p.status === "requested").length}
            onPerson={() => go(() => nav.open({ kind: "person", id: person.id }))}
            onInbox={() => go(() => nav.message({ inbox: true }))}
            onOverview={() => go(() => nav.open({ kind: "overview" }))}
            onAssign={() => go(() => nav.open({ kind: "hr" }))}
          />
        </>
      )}
    </div>
  );
}

function PersonPop({
  ref,
  e,
  doing,
  dept,
  asks,
  running,
  onPerson,
  onInbox,
  onOverview,
  onAssign,
}: {
  ref: React.Ref<HTMLDivElement>;
  e: Employee;
  doing: string;
  dept?: string;
  asks: CeoRequest[];
  running: number;
  onPerson(): void;
  onInbox(): void;
  onOverview(): void;
  onAssign(): void;
}) {
  const ceo = e.position === "ceo";
  const unassigned = (e.position === "manager" || e.position === "member") && !e.departmentId;
  const place = ceo || e.position === "advisor" ? "" : `・${dept ?? "未配属"}`;
  return (
    <section ref={ref} className="of-pop" aria-label={`${e.name}の様子`}>
      <button type="button" className="who" onClick={onPerson} title="社員の詳細を開く">
        <Avatar look={e.appearance} position={e.position} size={48} />
        <div>
          <b>
            {e.name} <span className="handle">@{e.handle}</span>
          </b>
          <span>
            {POSITION[e.position]}
            {e.position === "member" ? `・${e.roleName}` : ""}
            {place}
          </span>
        </div>
      </button>
      <dl>
        <dt>状態</dt>
        <dd>{ceo ? (asks.length ? `対応待ち ${asks.length}件` : "対応待ちなし") : e.state}</dd>
        <dt>今の行動</dt>
        <dd>{doing || "—"}</dd>
        {ceo ? (
          <>
            <dt>対応待ち</dt>
            <dd>
              {asks.length ? (
                <ul className="pop-asks">
                  {asks.slice(0, 5).map((a) => (
                    <li key={a.id}>{a.title}</li>
                  ))}
                  {asks.length > 5 && <li className="muted">ほか{asks.length - 5}件</li>}
                </ul>
              ) : (
                "なし"
              )}
            </dd>
            <dt>進行中</dt>
            <dd>プロジェクト {running}件</dd>
          </>
        ) : (
          <>
            {e.stateDetail && (
              <>
                <dt>{e.state === "作業中" || e.state === "レビュー中" ? "担当中の作業" : "待っていること"}</dt>
                <dd>{e.stateDetail}</dd>
              </>
            )}
            <dt>モデル</dt>
            <dd>{modelText(e)}</dd>
          </>
        )}
      </dl>
      {ceo && (
        <div className="btns">
          {asks.length > 0 && (
            <button type="button" className="btn primary" onClick={onInbox}>
              受信箱を開く
            </button>
          )}
          <button type="button" className="btn" onClick={onOverview}>
            全体進捗を見る
          </button>
        </div>
      )}
      {unassigned && (
        <div className="btns">
          <button type="button" className="btn" onClick={onAssign}>
            部署にアサイン
          </button>
        </div>
      )}
    </section>
  );
}
