import { BASIC_CAPABILITIES, type Capability, type SettingsResponse } from "@aidc/shared";
import { useId } from "react";
import { useLive } from "./api.ts";
import { ToolChecks } from "./ClaudeTools.tsx";
import { capabilityLabel } from "./labels.ts";

/**
 * 社員の権限の選択。WebSearch・WebFetch、Bash、ブラウザでの確認などを縦に並べる（設定 › ツールと同じ形）。
 */
export function CapabilityChecks({ value, onChange }: { value: Capability[]; onChange(next: Capability[]): void }) {
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const appCaps = settings.data?.values["access.capabilities"].split(",");
  const id = useId();
  return (
    <ul className="cap-list compact">
      {BASIC_CAPABILITIES.map((c) => {
        // 会社全体でオフにしているものは、理由を添えて新しくは選べなくする
        const appOff = appCaps !== undefined && !appCaps.includes(c);
        const note = appOff
          ? `設定 › ツールで会社全体でオフにしています${value.includes(c) ? "（選んだものは残っています）" : ""}`
          : c === "ultracode"
            ? "1回の作業の中でサブエージェントを並列に動かします。使用量が増えます"
            : undefined;
        return (
          <li key={c}>
            <label className="cap-row">
              <input
                type="checkbox"
                className="chk"
                checked={value.includes(c)}
                disabled={appOff && !value.includes(c)}
                aria-describedby={note ? `${id}-${c}` : undefined}
                onChange={(e) => onChange(e.target.checked ? [...value, c] : value.filter((x) => x !== c))}
              />
              <span className="cap-name">{capabilityLabel(c)}</span>
            </label>
            {note && (
              <div id={`${id}-${c}`} className="cap-what">
                {note}
              </div>
            )}
          </li>
        );
      })}
      <ToolChecks value={value} onChange={onChange} />
    </ul>
  );
}
