export type Mark = "o" | "x";
export type Cell = Mark | "-";

export interface Game {
  /** 9マス。左上から右へ */
  board: Cell[];
  turn: Mark;
  /** 何局目か（1から）。奇数は○、偶数は×が先手 */
  round: number;
  winner: Mark | "draw" | null;
  line: number[] | null;
}

export type MoveError = "over" | "not_your_turn" | "occupied" | "bad_cell";

const LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

export function newGame(round = 1): Game {
  return { board: Array<Cell>(9).fill("-"), turn: round % 2 === 1 ? "o" : "x", round, winner: null, line: null };
}

export function applyMove(game: Game, mark: Mark, cell: unknown): { game: Game } | { error: MoveError } {
  if (game.winner) return { error: "over" };
  if (game.turn !== mark) return { error: "not_your_turn" };
  if (typeof cell !== "number" || !Number.isInteger(cell) || cell < 0 || cell > 8) return { error: "bad_cell" };
  if (game.board[cell] !== "-") return { error: "occupied" };

  const board = [...game.board];
  board[cell] = mark;
  const line = LINES.find((l) => l.every((i) => board[i] === mark)) ?? null;
  const winner = line ? mark : board.includes("-") ? null : "draw";
  return { game: { ...game, board, line, winner, turn: mark === "o" ? "x" : "o" } };
}
