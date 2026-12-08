// 定期実行の予定（要件「定期実行の設定」）。フォームの選択はすべてCron式（分 時 日 月 曜日）に変換して保存し、
// 予定はCron式とタイムゾーンで管理する。日に L（末日）を使える。画面（入力中の説明・次回の予定）と
// 実行管理（予定回の検知）で同じ計算を使う

export type ScheduleMode = "hourly" | "daily" | "weekly" | "monthly" | "cron";

/** フォームの選択（保存時にCron式に変換する。編集で開き直すときのために一緒に持つ） */
export interface ScheduleForm {
  mode: ScheduleMode;
  /** 時刻（HH:MM）。毎日・毎週・毎月 */
  time: string;
  /** 曜日（0＝日曜）。毎週 */
  days: number[];
  /** 日（1〜28）か末日。毎月 */
  dom: number | "L";
  /** 間隔（時間）。時間ごと */
  every: number;
  /** 実行する分。時間ごと */
  minute: number;
  /** 時間帯。時間ごと */
  from: number;
  to: number;
  /** Cron式（Cronで書いたとき） */
  cron: string;
}

export interface Schedule {
  form: ScheduleForm;
  /** 予定の基準（form から変換したもの） */
  cron: string;
  /** タイムゾーン（IANA） */
  tz: string;
  /** 開始日（YYYY-MM-DD、タイムゾーンの日付） */
  start: string;
  end: "none" | "date" | "count";
  /** 終了日（YYYY-MM-DD） */
  until: string;
  /** 回数（初回を含む） */
  count: number;
  /** 予定を逃したとき：スキップする・復帰後に1回だけ実行する */
  missed: "skip" | "catchup";
}

export const DOW = ["日", "月", "火", "水", "木", "金", "土"];
export const SCHEDULE_MODES: [ScheduleMode, string][] = [
  ["hourly", "時間ごと"],
  ["daily", "毎日"],
  ["weekly", "毎週"],
  ["monthly", "毎月"],
  ["cron", "Cron"],
];
export const SCHEDULE_TIMEZONES: [string, string][] = [
  ["Asia/Tokyo", "日本時間（Asia/Tokyo）"],
  ["UTC", "協定世界時（UTC）"],
  ["America/Los_Angeles", "太平洋時間（America/Los_Angeles）"],
  ["America/New_York", "東部時間（America/New_York）"],
  ["Europe/London", "英国時間（Europe/London）"],
];
export const HOURLY_EVERY = [1, 2, 3, 4, 6, 8, 12];
export const HOURLY_MINUTES = [0, 15, 30, 45];

const NAMES: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6,
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};
const MACRO: Record<string, string> = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
};
const FIELDS: [string, number, number][] = [
  ["分", 0, 59],
  ["時", 0, 23],
  ["日", 1, 31],
  ["月", 1, 12],
  ["曜日", 0, 7],
];
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const pad2 = (n: number) => String(n).padStart(2, "0");

interface Field {
  set: Set<number>;
  /** 日の L（末日） */
  last: boolean;
  star: boolean;
  raw: string;
}
export interface Cron {
  min: Field;
  hour: Field;
  dom: Field;
  mon: Field;
  dow: Field;
}
export type CronResult = ({ ok: true } & Cron) | { ok: false; err: string };

class CronError extends Error {}

function field(raw: string, i: number): Field {
  const [lab, lo, hi] = FIELDS[i] as [string, number, number];
  const set = new Set<number>();
  let last = false;
  const num = (t: string) => (/^\d+$/.test(t) ? Number(t) : (NAMES[t.toLowerCase()] ?? Number.NaN));
  for (const tok of raw.split(",")) {
    const m = tok.match(/^(\*|\?|L|[A-Za-z0-9]+(?:-[A-Za-z0-9]+)?)(?:\/(\d+))?$/);
    if (!m) throw new CronError(`${lab}の「${tok}」は読めません`);
    const head = m[1] ?? "";
    if (head === "L") {
      if (i !== 2 || m[2]) throw new CronError("L（末日）は日の項目だけに使えます");
      last = true;
      continue;
    }
    let a = lo;
    let b = hi;
    if (head !== "*" && head !== "?") {
      const [x, y] = head.split("-");
      a = num(x ?? "");
      b = y === undefined ? (m[2] ? hi : a) : num(y);
    }
    const step = m[2] ? Number(m[2]) : 1;
    if (Number.isNaN(a) || Number.isNaN(b) || a < lo || b > hi || a > b || step < 1)
      throw new CronError(`${lab}は${lo}〜${hi}で指定してください`);
    for (let v = a; v <= b; v += step) set.add(i === 4 && v === 7 ? 0 : v);
  }
  return { set, last, star: raw === "*" || raw === "?", raw };
}

