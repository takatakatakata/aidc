import type { GithubConnectionView, SettingsValues } from "@aidc/shared";

// 使い方 › 操作（Q116）の、操作ごとのいまの状態。設定 › 権限と設定 › ツールと同じ値から決める

/** いまの設定から、操作ごとに使えるかを決める */
export function scopeState(values: SettingsValues, gh?: GithubConnectionView) {
  const caps = values["access.capabilities"].split(",").filter(Boolean);
  const external = values["access.external"];
  const sendOff = external === "none";
  const command = caps.includes("command");
  // サンドボックスの会社全体の既定（Q124）。サンドボックス「標準」は外部送信の制限が「権限に従う」のときだけ、どこへでも通信できる
  const fence = values["access.fence"] === "standard" ? "standard" : "wide";
  return {
    external,
    fence,
    open: fence === "wide" && external === "all",
    command,
    /** コマンドから外へ通信できるか（サンドボックス「強化」ではCEOが確認で許した通信先だけ。v0.108） */
    net: command && !sendOff,
    /** ローカルサーバー（Q117）。サンドボックス「標準」とサンドボックスなしで、Bash と合わせて使える */
    servers: command && fence === "wide",
    web: caps.includes("web") && !sendOff,
    browser: caps.includes("browser"),
    // iOS での確認（Q119）は、Bash と合わせて使う（サンドボックス「標準」かサンドボックスなしのプロジェクトで）
    ios: caps.includes("ios") && command,
    github: !!gh?.registered && caps.includes("github") && !sendOff,
    /** 社員に使わせてよいスキル・プラグイン・MCP の数（Q125。種類ごとの「すべて」も1つと数える） */
    claudeTools: (() => {
      try {
        return (JSON.parse(values["access.claudeTools"] ?? "[]") as string[]).length;
      } catch {
        return 0;
      }
    })(),
  };
}

export type ScopeState = ReturnType<typeof scopeState>;
