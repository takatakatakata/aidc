const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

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
let board = Array(9).fill("");
let turn = "○";
const seats = {}; // "○" と "×" に座っている人
const clients = new Map(); // 人 → つながっている画面

function winner() {
  const hit = LINES.find(([a, b, c]) => board[a] && board[a] === board[b] && board[a] === board[c]);
  return hit ? board[hit[0]] : "";
}
const markOf = (id) => Object.keys(seats).find((m) => seats[m] === id) ?? "";
function send(id) {
  const data = JSON.stringify({ board, turn, winner: winner(), mark: markOf(id) });
  for (const res of clients.get(id) ?? []) res.write(`data: ${data}\n\n`);
}
const sendAll = () => [...clients.keys()].forEach(send);

http
  .createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const id = url.searchParams.get("id") ?? "";
    if (url.pathname === "/events") {
      for (const m of ["○", "×"]) if (!markOf(id) && !seats[m]) seats[m] = id;
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      clients.set(id, (clients.get(id) ?? new Set()).add(res));
      req.on("close", () => clients.get(id)?.delete(res));
      return send(id);
    }
    if (req.method === "POST" && url.pathname === "/put") {
      const i = Number(url.searchParams.get("i"));
      const mark = markOf(id);
      if (mark && mark === turn && board[i] === "" && !winner()) {
        board[i] = mark;
        turn = mark === "○" ? "×" : "○";
        sendAll();
      }
      return res.end();
    }
    if (req.method === "POST" && url.pathname === "/reset") {
      board = Array(9).fill("");
      turn = "○";
      sendAll();
      return res.end();
    }
    const file = { "/": "index.html", "/app.js": "app.js" }[url.pathname];
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": file.endsWith(".js") ? "text/javascript" : "text/html; charset=utf-8" });
    res.end(fs.readFileSync(path.join(__dirname, file)));
  })
  .listen(Number(process.env.PORT ?? 8080), "127.0.0.1");
