// ○×の決まり。Cloudflare に頼らない（ほかのサービスに移すときに、そのまま使うため）
export type Mark = "O" | "X";
export interface Game {
  board: (Mark | null)[];
  turn: Mark;
  result: Mark | "draw" | null;
  line: number[] | null;
}

const LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export const newGame = (): Game => ({ board: Array(9).fill(null), turn: "O", result: null, line: null });

/** 置く。置けなければ理由を返す */
export function place(g: Game, me: Mark, index: unknown): string | undefined {
  if (g.result) return "finished";
  if (g.turn !== me) return "not-your-turn";
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0 || index > 8) return "bad-cell";
  if (g.board[index]) return "occupied";
  g.board[index] = me;
  g.line = LINES.find((l) => l.every((c) => g.board[c] === me)) ?? null;
  if (g.line) g.result = me;
  else if (g.board.every(Boolean)) g.result = "draw";
  else g.turn = me === "O" ? "X" : "O";
}
