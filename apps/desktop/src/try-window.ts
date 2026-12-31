import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { LaunchDevice, TrySession, TryWindowAction } from "@aidc/shared";
import { BrowserWindow, type Session, screen, session, WebContentsView } from "electron";
import { beside, layoutOf, MIN_WIDTH, MIN_WIDTH_WIDE, requestAllowedIn, SIZES } from "./try-layout.ts";

// プレビューのウィンドウ（Q122。技術検証 spikes/m17/t2-window.cjs）。
// 窓そのものは AIDC の画面（上の操作の帯と、気づいたことを送る欄）で、その中に、社員の作ったアプリを分けた表示（WebContentsView）で重ねる。
// アプリの側は、保存場所を AIDC と分け、AIDC とのやりとりの口（preload）を持たせず、つながるのは自分の住所だけにする

interface Deps {
  /** 窓の操作の帯を読み込む */
  load(win: BrowserWindow, projectId: string): Promise<void>;
  preload: string;
  /** 触ったことを知らせる */
  touch(): void;
  /** 窓を閉じた（動かしているものを終える） */
  closed(projectId: string): void;
  /**
   * もう1人の画面にするとき、1人目の窓（Q122 (13)）。保存場所を1人目と分け、開くたびに空から始める。
   * CEO が押したときだけ開き、閉じても、動かしているものは終わらない
   */
  first?(): BrowserWindow | undefined;
}

const prepared = new WeakSet<Session>();
/** いま開いている住所。外へ出さないため、これ以外への通信はすべて断る */
const origins = new WeakMap<Session, string>();

