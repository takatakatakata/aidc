// console には何も書かない（部屋の番号を残さないため）
import { formatCode, normalizeCode, sha256Hex } from "../shared/code.ts";
import type { Game, Mark } from "../shared/game.ts";
import {
  CLOSE, CREATE_WINDOW_MS, MAX_CONNECTIONS_PER_SOURCE, MAX_CREATES_PER_WINDOW, MAX_ROOMS, SILENCE_TIMEOUT_MS,
  type ClientMessage, type CreateError, type ServerMessage,
} from "../shared/protocol.ts";

type State = Extract<ServerMessage, { type: "state" }>;

/** 接続を始めてから、サーバーの返事を待つ時間 */
const CONNECT_TIMEOUT_MS = 10_000;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const MARK: Record<Mark, string> = { o: "○", x: "×" };
const POSITIONS = ["左上", "上", "右上", "左", "中央", "右", "左下", "下", "右下"];

// タブごとの保存。読み込み直しても残り、タブを閉じると消える
const store = {
  get code() { return sessionStorage.getItem("code"); },
  set code(v: string | null) { if (v) sessionStorage.setItem("code", v); else sessionStorage.removeItem("code"); },
  get token() {
    let token = sessionStorage.getItem("token");
    if (!token) {
      token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
      sessionStorage.setItem("token", token);
    }
    return token;
  },
};

let socket: WebSocket | null = null;
let session = 0; // 部屋を入り直すたびに増やし、古い接続や待ち時間を無効にする
let state: State | null = null;
let connected = false;
let everConnected = false;
let pending = false; // 手を送って返事を待っている
let retry = 0;
let retryTimer: number | undefined;
let pongTimer: number | undefined;
let silenceTimer: number | undefined; // サーバーから何も届かない時間を見張る

const cells = POSITIONS.map((_, i) => {
  const button = document.createElement("button");
  button.className = "cell";
  button.addEventListener("click", () => sendAction({ type: "move", cell: i }));
  $("board").append(button);
  return button;
});

function show(id: "home" | "room" | "notice") {
  for (const s of ["home", "room", "notice"]) $(s).hidden = s !== id;
}

function disconnect() {
  session++;
  clearTimeout(retryTimer);
  clearTimeout(pongTimer);
  clearTimeout(silenceTimer);
  if (socket) {
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.close();
    socket = null;
  }
  connected = false;
  pending = false;
}

function goHome(error = "") {
  disconnect();
  store.code = null;
  history.replaceState(null, "", "/");
  $("home-error").textContent = error;
  $<HTMLButtonElement>("create").disabled = false;
  show("home");
}

function enter(code: string) {
  disconnect();
  store.code = code;
  // 番号は # の後ろに置く（サーバーには送られない）
  history.replaceState(null, "", `/#room=${formatCode(code)}`);
  state = null;
  everConnected = false;
  retry = 0;
  $("code").textContent = formatCode(code);
  $<HTMLInputElement>("invite-url").value = `${location.origin}/#room=${formatCode(code)}`;
  $("copied").textContent = "";
  show("room");
  render();
  void connect(code);
}

