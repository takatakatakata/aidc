import type { DatabaseSync } from "node:sqlite";
import { dropPush, type PushTarget, pushTargets, settingValue } from "@aidc/engine";
import { type CeoRequestKind, type ChangeEvent, REQUEST_KIND_LABEL } from "@aidc/shared";
import { type PushKeys, type PushMessage, type PushResult, sendPush } from "./push.ts";

// CEOへのメンションをスマホに知らせる（要件「スマホからの操作」の通知、「設定 › 通知設定」）。
// 部長・相談役からのCEOへの依頼と、部署の部屋でCEOにメンションしたメッセージを、登録した端末に送る。
// 通知の文面は部署名と依頼の種類までとし、業務の内容（題名や本文）は載せない。
// 通知を控える時間帯の間は送らずに数え、時間帯が明けたら件数だけをまとめて1回知らせる。

export interface NotifierDeps {
  db(): DatabaseSync;
  subscribe(fn: (e: ChangeEvent) => void): () => void;
  keys: PushKeys;
  send?: (keys: PushKeys, t: PushTarget, m: PushMessage) => Promise<PushResult>;
  now?: () => Date;
  /** 復元の途中など、保存データを読めないとき */
  paused?: () => boolean;
  /** 時間帯が明けたかを確かめる間隔 */
  tickMs?: number;
}

/** いまが通知を控える時間帯か（開始と終了が同じ・空なら控えない。日をまたぐ時間帯も扱う） */
export function inQuietHours(start: string, end: string, timeZone: string, at: Date): boolean {
  if (!start || !end || start === end) return false;
  const parts = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(timeZone && { timeZone }),
  }).formatToParts(at);
  const hh = parts.find((p) => p.type === "hour")?.value ?? "00";
  const mm = parts.find((p) => p.type === "minute")?.value ?? "00";
  const t = `${hh}:${mm}`;
  return start < end ? t >= start && t < end : t >= start || t < end;
}

export function startNotifier(deps: NotifierDeps) {
  const now = deps.now ?? (() => new Date());
  const send = deps.send ?? ((k, t, m) => sendPush(k, t, m));
  // 起動より前（と、復元で戻った）の依頼は知らせない
  let since = now().toISOString();
  const done = new Set<string>();
  let held = 0;
  let timer: NodeJS.Timeout | undefined;
  let running = Promise.resolve();

  const setting = (k: "notify.method" | "notify.quietStart" | "notify.quietEnd" | "notify.timeZone") =>
    settingValue(deps.db(), k);
  const quiet = () =>
    inQuietHours(setting("notify.quietStart"), setting("notify.quietEnd"), setting("notify.timeZone"), now());

  const deliver = async (messages: PushMessage[]) => {
    const db = deps.db();
    for (const t of pushTargets(db))
      for (const m of messages) {
        const r = await send(deps.keys, t, m);
        if (r === "gone") {
          dropPush(db, t.deviceId);
          break;
        }
      }
  };

  /** 前回から増えた、CEOへの依頼とメンション */
  const fresh = (): PushMessage[] => {
    const db = deps.db();
    const from = since;
    since = now().toISOString();
    const deptName = (id: string | null) =>
      (id && (db.prepare("SELECT name FROM departments WHERE id = ?").get(id) as { name: string } | undefined)?.name) ||
      "相談役";
    const out: PushMessage[] = [];
    const requests = db
      .prepare(
        "SELECT id, department_id, kind FROM ceo_requests WHERE created_at >= ? AND status = 'open' ORDER BY created_at",
      )
      .all(from) as { id: string; department_id: string | null; kind: CeoRequestKind }[];
    for (const r of requests) {
      if (done.has(r.id)) continue;
      done.add(r.id);
      out.push({
        title: "AIDC",
        body: `${deptName(r.department_id)}・${REQUEST_KIND_LABEL[r.kind] ?? "依頼"}`,
        tag: r.id,
        url: `/#inbox=${r.id}`,
      });
    }
    // 社員の範囲外の権限プロンプト（Q123）。社員が返事を待っているので、ほかの依頼と同じく知らせる
    const ops = db
      .prepare(
        `SELECT c.id, r.department_id, c.unsandboxed, c.domains FROM op_confirms c JOIN project_runs r ON r.id = c.run_id
          WHERE c.created_at >= ? AND c.status = 'open' ORDER BY c.created_at`,
      )
      .all(from) as { id: string; department_id: string; unsandboxed: number; domains: string }[];
    for (const o of ops) {
      if (done.has(o.id)) continue;
      done.add(o.id);
      out.push({
        title: "AIDC",
        body: `${deptName(o.department_id)}・権限プロンプト${o.unsandboxed ? "（サンドボックスの外）" : o.domains ? "（通信先を足す）" : ""}`,
        tag: o.id,
        url: `/#inbox=${o.id}`,
      });
    }
    const ceo = (db.prepare("SELECT ceo_id FROM company WHERE id = 1").get() as { ceo_id: string } | undefined)?.ceo_id;
    if (!ceo) return out;
    const mentions = db
      .prepare(
        `SELECT m.id, m.department_id FROM messages m, json_each(m.mentions) j
         WHERE m.created_at >= ? AND j.value = ? AND m.sender_id != ? AND m.request_id IS NULL AND m.kind != 'system'
         ORDER BY m.created_at`,
      )
      .all(from, ceo, ceo) as { id: string; department_id: string }[];
    for (const m of mentions) {
      if (done.has(m.id)) continue;
      done.add(m.id);
      out.push({
        title: "AIDC",
        body: `${deptName(m.department_id)}・メンション`,
        tag: m.id,
        url: `/#room=${m.department_id}`,
      });
    }
    if (done.size > 2000) done.clear();
    return out;
  };

  const scan = () => {
    running = running
      .then(async () => {
        if (deps.paused?.()) return;
        const messages = fresh();
        if (messages.length === 0 || setting("notify.method") !== "push") return;
        if (quiet()) {
          held += messages.length;
          return;
        }
        await deliver(messages);
      })
      .catch((e) => console.error("[service] 通知を送れませんでした", e));
    return running;
  };

  /** 控えていた通知を、時間帯が明けたら件数だけ知らせる */
  const flush = () => {
    running = running
      .then(async () => {
        if (held === 0 || deps.paused?.() || quiet()) return;
        const n = held;
        held = 0;
        if (setting("notify.method") !== "push") return;
        await deliver([
          {
            title: "AIDC",
            body: `通知を控えていた間に、CEOへの依頼・メンションが${n}件ありました`,
            tag: "held",
            url: "/",
          },
        ]);
      })
      .catch((e) => console.error("[service] 通知を送れませんでした", e));
    return running;
  };

  const off = deps.subscribe((e) => {
    if (e.topic !== "inbox" && e.topic !== "messages") return;
    clearTimeout(timer);
    // 続けて届く変化をまとめる
    timer = setTimeout(() => void scan(), 300);
  });
  const tick = setInterval(() => void flush(), deps.tickMs ?? 60_000);
  tick.unref();

  return {
    scan,
    flush,
    held: () => held,
    stop() {
      off();
      clearTimeout(timer);
      clearInterval(tick);
    },
  };
}
