// Message の投稿をオフィスの動きに割り当てる（要件「Messageと直接話す動き」）。描画に依らない部分。
// ふだんは席で入力して紙飛行機を飛ばす。新しい仕事の依頼（その社員への最初の依頼）と差し戻しだけ直接話しに行く。

export interface MotionPerson {
  id: string;
  position: "ceo" | "advisor" | "manager" | "member";
  departmentId: string | null;
}

export interface MotionMessage {
  senderId: string;
  kind: string;
  body: string;
  mentions: string[];
  /** celebrate：プロジェクトの完了の労い */
  tag?: string;
}

export type MotionHow = "msg" | "face" | "board" | "celebrate";

export interface Motion {
  from: string;
  to: string;
  /**
   * msg：紙飛行機、face：相手の席まで歩いて話す、board：二人でホワイトボードの前に行く、
   * celebrate：部長が席で労いの言葉を入力して吹き出しを長く出し、宛先のメンバー全員が席で万歳する
   */
  how: MotionHow;
  /** 吹き出しの文面（Message の投稿と同じ。先頭の宛先は除き、長いときは詰める） */
  text: string;
  /** 完了の報告（席で喜んでから送る） */
  cheer: boolean;
  /** celebrate で万歳するメンバー（送り手を除く宛先の全員） */
  crowd: string[];
}

/** 完了の労いの吹き出しを出しておく秒数 */
export const CELEBRATE_SECONDS = 10;

/** 吹き出しに出す長さに詰める */
export const shortText = (t: string) => {
  const s = t.replace(/\s+/g, " ").trim();
  return s.length > 40 ? `${s.slice(0, 39)}…` : s;
};

/**
 * 投稿をオフィスの動きにする。動きにしない投稿（システムの記録、宛先のない投稿）は null。
 * given はこれまでに仕事を受けた社員（最初の依頼かどうかを決める）。依頼と差し戻しで書き足す。
 */
export function messageMotion(m: MotionMessage, people: MotionPerson[], given: Set<string>): Motion | null {
  if (m.kind === "system") return null;
  const from = people.find((p) => p.id === m.senderId);
  let to = m.mentions.map((id) => people.find((p) => p.id === id)).find((p) => p && p.id !== m.senderId);
  if (!to && m.kind === "ceo_request") to = people.find((p) => p.position === "ceo");
  if (!from || !to) return null;
  if (m.tag === "celebrate") {
    const crowd = m.mentions.filter((id) => id !== from.id && people.some((p) => p.id === id));
    const text = m.body.replace(/^(@\S+\s*)+/, "").trim();
    return { from: from.id, to: to.id, how: "celebrate", text, cheer: false, crowd };
  }
  const returned = m.kind === "review" && /差し戻/.test(m.body);
  let how: MotionHow = "msg";
  if (returned && from.departmentId && from.departmentId === to.departmentId) how = "board";
  else if (m.kind === "request" && to.position === "member" && !given.has(to.id)) how = "face";
  if (m.kind === "request" || returned) given.add(to.id);
  const text = shortText(m.body.replace(/^@\S+\s*/, ""));
  return { from: from.id, to: to.id, how, text, cheer: m.kind === "report", crowd: [] };
}

/** 紙飛行機のやり取りを待てる秒数（古くなったものは見せない。記録は Message に残る） */
export const MESSAGE_WAIT = 30;
/** 直接話しに行く動きを待てる秒数（部長が大勢に続けて依頼すると、最後の人まで1分以上かかる） */
export const VISIT_WAIT = 150;

/** 相手のところへ歩いて話す動きか */
export const isVisit = (how: MotionHow) => how === "face" || how === "board";

/** 待っている動きを始めてよいか決めるための、送り手の様子 */
export interface SenderState {
  /** ほかの動きの途中 */
  busy: boolean;
  /** 席を離れている */
  away: boolean;
  /** 自分の吹き出しをまだ出している */
  speaking: boolean;
  /** 直接話しに行く用がほかにも残っている */
  visits: boolean;
}

/**
 * 待っている動き（紙飛行機・直接話す）をどうするか。
 * start：始める、wait：あとで見直す、hold：待つ間は古くなったと数えない、drop：捨てる。
 * 席を離れている間は、残っている相手のところを先に回り、紙飛行機は席に戻ってから送る
 * （1人と話すごとに席へ戻って送り、また出かける動きにしない）。
 */
export function queueStep(
  how: MotionHow,
  waited: number,
  from: SenderState,
  target: { busy: boolean },
): "start" | "wait" | "hold" | "drop" {
  if (isVisit(how)) {
    if (waited > VISIT_WAIT) return "drop";
    // 席で出した吹き出しを付けたまま歩き出さない
    return from.busy || target.busy || from.speaking ? "wait" : "start";
  }
  if (from.away && from.visits) return "hold";
  if (waited > MESSAGE_WAIT) return "drop";
  return from.busy ? "wait" : "start";
}

