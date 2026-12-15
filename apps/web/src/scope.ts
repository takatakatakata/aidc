import type { GithubConnectionView, SettingsValues } from "@aidc/shared";

// 使い方 › AIDC が動ける範囲（Q116）の、操作ごとのいまの状態。設定 › アクセス権限と同じ値から決める

/** いまの設定から、操作ごとに使えるかを決める */
export function scopeState(values: SettingsValues, gh?: GithubConnectionView) {
  const caps = values["access.capabilities"].split(",").filter(Boolean);
  const external = values["access.external"];
  const sendOff = external === "none";
  return {
    external,
    command: caps.includes("command"),
    web: caps.includes("web") && !sendOff,
    browser: caps.includes("browser"),
    github: !!gh?.registered && caps.includes("github") && !sendOff,
    services: !sendOff,
  };
}

export type ScopeState = ReturnType<typeof scopeState>;