/** Cron式を読む。書式の誤り、範囲外の値、実行される日がない式、1時間より短い間隔は理由を返す */
export function parseCron(expr: string): CronResult {
  const e = (MACRO[expr.trim().toLowerCase()] ?? expr).trim().split(/\s+/);
  if (e.length !== 5 || !e[0])
    return { ok: false, err: "5つの項目（分 時 日 月 曜日）をスペースで区切って入力してください" };
  try {
    const f = e.map(field) as [Field, Field, Field, Field, Field];
    const c: Cron = { min: f[0], hour: f[1], dom: f[2], mon: f[3], dow: f[4] };
    const runs = nextWall(c, Date.UTC(2026, 0, 1), 40);
    if (!runs.length) return { ok: false, err: "この式では実行される日がありません" };
    for (let i = 1; i < runs.length; i++)
      if ((runs[i] as number) - (runs[i - 1] as number) < HOUR)
        return { ok: false, err: "1時間より短い間隔では実行できません" };
    return { ok: true, ...c };
  } catch (err) {
    if (err instanceof CronError) return { ok: false, err: err.message };
    throw err;
  }
}

// ── 時刻とタイムゾーン ─────────────────────────────
// 予定の計算は「タイムゾーンの壁時計の時刻」を UTC の数値として扱い（壁時計）、実際の時刻に直して返す

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formatters.set(tz, f);
  }
  return f;
}

/** 実際の時刻 → タイムゾーンの壁時計 */
export function wallOf(at: number, tz: string): number {
  const p: Record<string, number> = {};
  for (const x of formatter(tz).formatToParts(new Date(at))) if (x.type !== "literal") p[x.type] = Number(x.value);
  return Date.UTC(p.year ?? 1970, (p.month ?? 1) - 1, p.day ?? 1, p.hour ?? 0, p.minute ?? 0, p.second ?? 0);
}

/** タイムゾーンの壁時計 → 実際の時刻（夏時間で存在しない時刻は、ずれた先の時刻にする） */
export function instantOf(wall: number, tz: string): number {
  const first = wall - (wallOf(wall, tz) - wall);
  const second = wall - (wallOf(first, tz) - first);
  return second;
}

/** タイムゾーンが使えるか */
export function validTimeZone(tz: string) {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

function dayOk(c: Cron, d: Date) {
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  const dm = c.dom.set.has(d.getUTCDate()) || (c.dom.last && d.getUTCDate() === lastDay);
  const wm = c.dow.set.has(d.getUTCDay());
  if (!c.dom.star && !c.dow.star) return dm || wm; // 日と曜日の両方を指定したときは、どちらかに合えば実行
  return (c.dom.star || dm) && (c.dow.star || wm);
}

/** 壁時計 from より後の予定を n 件（壁時計） */
function nextWall(c: Cron, from: number, n: number, untilWall?: number) {
  const out: number[] = [];
  const d = new Date(from);
  d.setUTCSeconds(0, 0);
  d.setUTCMinutes(d.getUTCMinutes() + 1);
  const stop = from + 5 * 366 * DAY;
  while (out.length < n && d.getTime() < stop) {
    if (untilWall !== undefined && d.getTime() > untilWall) break;
    if (!c.mon.set.has(d.getUTCMonth() + 1)) {
      d.setUTCMonth(d.getUTCMonth() + 1, 1);
      d.setUTCHours(0, 0);
      continue;
    }
    if (!dayOk(c, d)) {
      d.setUTCDate(d.getUTCDate() + 1);
      d.setUTCHours(0, 0);
      continue;
    }
    if (!c.hour.set.has(d.getUTCHours())) {
      d.setUTCHours(d.getUTCHours() + 1, 0);
      continue;
    }
    if (!c.min.set.has(d.getUTCMinutes())) {
      d.setUTCMinutes(d.getUTCMinutes() + 1);
      continue;
    }
    out.push(d.getTime());
    d.setUTCMinutes(d.getUTCMinutes() + 1);
  }
  return out;
}

/** 実際の時刻 from より後の予定を n 件（実際の時刻）。until（実際の時刻）までに限る */
export function nextRuns(c: Cron, tz: string, from: number, n: number, until?: number): number[] {
  const out: number[] = [];
  for (const w of nextWall(c, wallOf(from, tz), n, until === undefined ? undefined : wallOf(until, tz) + MIN)) {
    const at = instantOf(w, tz);
    if (until !== undefined && at > until) break;
    if (at > from && (out.length === 0 || at > (out[out.length - 1] as number))) out.push(at);
  }
  return out;
}

// ── 説明 ─────────────────────────────

/** 連続する値は「〜」でまとめる */
function list(set: Set<number>, fmt: (n: number) => string = String) {
  const v = [...set].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < v.length; i++) {
    let j = i;
    while (j + 1 < v.length && v[j + 1] === (v[j] as number) + 1) j++;
    parts.push(
      j - i >= 2
        ? `${fmt(v[i] as number)}〜${fmt(v[j] as number)}`
        : v
            .slice(i, j + 1)
            .map(fmt)
            .join("・"),
    );
    i = j;
  }
  return parts.join("・");
}
/** 曜日は月曜から並べる */
const dowList = (set: Set<number>) => list(new Set([...set].map((x) => (x + 6) % 7)), (x) => DOW[(x + 1) % 7] ?? "");
const eq = (set: Set<number>, arr: number[]) => set.size === arr.length && arr.every((x) => set.has(x));