/** 状態ごとの行動の種類（要件「状態ごとの行動」） */
export type Behavior =
  /** 中断中：ドアから部屋を出ていく */
  | "leave"
  /** 未配属：人事の窓口で配属を待つ */
  | "hr"
  /** 作業中：席でタイピングする */
  | "work"
  /** レビュー中：席で提出物を読む */
  | "read"
  /** レビュー待ち・承認待ち・確認待ち：手を止めて席で待ち、ときどき部長の方を見る */
  | "wait"
  /** 担当なし・作業待ち：コーヒー・本棚・窓・席を順に回る */
  | "idle"
  /** CEO：席で作業する */
  | "ceo"
  /** 対応待ち・停止中など：手を止めて席で待つ */
  | "stop";

const WORK = new Set(["作業中"]);
const READ = new Set(["レビュー中"]);
const WAITING = new Set(["レビュー待ち", "承認待ち", "確認待ち"]);
const IDLE = new Set(["担当なし", "作業待ち"]);

/** 名前の札に作業中の緑の点を付けるか（CEOは人間なので付けない） */
export const showsWorking = (state: string, position: MotionPerson["position"]) =>
  WORK.has(state) && position !== "ceo";

/** 状態と役職から行動の種類を決める。hasDesk は席があるか（部署に配属されている、または CEO・相談役） */
export function behaviorOf(state: string, position: MotionPerson["position"], hasDesk: boolean): Behavior {
  if (state === "中断中") return "leave";
  if (!hasDesk) return "hr";
  if (WORK.has(state)) return "work";
  if (READ.has(state)) return "read";
  if (WAITING.has(state)) return "wait";
  if (position === "ceo") return "ceo";
  if (IDLE.has(state)) return "idle";
  return "stop";
}

// ---------- 手の空いた社員が笑い合う（要件「状態ごとの行動」の担当なし・作業待ち） ----------

/** 笑い合う場面。window・books：二人で窓・本棚へ行く、visit：手の空いた人の席を訪ねる、pass：すれ違って立ち止まる */
export type ChatKind = "window" | "books" | "visit" | "pass";

/** 一組が笑い合ったあと、同じ部屋で次の組が始めるまでの秒数（にぎやかになりすぎないように） */
export const CHAT_GAP: [number, number] = [45, 90];
/** すれ違ったときに立ち止まる割合 */
export const PASS_CHANCE = 0.3;

/** 笑い合う一回分の動き（声をかける側と応える側で、話す・笑うを交互にする） */
export interface ChatBeat {
  act: "talk" | "laugh" | "look";
  dur: number;
}

/** 二人の動きの並び。合計の長さはそろえる（同時に終わる） */
export function chatBeats(kind: ChatKind, rand: () => number = Math.random): [ChatBeat[], ChatBeat[]] {
  if (kind === "pass") {
    const d = 1.4 + rand() * 0.6;
    return [
      [
        { act: "talk", dur: 0.8 },
        { act: "laugh", dur: d },
      ],
      [
        { act: "look", dur: 0.8 },
        { act: "laugh", dur: d },
      ],
    ];
  }
  const a = 1 + rand() * 0.6;
  const b = 1.6 + rand() * 0.8;
  const c = 0.8 + rand() * 0.4;
  return [
    [
      { act: "talk", dur: a },
      { act: "laugh", dur: b },
      { act: "look", dur: c },
      { act: "laugh", dur: 1.8 },
    ],
    [
      { act: "look", dur: a },
      { act: "laugh", dur: b },
      { act: "talk", dur: c },
      { act: "laugh", dur: 1.8 },
    ],
  ];
}

/** 笑い合える社員か（担当なし・作業待ちで、部署の席がある） */
export const canChat = (state: string, position: MotionPerson["position"], hasDesk: boolean) =>
  hasDesk && (position === "manager" || position === "member") && behaviorOf(state, position, hasDesk) === "idle";

/** 二人で行く場面を選ぶ。使える場所（ほかの人が使っていない窓・本棚）から選び、なければ席を訪ねる */
export function chatKind(free: { window: boolean; books: boolean }, rand: () => number = Math.random): ChatKind {
  const kinds: ChatKind[] = [
    "visit",
    ...(free.window ? (["window"] as const) : []),
    ...(free.books ? (["books"] as const) : []),
  ];
  return kinds[Math.floor(rand() * kinds.length)] ?? "visit";
}