async function connect(code: string) {
  const mine = session;
  const key = await sha256Hex(code);
  if (mine !== session) return;
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?r=${key}`);
  socket = ws;
  // サーバーは定期的に ping を送る。届かなくなったら、古い接続はあきらめてつなぎ直す
  const watch = (ms = SILENCE_TIMEOUT_MS) => {
    clearTimeout(silenceTimer);
    silenceTimer = window.setTimeout(() => reconnect(), ms);
  };
  // 通信が止まっている間に始めた接続は、戻っても進まないことがあるので、短く打ち切ってやり直す
  watch(CONNECT_TIMEOUT_MS);
  ws.onopen = () => ws.send(JSON.stringify({ type: "join", code, token: store.token } satisfies ClientMessage));
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data as string) as ServerMessage;
    clearTimeout(pongTimer);
    watch();
    // 返事はタイマーを使わず、届いたその場で送る（裏のタブでも遅れない）
    if (message.type === "ping") return ws.send(JSON.stringify({ type: "pong" } satisfies ClientMessage));
    if (message.type === "pong") return;
    pending = false;
    if (message.type === "state") {
      state = message;
      connected = everConnected = true;
      retry = 0;
    }
    render();
  };
  ws.onclose = (event) => {
    if (event.code === CLOSE.tooMany) return notice("busy");
    if (event.code === CLOSE.full) return notice("full");
    if (event.code === CLOSE.gone) return notice("gone");
    if (event.code === CLOSE.replaced) return notice("replaced");
    reconnect();
  };
}

function reconnect(now = false) {
  const code = store.code;
  if (!code) return;
  disconnect();
  render();
  const delay = now ? 0 : Math.min(500 * 2 ** retry++, 5000);
  retryTimer = window.setTimeout(() => void connect(code), delay);
}

function notice(kind: "full" | "gone" | "replaced" | "busy") {
  const code = store.code;
  disconnect();
  const primary = $<HTMLButtonElement>("notice-primary");
  if (kind === "replaced") {
    $("notice-title").textContent = "別のタブで開いています";
    $("notice-text").textContent = "同じ席は、1つのタブだけで使えます。";
    primary.textContent = "このタブで続ける";
    primary.onclick = () => code && enter(code);
  } else if (kind === "busy") {
    // 番号と席は残し、もう一度つなげるようにする
    $("notice-title").textContent = "接続が多すぎます";
    $("notice-text").textContent =
      `同じ接続元（同じ回線）から同時につなげるのは${MAX_CONNECTIONS_PER_SOURCE}までです。`
      + "このゲームを開いているほかのタブや端末を閉じてから、「もう一度つなぐ」を押してください。";
    primary.textContent = "もう一度つなぐ";
    primary.onclick = () => code && enter(code);
  } else {
    store.code = null;
    history.replaceState(null, "", "/");
    $("notice-title").textContent = kind === "full" ? "この部屋は満員です" : "部屋が見つかりません";
    $("notice-text").textContent = kind === "full"
      ? "すでに2人が参加しています。"
      : "番号が違うか、だれもいない状態が10分続いて削除されました。";
    primary.textContent = "部屋を作る";
    primary.onclick = () => void createRoom();
  }
  show("notice");
}

function limitText(error: CreateError): string {
  if (error.error === "rate") {
    // 実際より短く案内しないように、分は切り上げる
    const minutes = Math.ceil(error.retryAfter / 60);
    return `部屋を作れるのは${CREATE_WINDOW_MS / 60_000}分に${MAX_CREATES_PER_WINDOW}回までです。あと${minutes}分ほど待ってから、もう一度「部屋を作る」を押してください。`;
  }
  return `部屋の数が上限（${MAX_ROOMS}）に達しています。10分ほど待ってから、もう一度「部屋を作る」を押してください。番号がある部屋には参加できます。`;
}

async function createRoom() {
  $<HTMLButtonElement>("create").disabled = true;
  try {
    const response = await fetch("/api/rooms", { method: "POST" });
    if (response.status === 429 || response.status === 503) {
      return goHome(limitText((await response.json()) as CreateError));
    }
    if (!response.ok) throw new Error();
    const { code } = (await response.json()) as { code: string };
    enter(code);
    $<HTMLButtonElement>("create").disabled = false;
  } catch {
    goHome("部屋を作れませんでした。もう一度お試しください。");
  }
}

function sendAction(message: ClientMessage) {
  if (!connected || pending || socket?.readyState !== WebSocket.OPEN) return;
  pending = true;
  socket.send(JSON.stringify(message));
  render();
}

function statusText(game: Game, you: Mark, ready: boolean): string {
  if (game.winner === "draw") return "引き分け";
  if (game.winner) return game.winner === you ? "あなたの勝ち" : "あなたの負け";
  if (!ready) return "相手を待っています";
  return game.turn === you ? "あなたの番です" : "相手の番です";
}

function render() {
  const game = state?.game;
  $("status").textContent = !connected
    ? everConnected ? "再接続中…" : "接続中…"
    : statusText(game!, state!.you, state!.ready);
  $("sub").textContent = !state
    ? ""
    : `あなたは ${MARK[state.you]}` + (connected && state.ready && !state.opponentOnline ? "・相手の接続が切れています" : "");

  cells.forEach((cell, i) => {
    const value = game?.board[i] ?? "-";
    cell.textContent = value === "-" ? "" : MARK[value];
    cell.setAttribute("aria-label", `${POSITIONS[i]}：${value === "-" ? "空き" : MARK[value]}`);
    cell.classList.toggle("win", game?.line?.includes(i) ?? false);
    cell.disabled = !(connected && !pending && state!.ready && !game!.winner && game!.turn === state!.you && value === "-");
  });

  const rematch = $<HTMLButtonElement>("rematch");
  rematch.hidden = !game?.winner;
  rematch.disabled = !connected || pending;
  $("invite").hidden = !state || state.ready;
}

$("create").addEventListener("click", () => void createRoom());
$("join-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const input = $<HTMLInputElement>("code-input");
  const code = normalizeCode(input.value);
  if (!code) {
    $("home-error").textContent = "番号は英数字16文字です。確認して入力し直してください。";
    return;
  }
  input.value = "";
  $("home-error").textContent = "";
  enter(code);
});
$("rematch").addEventListener("click", () => sendAction({ type: "rematch" }));
$("leave").addEventListener("click", () => goHome());
$("notice-home").addEventListener("click", () => goHome());
$("copy").addEventListener("click", async () => {
  const input = $<HTMLInputElement>("invite-url");
  try {
    await navigator.clipboard.writeText(input.value);
    $("copied").textContent = "コピーしました";
  } catch {
    input.select();
    $("copied").textContent = "コピーできませんでした。選択した住所をコピーしてください。";
  }
});

// 画面に戻ったときや通信が戻ったときは、接続が生きているかをすぐ確かめる
function check() {
  if (!store.code || $("room").hidden) return;
  if (socket?.readyState === WebSocket.OPEN) {
    clearTimeout(pongTimer);
    socket.send(JSON.stringify({ type: "ping" } satisfies ClientMessage));
    pongTimer = window.setTimeout(() => reconnect(true), 4000);
  } else {
    reconnect(true);
  }
}
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && check());
window.addEventListener("online", check);

function start() {
  const match = /^#room=(.*)$/.exec(location.hash);
  let code: string | null = null;
  if (match) {
    try {
      code = normalizeCode(decodeURIComponent(match[1]!));
    } catch {
      code = null;
    }
    if (!code) return goHome("招待の住所が正しくありません。番号を確認してください。");
  }
  code ??= store.code;
  if (code) enter(code);
  else goHome();
}
window.addEventListener("hashchange", start);
start();
