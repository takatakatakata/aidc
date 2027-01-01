import { describe, expect, test } from "vitest";
import { CODE_ALPHABET, formatCode, generateCode, normalizeCode } from "../src/shared/code.ts";
import { applyMove, newGame, type Game } from "../src/shared/game.ts";
import { allowMessage, parseClientMessage } from "../src/shared/protocol.ts";

function play(cells: number[], game: Game = newGame()): Game {
  for (const cell of cells) {
    const result = applyMove(game, game.turn, cell);
    if ("error" in result) throw new Error(result.error);
    game = result.game;
  }
  return game;
}

describe("番号", () => {
  test("16文字で、紛らわしい文字を含まず、毎回違う", () => {
    const codes = Array.from({ length: 500 }, generateCode);
    for (const code of codes) {
      expect(code).toHaveLength(16);
      expect([...code].every((c) => CODE_ALPHABET.includes(c))).toBe(true);
    }
    expect(new Set(codes).size).toBe(500);
    expect(CODE_ALPHABET).not.toMatch(/[0O1IL]/);
  });
  test("区切り・大文字小文字・全角の違いを受け付ける", () => {
    const code = "ABCDEFGHJKMNPQRS";
    for (const input of [formatCode(code), code.toLowerCase(), " abcd efgh jkmn pqrs ", "ＡＢＣＤ－ＥＦＧＨーJKMN‐PQRS"]) {
      expect(normalizeCode(input)).toBe(code);
    }
    expect(formatCode(code)).toBe("ABCD-EFGH-JKMN-PQRS");
  });
  test("形の違うものは受け付けない", () => {
    for (const input of ["", "ABCD", "ABCDEFGHJKMNPQR0", "ABCDEFGHJKMNPQRSS", "ABCD/EFGH/JKMN/PQRS"]) {
      expect(normalizeCode(input)).toBeNull();
    }
  });
});

describe("対戦の判定", () => {
  test("勝ち", () => {
    const game = play([0, 3, 1, 4, 2]);
    expect(game.winner).toBe("o");
    expect(game.line).toEqual([0, 1, 2]);
  });
  test("引き分け", () => {
    expect(play([0, 1, 2, 4, 3, 5, 7, 6, 8]).winner).toBe("draw");
  });
  test("相手の番、埋まったマス、範囲の外、終局後は受け付けない", () => {
    const game = play([0]);
    expect(applyMove(game, "o", 1)).toEqual({ error: "not_your_turn" });
    expect(applyMove(game, "x", 0)).toEqual({ error: "occupied" });
    for (const cell of [9, -1, 1.5, "1", null]) expect(applyMove(game, "x", cell)).toEqual({ error: "bad_cell" });
    expect(applyMove(play([0, 3, 1, 4, 2]), "x", 5)).toEqual({ error: "over" });
  });
  test("もう一度の局は先手が入れ替わる", () => {
    expect(newGame(1).turn).toBe("o");
    expect(newGame(2).turn).toBe("x");
  });
});

describe("メッセージ", () => {
  test("形のおかしいものは null", () => {
    for (const text of ["", "{", "null", "1", "[]", '{"type":"x"}', '{"type":"join"}',
      '{"type":"join","code":"a","token":"short"}', '{"type":"move","cell":"0"}']) {
      expect(parseClientMessage(text)).toBeNull();
    }
  });
  test("1秒に10回まで", () => {
    const times: number[] = [];
    for (let i = 0; i < 10; i++) expect(allowMessage(times, 1000 + i)).toBe(true);
    expect(allowMessage(times, 1500)).toBe(false);
    expect(allowMessage(times, 2000)).toBe(true);
  });
});
