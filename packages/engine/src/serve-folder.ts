import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";

const inside = (root: string, p: string) => {
  const r = relative(root, p);
  return r === "" || (!r.startsWith("..") && !isAbsolute(r));
};

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
};

/**
 * 作業フォルダのファイルを、この Mac の中だけの住所で配る（プレビューの間だけ）。読むだけで、作業フォルダのコードは動かさない。
 * 作業フォルダの外（シンボリックリンクの先を含む）は返さない。フォルダを指すと index.html を返す
 */
export function serveFolder(
  root: string,
  /** port：決めた番号で配る。app：アプリとして配る（中で住所が変わるページにも index.html を返す。Q122） */
  o: {
    port?: number;
    app?: boolean;
    /** スマホ・タブレットに配る（try-remote.ts）。受け付ける住所、返してよい求めか、ページに差し込むもの、付ける守り */
    remote?: {
      host(): string;
      allow(req: IncomingMessage): boolean;
      page(html: string): string;
      headers(page: boolean): Record<string, string>;
    };
  } = {},
): Promise<{ server: Server; port: number }> {
  const real = realpathSync(root);
  const server = createServer((req, res) => {
    const fail = (code: number) => {
      res.writeHead(code, { "content-type": "text/plain; charset=utf-8" });
      res.end(code === 404 ? "見つかりません" : "使えません");
    };
    if (req.method !== "GET" && req.method !== "HEAD") return fail(405);
    // ほかの名前の住所（外のページが 127.0.0.1 を指させたもの）からは読ませない
    if (o.app && req.headers.host !== (o.remote ? o.remote.host() : `127.0.0.1:${req.socket.localPort}`))
      return fail(403);
    if (o.remote && !o.remote.allow(req)) return fail(403);
    let p: string;
    try {
      p = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
    } catch {
      return fail(400);
    }
    let target = resolve(real, `.${sep}${p}`);
    if (o.app && !existsSync(target) && !extname(p) && req.headers.accept?.includes("text/html"))
      target = join(real, "index.html");
    // ページが指定していなくても Chrome が読みにいくアイコンは、なければ空で返す（エラーに混ぜないため）
    if (p === "/favicon.ico" && !existsSync(target)) {
      res.writeHead(204);
      return res.end();
    }
    try {
      if (!existsSync(target)) return fail(404);
      target = realpathSync(target);
      if (!inside(real, target)) return fail(404);
      if (statSync(target).isDirectory()) target = join(target, "index.html");
      if (!existsSync(target) || !statSync(target).isFile()) return fail(404);
      target = realpathSync(target);
      if (!inside(real, target)) return fail(404);
    } catch {
      return fail(404);
    }
    const type = MIME[extname(target).toLowerCase()] ?? "application/octet-stream";
    const isPage = type.startsWith("text/html");
    if (o.remote && isPage) {
      const body = Buffer.from(o.remote.page(readFileSync(target, "utf8")));
      res.writeHead(200, {
        "content-type": type,
        "cache-control": "no-store",
        "content-length": body.length,
        ...o.remote.headers(true),
      });
      return res.end(req.method === "HEAD" ? undefined : body);
    }
    const size = statSync(target).size;
    const head = {
      "content-type": type,
      "cache-control": "no-store",
      "accept-ranges": "bytes",
      // 窓の側でも断るが、ページが求めた時点で断り、macOS の許可の求めまで進ませない（Q122）
      ...(o.app && {
        "permissions-policy":
          "camera=(), microphone=(), geolocation=(), display-capture=(), usb=(), hid=(), serial=(), bluetooth=()",
      }),
      ...o.remote?.headers(false),
    };
    // 音や動画の途中から読む求め（1つの範囲だけ）
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start > end) {
        res.writeHead(416, { "content-range": `bytes */${size}` });
        return res.end();
      }
      res.writeHead(206, {
        ...head,
        "content-range": `bytes ${start}-${end}/${size}`,
        "content-length": end - start + 1,
      });
      if (req.method === "HEAD") return res.end();
      createReadStream(target, { start, end })
        .on("error", () => res.destroy())
        .pipe(res);
      return;
    }
    res.writeHead(200, { ...head, "content-length": size });
    if (req.method === "HEAD") return res.end();
    createReadStream(target)
      .on("error", () => res.destroy())
      .pipe(res);
  });
  return new Promise((ok, ng) => {
    server.once("error", ng);
    server.listen(o.port ?? 0, "127.0.0.1", () => {
      const a = server.address();
      ok({ server, port: typeof a === "object" && a ? a.port : 0 });
    });
  });
}
