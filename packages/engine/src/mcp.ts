import { ADVISOR_TOOLS } from "./advisor.ts";
import type { Ctx } from "./ops.ts";
import { type Caller, callTool, MANAGER_TOOLS, MEMBER_TOOLS } from "./tools.ts";

// AIDC の道具を MCP（Streamable HTTP、JSON で応答）で出す。実行ごとの合言葉で、誰の実行かを決める。

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export const PROTOCOL_VERSION = "2025-06-18";

/** 1つの JSON-RPC の要求に答える。通知（id なし）には undefined を返す */
export function handleRpc(ctx: Ctx, caller: Caller, req: RpcRequest): Record<string, unknown> | undefined {
  if (req.id === undefined || req.id === null) return undefined;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: req.id, result });
  switch (req.method) {
    case "initialize":
      return ok({
        protocolVersion:
          typeof req.params?.protocolVersion === "string" ? req.params.protocolVersion : PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "aidc", version: "1" },
      });
    case "tools/list":
      return ok({
        tools: caller.role === "manager" ? MANAGER_TOOLS : caller.role === "advisor" ? ADVISOR_TOOLS : MEMBER_TOOLS,
      });
    case "tools/call": {
      const name = String(req.params?.name ?? "");
      const args = (req.params?.arguments ?? {}) as Record<string, unknown>;
      const res = callTool(ctx, caller, name, args);
      return ok({ content: [{ type: "text", text: res.text }], isError: Boolean(res.isError) });
    }
    case "ping":
      return ok({});
    default:
      return { jsonrpc: "2.0", id: req.id, error: { code: -32601, message: `未対応の要求です：${req.method}` } };
  }
}
