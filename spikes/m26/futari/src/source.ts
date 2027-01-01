/**
 * 「1か所」の単位。IPv4 はアドレスそのもの、IPv6 は先頭64ビット。
 * 読むのは CF-Connecting-IP だけ（公開後は Cloudflare が付ける値で、利用者は書き換えられない）。
 * X-Forwarded-For などは使わない。戻り値は数えるためだけに使い、保存も記録もしない
 */
export function sourceOf(request: Request): string {
  return normalizeSource(request.headers.get("CF-Connecting-IP") ?? "");
}

export function normalizeSource(ip: string): string {
  if (!ip.includes(":")) return ip.trim() || "unknown";
  let text = ip.trim().toLowerCase().split("%")[0]!;
  // 末尾が IPv4 の書き方なら、16ビット2つに直す
  text = text.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) =>
    `${((+a << 8) | +b).toString(16)}:${((+c << 8) | +d).toString(16)}`);
  const [head = "", tail] = text.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : Math.max(8 - left.length - right.length, 0);
  const groups = [...left, ...Array<string>(zeros).fill("0"), ...right].map((g) => parseInt(g, 16));
  if (groups.length !== 8 || groups.some((g) => !(g >= 0 && g <= 0xffff))) return "unknown";
  // IPv4 を IPv6 の形で表したもの（::ffff:a.b.c.d）は、IPv4 として数える
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const [high, low] = [groups[6]!, groups[7]!];
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return `${groups.slice(0, 4).map((g) => g.toString(16)).join(":")}/64`;
}