/** Cron式を言葉にする（例：「毎週月・水・金曜 9:00」） */
export function describeCron(c: Cron): string {
  const mins = list(c.min.set, pad2);
  const st = c.hour.raw.match(/^(\*|(\d+)-(\d+))\/(\d+)$/);
  let time: string;
  let clock = false;
  if (st) time = `${st[2] ? `${Number(st[2])}時〜${Number(st[3])}時の` : ""}${st[4]}時間ごと（${list(c.min.set)}分）`;
  else if (c.hour.star) time = `毎時${mins}分`;
  else if (c.hour.set.size * c.min.set.size <= 4) {
    clock = true;
    time = [...c.hour.set]
      .sort((a, b) => a - b)
      .flatMap((h) => [...c.min.set].sort((a, b) => a - b).map((m) => `${h}:${pad2(m)}`))
      .join("・");
  } else time = `${list(c.hour.set)}時の${mins}分`;
  const months = c.mon.star ? "" : `${list(c.mon.set)}月の`;
  const doms = [list(c.dom.set), c.dom.last ? "末日" : ""]
    .filter(Boolean)
    .join("・")
    .replace(/(\d)$/, "$1日")
    .replace(/(\d)・末日$/, "$1日・末日");
  let day: string;
  if (c.dom.star && c.dow.star) day = months ? `${months}毎日` : "毎日";
  else if (c.dom.star) {
    const w = eq(c.dow.set, [1, 2, 3, 4, 5])
      ? "平日"
      : eq(c.dow.set, [0, 6])
        ? "土日"
        : c.dow.set.size === 7
          ? "毎日"
          : `毎週${dowList(c.dow.set)}曜`;
    day = months + w;
  } else if (c.dow.star) day = months ? `${months}${doms}` : `毎月${doms}`;
  else day = `${months || "毎月"}${doms}と毎週${dowList(c.dow.set)}曜`;
  return day === "毎日" && !clock ? time : `${day} ${time}`;
}

// ── フォーム ⇔ Cron式 ─────────────────────────────

/** フォームの選択 → Cron式 */
export function formToCron(s: ScheduleForm): string {
  if (s.mode === "cron") return s.cron.trim();
  const [h = 9, m = 0] = (s.time || "09:00").split(":").map(Number);
  if (s.mode === "hourly") {
    const all = s.from === 0 && s.to === 23;
    const hours = all
      ? s.every === 1
        ? "*"
        : `*/${s.every}`
      : `${s.from}-${s.to}${s.every === 1 ? "" : `/${s.every}`}`;
    return `${s.minute} ${hours} * * *`;
  }
  if (s.mode === "daily") return `${m} ${h} * * *`;
  if (s.mode === "weekly") {
    const ds = s.days.length ? s.days : [1];
    return `${m} ${h} * * ${list(new Set(ds)).replace(/〜/g, "-").replace(/・/g, ",")}`;
  }
  return `${m} ${h} ${s.dom === "L" ? "L" : s.dom} * *`;
}

