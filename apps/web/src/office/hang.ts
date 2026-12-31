import type { OfficePose } from "@aidc/shared";

// つかんだ社員（要件 Q133）：襟首をつままれてぶら下がり、手足をバタバタさせ、動かした向きと反対に揺れる。

/** 描く範囲（ドット）と、その中のつまむ位置 */
const BOX = 88;
const HOLD_X = 44;
const HOLD_Y = 40;
/** 絵の中のつまむ位置（襟首） */
const COLLAR = [21.5, 24] as const;
/** 1ドットを描く細かさ */
const PX = 4;
/** 襟首が体の中心から外れているぶんの傾き */
const LEAN = 0.16;

/** つかんだ社員の拡大率。縮めて見ていても表情が分かる大きさにする */
export const heldScale = (scale: number) => Math.max(1.8, scale * 1.25);

export class Hanging {
  readonly el: HTMLCanvasElement;
  private readonly gx: CanvasRenderingContext2D | null;
  private angle = 0;
  private spin = 0;
  private x: number;
  private vx = 0;
  private readonly t0: number;
  private last: number;
  private busy = 0;
  private key = "";

  /** still：動きを止める設定のとき。ぶら下がるだけにする */
  constructor(
    private readonly sprite: (pose: OfficePose) => HTMLCanvasElement,
    private readonly still: boolean,
    x: number,
    now: number,
  ) {
    this.el = document.createElement("canvas");
    this.el.width = BOX * PX;
    this.el.height = BOX * PX;
    this.gx = this.el.getContext("2d");
    this.x = x;
    this.t0 = now;
    this.last = now;
  }

  draw(now: number, x: number, scale: number) {
    const gx = this.gx;
    if (!gx) return;
    const { still } = this;
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    // 揺れ：動かした向きと反対に足が流れ、止めると戻る
    const vx = dt > 0 ? (x - this.x) / dt : 0;
    this.x = x;
    this.vx += (vx - this.vx) * Math.min(1, dt * 14);
    if (Math.abs(vx) > 60) this.busy = now + 900;
    if (!still && dt > 0) {
      const lean = Math.max(-0.5, Math.min(0.5, this.vx * 0.0011));
      this.spin += ((lean - this.angle) * 130 - this.spin * 7) * dt;
      this.angle = Math.max(-0.7, Math.min(0.7, this.angle + this.spin * dt));
    }
    // つかんだ直後と動かしている間はよく動き、止めているとときどき動く
    const t = (now - this.t0) / 1000;
    const wild = !still && (t < 1.2 || now < this.busy || t % 2.6 < 0.9);
    const frame = still ? 1 : Math.floor(t * (wild ? 11 : 2.5)) % 4;
    const wiggle = still ? 0 : wild ? Math.sin(t * 34) * 0.05 : Math.sin(t * 4) * 0.025;
    // 角度は粗く刻み、ドット絵らしい動きにする
    const angle = Math.round((this.angle + LEAN + wiggle) / 0.05) * 0.05;
    const k = heldScale(scale);
    const key = [frame, wild, angle.toFixed(2), k.toFixed(2)].join();
    if (key === this.key) return;
    this.key = key;
    this.el.style.width = `${BOX * k}px`;
    const spr = this.sprite({ act: "held", frame, blink: wild, mouth: wild ? (frame % 2 ? 2 : 1) : 0 });
    gx.setTransform(1, 0, 0, 1, 0, 0);
    gx.clearRect(0, 0, this.el.width, this.el.height);
    gx.imageSmoothingEnabled = false;
    gx.setTransform(PX, 0, 0, PX, HOLD_X * PX, HOLD_Y * PX);
    gx.rotate(angle);
    gx.drawImage(spr, -COLLAR[0], -COLLAR[1]);
  }
}
