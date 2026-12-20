// Claude Code の版が変わったことを起動時に見つけ、接続を確かめて、設定 › Claude Code と業務履歴に残す（要件定義書 Q034）
import type { AgentConnector } from "@aidc/agent";
import type { Engine } from "@aidc/engine";
import type { AgentVersionCheck } from "@aidc/shared";
import type { Store } from "@aidc/store";

/** Claude Code の版を覚えておく設定の鍵 */
export const CLAUDE_VERSION_KEY = "agent.claudeVersion";
export const AGENT_CHECK_KEY = "agent.versionCheck";

export async function checkAgentVersion(agent: AgentConnector, store: () => Store, engine: () => Engine) {
  if (agent.mode !== "claude-code") return;
  const status = await agent.status();
  if (!status.version) return;
  const previous = store().getSetting(CLAUDE_VERSION_KEY);
  if (previous === status.version) return;
  store().setSetting(CLAUDE_VERSION_KEY, status.version);
  if (!previous) return;
  const check: AgentVersionCheck = {
    version: status.version,
    previous,
    checkedAt: new Date().toISOString(),
    available: status.available,
    detail: status.detail,
  };
  store().setSetting(AGENT_CHECK_KEY, JSON.stringify(check));
  engine().recordData(
    "agent_version_changed",
    `Claude Code の版が ${previous} から ${status.version} に変わりました。接続を確かめました：${status.available ? "使えます" : `使えません（${status.detail}）`}`,
    check,
  );
  engine().bus.emit({ topic: "settings" });
}

export function agentCheckOf(store: Store): AgentVersionCheck | null {
  const raw = store.getSetting(AGENT_CHECK_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as AgentVersionCheck;
  } catch {
    return null;
  }
}