/** Cron式 → フォームの選択。フォームで表せない式は undefined */
export function cronToForm(expr: string): Partial<ScheduleForm> | undefined {
  const c = parseCron(expr || "");
  if (!c.ok || !c.mon.star) return undefined;
  const one = (f: Field) => (f.set.size === 1 && !f.last ? ([...f.set][0] as number) : undefined);
  const m = one(c.min);
  const h = one(c.hour);
  if (m !== undefined && h !== undefined) {
    const time = `${pad2(h)}:${pad2(m)}`;
    if (c.dom.star && (c.dow.star || c.dow.set.size === 7)) return { mode: "daily", time };
    if (c.dom.star) return { mode: "weekly", time, days: [...c.dow.set].sort((a, b) => a - b) };
    if (c.dow.star) {
      if (c.dom.last && !c.dom.set.size) return { mode: "monthly", time, dom: "L" };
      const d = one(c.dom);
      if (d !== undefined && d <= 28) return { mode: "monthly", time, dom: d };
    }
    return undefined;
  }
  if (m !== undefined && HOURLY_MINUTES.includes(m) && c.dom.star && c.dow.star) {
    const st = c.hour.raw.match(/^(\*|(\d+)-(\d+))(?:\/(\d+))?$/);
    const every = st ? Number(st[4] || 1) : 0;
    if (st && HOURLY_EVERY.includes(every))
      return {
        mode: "hourly",
        minute: m,
        every,
        from: st[2] ? Number(st[2]) : 0,
        to: st[3] ? Number(st[3]) : 23,
      };
  }
  return undefined;
}

// ── 予定 ─────────────────────────────

/** YYYY-MM-DD（タイムゾーンの日付） */
export function dateIn(at: number, tz: string) {
  return new Date(wallOf(at, tz)).toISOString().slice(0, 10);
}

export function defaultSchedule(at = Date.now(), tz = "Asia/Tokyo"): Schedule {
  return {
    form: { mode: "weekly", time: "09:00", days: [1], dom: 1, every: 2, minute: 0, from: 0, to: 23, cron: "" },
    cron: "0 9 * * 1",
    tz,
    start: dateIn(at, tz),
    end: "none",
    until: dateIn(at + 90 * DAY, tz),
    count: 10,
    missed: "skip",
  };
}

const dateWall = (d: string, h: number, m: number) => {
  const [y = 1970, mo = 1, day = 1] = d.split("-").map(Number);
  return Date.UTC(y, mo - 1, day, h, m);
};
/** 開始日の 0:00（実際の時刻） */
export const startAt = (s: Schedule) => instantOf(dateWall(s.start, 0, 0), s.tz);
/** 終了日の 23:59（実際の時刻）。日付で終えないときは undefined */
export const untilAt = (s: Schedule) => (s.end === "date" ? instantOf(dateWall(s.until, 23, 59), s.tz) : undefined);

/** 保存前の確かめ。問題があれば理由を返す */
export function checkSchedule(s: Schedule): string | undefined {
  if (!s || typeof s !== "object" || !s.form) return "定期実行の設定が読めません";
  if (!validTimeZone(s.tz)) return "タイムゾーンが読めません";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s.start)) return "開始日を選んでください";
  const c = parseCron(formToCron(s.form));
  if (!c.ok) return c.err;
  if (s.end === "date" && (!/^\d{4}-\d{2}-\d{2}$/.test(s.until) || s.until < s.start))
    return "終了日は開始日より後にしてください";
  if (s.end === "count" && !(Number.isInteger(s.count) && s.count >= 1 && s.count <= 999))
    return "回数は1〜999で指定してください";
  if (!["skip", "catchup"].includes(s.missed)) return "予定を逃したときの動作を選んでください";
  return undefined;
}

/** 設定を整えて返す（Cron式はフォームから作り直す） */
export function normalizeSchedule(s: Schedule): Schedule {
  return { ...s, cron: formToCron(s.form) };
}

/** 設定の説明（例：「毎週月・水・金曜 9:00」） */
export function describeSchedule(s: Schedule): string {
  const c = parseCron(s.cron || formToCron(s.form));
  return c.ok ? describeCron(c) : "";
}

/**
 * 次回からの予定（実際の時刻）。開始日より前は数えず、終了日・回数を反映する。
 * done はすでに始めた回の数（回数で終えるときに使う）
 */
export function upcomingRuns(s: Schedule, n: number, at = Date.now(), done = 0): number[] {
  const c = parseCron(s.cron || formToCron(s.form));
  if (!c.ok) return [];
  const start = startAt(s);
  const from = Math.max(at, start - MIN);
  const lim = s.end === "count" ? Math.min(n, Math.max(0, s.count - done)) : n;
  if (lim <= 0) return [];
  return nextRuns(c, s.tz, from, lim, untilAt(s));
}

/** 予定の時刻を表示する（タイムゾーンの時刻で。例：「12月14日（月）9:00」。年が違えば年も） */
export function formatRun(at: number, tz: string, now = Date.now()) {
  const d = new Date(wallOf(at, tz));
  const y = new Date(wallOf(now, tz)).getUTCFullYear();
  return `${d.getUTCFullYear() !== y ? `${d.getUTCFullYear()}年` : ""}${d.getUTCMonth() + 1}月${d.getUTCDate()}日（${DOW[d.getUTCDay()]}）${d.getUTCHours()}:${pad2(d.getUTCMinutes())}`;
}
