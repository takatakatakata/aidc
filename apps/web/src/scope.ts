import type { GithubConnectionView, SettingsValues } from "@aidc/shared";

// 使い方 › AIDC が動ける範囲（Q116）の、操作ごとのいまの状態。設定 › Claude Code と設定 › アクセス権限と同じ値から決める

/** いまの設定から、操作ごとに使えるかを決める */
export function scopeState(values: SettingsValues, gh?: GithubConnectionView) {
  const caps = values["access.capabilities"].split(",").filter(Boolean);
  const external = values["access.external"];
  const sendOff = external === "none";
  const command = caps.includes("command");
  // サンドボックスの会社全体の既定（Q124）。サンドボックス「広い」は外部への送信が「権限のとおり」のときだけ、どこへでも通信できる
  const fence = values["access.fence"] === "standard" ? "standard" : "wide";
  return {
    external,
    fence,
    open: fence === "wide" && external === "all",
    command,
    /** コマンドから外へ通信できるか（サンドボックス「作業フォルダだけ」ではCEOが確認で許した通信先だけ。v0.108） */
    net: command && !sendOff,
    /** 手元のサーバー（Q117）。サンドボックス「広い」とサンドボックスなしで、Bash と合わせて使える */
    servers: command && fence === "wide",
    web: caps.includes("web") && !sendOff,
    browser: caps.includes("browser"),
    // iOS での確認（Q119）は、Bash と合わせて使う（サンドボックス「広い」かサンドボックスなしのプロジェクトで）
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
