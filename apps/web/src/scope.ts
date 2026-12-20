import { type GithubConnectionView, PACKAGE_LANGUAGES, type SettingsValues } from "@aidc/shared";

// 使い方 › AIDC が動ける範囲（Q116）の、操作ごとのいまの状態。設定 › アクセス権限と同じ値から決める

/** いまの設定から、操作ごとに使えるかを決める */
export function scopeState(values: SettingsValues, gh?: GithubConnectionView) {
  const caps = values["access.capabilities"].split(",").filter(Boolean);
  const external = values["access.external"];
  const sendOff = external === "none";
  // ライブラリの取得（Q117）はコマンド実行と合わせて使い、外部への送信を止めると使わない
  const packages = caps.includes("packages") && caps.includes("command") && !sendOff;
  // 柵の会社全体の既定（Q124）。広い柵は外部への送信が「権限のとおり」のときだけ、どこへでも通信できる
  const fence = values["access.fence"] === "standard" ? "standard" : "wide";
  return {
    external,
    fence,
    open: fence === "wide" && external === "all",
    command: caps.includes("command"),
    web: caps.includes("web") && !sendOff,
    browser: caps.includes("browser"),
    packages,
    // iOS での確認（Q119）は、手元のサーバー（ライブラリの取得）と合わせて使う
    ios: caps.includes("ios") && packages,
    languages: PACKAGE_LANGUAGES.filter((l) => (values["access.packages"] ?? "").split(",").includes(l.id)).map(
      (l) => l.label,
    ),
    /** 足した置き場の数（Q118） */
    hosts: (values["access.packageHosts"] ?? "").split(",").filter(Boolean).length,
    github: !!gh?.registered && caps.includes("github") && !sendOff,
    services: !sendOff,
    /** 社員に使わせてよい Claude Code の道具の数（Q125。種類ごとの「すべて」も1つと数える） */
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
