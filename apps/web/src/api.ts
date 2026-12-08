import type { AidcBridge, ApiResult, ChangeEvent } from "@aidc/shared";
import { useCallback, useEffect, useRef, useState } from "react";

declare global {
  interface Window {
    aidc?: AidcBridge;
  }
}

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** 実行サービスのAPIを呼ぶ。PCでは Electron の橋渡しを使う */
export async function api<T>(method: Method, path: string, body?: unknown): Promise<ApiResult<T>> {
  if (!window.aidc) throw new Error("実行サービスに接続できません（AIDCのアプリから開いてください）");
  return window.aidc.request<T>(method, path, body);
}

/** 操作が断られたときの理由。stale は「すでに対応済み・内容が更新されている」 */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly stale = false,
  ) {
    super(message);
  }
}

/** 成功した応答の本文を返す。断られたら ApiError を投げる */
export async function call<T>(method: Method, path: string, body?: unknown): Promise<T> {
  const res = await api<T | { error?: string; stale?: boolean }>(method, path, body);
  if (res.status >= 200 && res.status < 300) return res.body as T;
  const b = (res.body ?? {}) as { error?: string; stale?: boolean };
  throw new ApiError(b.error ?? `実行サービスで問題が起きました（${res.status}）`, res.status, Boolean(b.stale));
}

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** 状態の変化の知らせを受け取る */
export function useChanges(listener: (events: ChangeEvent[]) => void) {
  const ref = useRef(listener);
  ref.current = listener;
  useEffect(() => window.aidc?.onChange((events) => ref.current(events)), []);
}

/** 読み込み、関係する変化の知らせ（topics）が来たら読み直す */
export function useLive<T>(path: string | null, topics: ChangeEvent["topic"][]) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    try {
      const body = await call<T>("GET", path);
      if (n === seq.current) {
        setData(body);
        setError(undefined);
      }
    } catch (e) {
      if (n === seq.current) setError(errorText(e));
    }
  }, [path]);
  useEffect(() => {
    setData(undefined);
    void load();
  }, [load]);
  const key = topics.join(",");
  useChanges((events) => {
    if (events.some((e) => key.split(",").includes(e.topic))) void load();
  });
  return { data, error, reload: load };
}
