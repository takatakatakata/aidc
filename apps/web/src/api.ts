import type { AidcBridge, ApiResult } from "@aidc/shared";

declare global {
  interface Window {
    aidc?: AidcBridge;
  }
}

/** 実行サービスのAPIを呼ぶ。PCでは Electron の橋渡しを使う */
export async function api<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<ApiResult<T>> {
  if (!window.aidc) throw new Error("実行サービスに接続できません（AIDCのアプリから開いてください）");
  return window.aidc.request<T>(method, path, body);
}
