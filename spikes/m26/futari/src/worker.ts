// このファイルと room.ts では console に何も書かない（部屋の番号や中身を記録に残さないため）
import { generateCode, sha256Hex } from "./shared/code.ts";
import type { CreateError } from "./shared/protocol.ts";
import { Registry } from "./registry.ts";
import { Room } from "./room.ts";
import { sourceOf } from "./source.ts";

export { Registry, Room };

export default {
  async fetch(request: Request, _env: unknown, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const { Room: rooms, Registry: registries } = (ctx as unknown as {
      exports: { Room: DurableObjectNamespace<Room>; Registry: DurableObjectNamespace<Registry> };
    }).exports;

    if (url.pathname === "/api/rooms") {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      if (!sameOrigin(request, url)) return new Response(null, { status: 403 });
      const code = generateCode();
      // 部屋は番号そのものではなくハッシュで呼び分ける
      const key = await sha256Hex(code);
      const registry = registries.getByName("all");
      const result = await registry.createRoom(sourceOf(request), key);
      if (!result.ok) {
        const body: CreateError = result.reason === "rate"
          ? { error: "rate", retryAfter: result.retryAfter }
          : { error: "rooms" };
        return Response.json(body, {
          status: result.reason === "rate" ? 429 : 503,
          headers: { "Cache-Control": "no-store" },
        });
      }
      try {
        await rooms.getByName(key).create(key);
      } catch (error) {
        await registry.releaseRoom(key);
        throw error;
      }
      // 番号は応答の本文だけで返す（URL やヘッダーには載せない）
      return Response.json({ code }, { headers: { "Cache-Control": "no-store" } });
    }

    if (url.pathname === "/ws") {
      if (!sameOrigin(request, url)) return new Response(null, { status: 403 });
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response(null, { status: 426 });
      const key = url.searchParams.get("r") ?? "";
      if (!/^[0-9a-f]{64}$/.test(key)) return new Response(null, { status: 400 });
      return rooms.getByName(key).fetch(request);
    }

    return new Response(null, { status: 404 });
  },
};

/** 自分のページからの接続だけを通す。Origin がないものも断る */
function sameOrigin(request: Request, url: URL): boolean {
  return request.headers.get("Origin") === url.origin;
}
