import type { Appearance } from "./look.ts";
import { type Grid, PAD, paintLook, SPRITE_H, SPRITE_W } from "./look-paint.ts";

// オフィスの社員。アイコンと同じパーツで、向きとポーズを描き分ける。
// 輪郭線のぶん、まわりに2ドットの余白を足した 28×44 の色の並びを返す

/** オフィスでのポーズ */
export type OfficeAct =
  | "stand"
  | "walk"
  | "type"
  | "rest"
  | "look"
  | "read"
  | "hold"
  | "talk"
  | "reach"
  | "stretch"
  | "cheer"
  | "drink"
  | "think";

export interface OfficePose {
  act: OfficeAct;
  /** 後ろ姿 */
  back?: boolean;
  /** 座っている（脚を描かない） */
  seated?: boolean;
  /** 動きのコマ（歩く：0〜3、ほかは 0・1） */
  frame?: number;
  blink?: boolean;
  /** 口：0 閉じる／1 開く（小）／2 開く（大） */
  mouth?: 0 | 1 | 2;
}

export const OFFICE_PAD = PAD;
export const OFFICE_SPRITE_W = SPRITE_W + PAD * 2;
export const OFFICE_SPRITE_H = SPRITE_H + PAD * 2;

/** オフィスの社員の色の並び（[y][x]、28×44。色がない点は null） */
export const officeSpritePixels = (look: Appearance, pose: OfficePose): Grid =>
  paintLook(look.parts, { ...pose, seed: look.seed });
