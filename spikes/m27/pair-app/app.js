const $ = (id) => document.getElementById(id);
let id = localStorage.getItem("pair-id");
if (!id) {
  id = crypto.randomUUID();
  localStorage.setItem("pair-id", id);
}

const cells = [...Array(9).keys()].map((i) => {
  const b = document.createElement("button");
  b.setAttribute("aria-label", `マス${i + 1}`);
  b.onclick = () => fetch(`/put?id=${id}&i=${i}`, { method: "POST" });
  $("board").append(b);
  return b;
});
$("again").onclick = () => fetch(`/reset?id=${id}`, { method: "POST" });

new EventSource(`/events?id=${id}`).onmessage = (e) => {
  const s = JSON.parse(e.data);
  s.board.forEach((m, i) => {
    cells[i].textContent = m;
  });
  $("me").textContent = s.mark ? `あなたは${s.mark}` : "見るだけ";
  $("status").textContent = s.winner
    ? `${s.winner}の勝ち`
    : s.board.every(Boolean)
      ? "引き分け"
      : s.turn === s.mark
        ? "あなたの番"
        : `${s.turn}の番`;
};

// 指でなぞると色を替える
let startX = null;
let color = 0;
$("board").addEventListener("touchstart", (e) => {
  startX = e.touches[0].clientX;
});
$("board").addEventListener("touchend", (e) => {
  const dx = e.changedTouches[0].clientX - startX;
  startX = null;
  if (Math.abs(dx) < 40) return;
  color = (color + (dx < 0 ? 1 : 2)) % 3;
  document.body.dataset.color = color;
});