/** アプリを開く保存場所に、外へ出さない守りを付ける */
async function guard(ses: Session, origin: string) {
  origins.set(ses, origin);
  // 通信の求めを断る前に名前の問い合わせなどが外へ出ないよう、中継の先をつながらない所にする
  await ses.setProxy({
    mode: "fixed_servers",
    proxyRules: "http://127.0.0.1:9",
    proxyBypassRules: `<-loopback>;${new URL(origin).host}`,
  });
  if (prepared.has(ses)) return;
  prepared.add(ses);
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !requestAllowedIn(d.url, origins.get(ses)) }));
  ses.setPermissionRequestHandler((_w, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.on("will-download", (e) => e.preventDefault());
}

export class TryWindow {
  private win?: BrowserWindow;
  private view?: WebContentsView;
  private current?: TrySession;
  private device: LaunchDevice = "pc";
  private landscape = false;
  private panel = false;
  private touched = 0;
  private loaded = false;
  /** サーバーが止まり、アプリの表示を外した（窓には、理由と部長に送る欄だけを残す） */
  private down = false;

  constructor(private readonly deps: Deps) {}

  /** この窓の操作の帯から来た操作か */
  owns(id: number) {
    return this.win?.webContents.id === id;
  }

  window() {
    return this.win;
  }

  async open(s: TrySession) {
    if (!s.url) return;
    if (this.current?.id === s.id) {
      // 準備の途中（まだ重ねていない）なら、できたときに出る
      if (this.view) {
        this.win?.show();
        this.win?.focus();
      }
      return;
    }
    this.dispose();
    this.current = s;
    this.device = s.launch.device;
    this.landscape = false;
    this.panel = false;
    this.loaded = false;
    this.down = false;
    const { first } = this.deps;
    const origin = new URL(s.url).origin;
    // persist: を付けないものは、ディスクに残らない
    const ses = session.fromPartition(first ? `${s.partition}-2` : `persist:${s.partition}`);
    if (first) await ses.clearStorageData();
    await guard(ses, origin);
    if (this.current !== s) return;
    const size = this.windowSize();
    const win = new BrowserWindow({
      ...size,
      useContentSize: true,
      minWidth: this.minWidth(),
      minHeight: 480,
      title: `プレビュー${first ? "（2人目）" : ""}：${s.launch.title}`,
      backgroundColor: "#f6f5f2",
      show: false,
      fullscreenable: false,
      webPreferences: { preload: this.deps.preload, contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    this.win = win;
    // 窓の題は AIDC が決めたままにする
    win.on("page-title-updated", (e) => e.preventDefault());
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.on("resize", () => this.layout());
    win.on("closed", () => {
      if (this.win !== win) return;
      this.forget();
      this.deps.closed(s.projectId);
    });
    await this.deps.load(win, s.projectId);
    if (this.win !== win) return;
    // 重ねる前にサーバーが止まった
    if (this.down) return win.show();

    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webviewTag: false,
        safeDialogs: true,
      },
    });
    this.view = view;
    const wc = view.webContents;
    wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    wc.setWindowOpenHandler(() => ({ action: "deny" }));
    wc.on("will-frame-navigate", (e) => {
      if (!requestAllowedIn(e.url, origin)) e.preventDefault();
    });
    // 「このページを離れますか」で窓を閉じられなくしない
    wc.on("will-prevent-unload", (e) => e.preventDefault());
    wc.on("input-event", () => {
      const now = Date.now();
      if (now - this.touched < 30_000) return;
      this.touched = now;
      this.deps.touch();
    });
    win.contentView.addChildView(view);
    this.layout();
    await wc.loadURL(s.url).catch(() => {});
    if (this.win !== win || this.down) return;
    this.loaded = true;
    this.layout();
    const one = first?.();
    if (one && !one.isDestroyed()) {
      const at = beside(one.getBounds(), win.getBounds(), screen.getDisplayMatching(one.getBounds()).workArea);
      one.setPosition(at.first.x, at.first.y);
      win.setPosition(at.second.x, at.second.y);
    }
    win.show();
  }

  /** サーバーが止まった。動かないアプリの表示を外し、窓に理由を出す（もう1人の画面は閉じる） */
  private drop() {
    if (this.deps.first) return this.dispose();
    if (this.down) return;
    this.down = true;
    const { win, view } = this;
    this.view = undefined;
    if (!win || !view) return;
    win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
    win.show();
  }

  private minWidth() {
    return this.current?.launch.server && !this.deps.first ? MIN_WIDTH_WIDE : MIN_WIDTH;
  }

  /** 実行サービスの状態に合わせる。準備ができたら開き（スマホから始めたものは開かない）、終わったら閉じる */
  sync(s: TrySession | undefined) {
    if (this.current && this.current.id !== s?.id) this.dispose();
    if (this.current && s?.state === "failed") this.drop();
    if (this.deps.first) return;
    if (s?.state === "ready" && !s.by && this.current?.id !== s.id)
      void this.open(s).catch((e) => {
        console.error("[try] 窓を開けませんでした", e);
        this.dispose();
        this.deps.closed(s.projectId);
      });
  }

  async act(a: TryWindowAction): Promise<string | undefined> {
    if (a.action === "close" && this.deps.first) this.dispose();
    const { win, view } = this;
    if (!win || !view) return undefined;
    switch (a.action) {
      case "device":
        if (!(a.device in SIZES)) return undefined;
        this.device = a.device;
        this.landscape = false;
        this.fit();
        break;
      case "rotate":
        this.landscape = !this.landscape;
        this.fit();
        break;
      case "panel":
        if (this.panel !== (a.open === true)) {
          this.panel = a.open === true;
          this.fit();
        }
        break;
      case "reload":
        view.webContents.reload();
        break;
      case "capture":
        return (await view.webContents.capturePage()).toPNG().toString("base64");
    }
    return undefined;
  }

  private workArea() {
    const at = this.win ? screen.getDisplayMatching(this.win.getBounds()) : screen.getPrimaryDisplay();
    return at.workAreaSize;
  }

  private windowSize() {
    const { window } = layoutOf({
      device: this.device,
      landscape: this.landscape,
      panel: this.panel,
      min: this.minWidth(),
      area: this.workArea(),
    });
    return window;
  }

  /** 大きさを変えたときに、窓をアプリの大きさに合わせる */
  private fit() {
    const { width, height } = this.windowSize();
    this.win?.setContentSize(width, height);
    this.layout();
  }

  private layout() {
    const { win, view } = this;
    if (!win || !view) return;
    const [width = 0, height = 0] = win.getContentSize();
    const l = layoutOf({
      device: this.device,
      landscape: this.landscape,
      panel: this.panel,
      min: this.minWidth(),
      area: this.workArea(),
      content: { width, height },
    });
    view.setBounds(l.view);
    // 読み込む前に端末の大きさの指定に触れると、Electron ごと落ちる
    if (!this.loaded) return;
    if (l.screen) {
      view.webContents.enableDeviceEmulation({
        // "mobile" は、読み込んだあとに替えるとページの幅の指定が効かず 980px になる
        screenPosition: "desktop",
        screenSize: l.screen,
        viewSize: l.screen,
        viewPosition: { x: 0, y: 0 },
        deviceScaleFactor: 0,
        scale: l.scale,
      });
    } else view.webContents.disableDeviceEmulation();
  }

  private forget() {
    const view = this.view;
    this.win = undefined;
    this.view = undefined;
    this.current = undefined;
    // 窓を閉じても、重ねた表示は自動では終わらない
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
  }

  dispose() {
    const win = this.win;
    this.forget();
    if (win && !win.isDestroyed()) win.destroy();
  }
}

/** なくなったプロジェクトのアプリが保存したものを消す（起動のとき。keep は残すプロジェクトの名前） */
export function cleanPartitions(userData: string, keep: string[]) {
  const dir = join(userData, "Partitions");
  const left = new Set(keep);
  try {
    for (const name of readdirSync(dir))
      if (/^try-[0-9a-f]{20}$/.test(name) && !left.has(name)) rmSync(join(dir, name), { recursive: true, force: true });
  } catch {
    // まだ1つも無い
  }
}
