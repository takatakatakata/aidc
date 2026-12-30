import {
  cronToForm,
  DOW,
  describeCron,
  formatRun,
  formToCron,
  HOURLY_EVERY,
  HOURLY_MINUTES,
  parseCron,
  SCHEDULE_MODES,
  SCHEDULE_TIMEZONES,
  type Schedule,
  type ScheduleForm,
  type ScheduleMode,
  upcomingRuns,
} from "@aidc/shared";
import { useState } from "react";
import { WithMore } from "./ui.tsx";

// 定期実行の設定（要件「定期実行の設定」）。フォーム（時間ごと・毎日・毎週・毎月）かCron式で設定し、
// 入力中は説明・Cron式・次回から3回分の予定を示す。フォームとCronは相互に切り替えられる

const HOURS = Array.from({ length: 24 }, (_, i) => i);

export function ScheduleEditor({ value, onChange }: { value: Schedule; onChange(s: Schedule): void }) {
  const s = value;
  const f = s.form;
  /** Cronからフォームに切り替えようとしたが、式がフォームで表せないとき（切り替え先） */
  const [pending, setPending] = useState<ScheduleMode>();
  const setForm = (patch: Partial<ScheduleForm>) => {
    setPending(undefined);
    const form = { ...f, ...patch };
    onChange({ ...s, form, cron: formToCron(form) });
  };
  const set = (patch: Partial<Schedule>) => onChange({ ...s, ...patch });

  const switchMode = (to: ScheduleMode, force = false) => {
    setPending(undefined);
    if (to === f.mode) return;
    if (to === "cron") return setForm({ mode: "cron", cron: formToCron(f) || f.cron });
    if (f.mode === "cron" && !force) {
      const parsed = cronToForm(f.cron);
      if (!parsed) return setPending(to);
      // 式の内容をフォームに読み込んで切り替える。毎日の式を「毎週」で開くときは、すべての曜日を選ぶ
      return setForm({
        ...parsed,
        mode: to,
        ...(parsed.mode === "daily" && to === "weekly" ? { days: [0, 1, 2, 3, 4, 5, 6] } : {}),
      });
    }
    setForm({ mode: to });
  };

  const cron = formToCron(f);
  const parsed = parseCron(cron);
  const runs = parsed.ok ? upcomingRuns({ ...s, cron }, 3) : [];
  const asForm = f.mode === "cron" ? cronToForm(f.cron) : undefined;
  const time = (
    <input
      type="time"
      className="in"
      aria-label="時刻"
      value={f.time}
      step={60}
      onChange={(e) => setForm({ time: e.target.value || "09:00" })}
    />
  );

  return (
    <div className="sc">
      <fieldset className="sc-modes" aria-label="繰り返し方">
        {SCHEDULE_MODES.map(([k, label]) => (
          <button
            key={k}
            type="button"
            className={k === f.mode ? "sc-mode-btn on" : "sc-mode-btn"}
            aria-pressed={k === f.mode}
            onClick={() => switchMode(k)}
          >
            {label}
          </button>
        ))}
      </fieldset>
      <div className="sc-mode">
        {f.mode === "hourly" && (
          <>
            <div className="sc-row">
              <span className="sc-lab">間隔</span>
              <select
                className="in"
                aria-label="間隔"
                value={f.every}
                onChange={(e) => setForm({ every: Number(e.target.value) })}
              >
                {HOURLY_EVERY.map((n) => (
                  <option key={n} value={n}>
                    {n}時間ごと
                  </option>
                ))}
              </select>
              <select
                className="in"
                aria-label="実行する分"
                value={f.minute}
                onChange={(e) => setForm({ minute: Number(e.target.value) })}
              >
                {HOURLY_MINUTES.map((n) => (
                  <option key={n} value={n}>
                    {n}分
                  </option>
                ))}
              </select>
            </div>
            <div className="sc-row">
              <span className="sc-lab">時間帯</span>
              <select
                className="in"
                aria-label="時間帯の始め"
                value={f.from}
                onChange={(e) => setForm({ from: Number(e.target.value) })}
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {h}:00
                  </option>
                ))}
              </select>
              <span>〜</span>
              <select
                className="in"
                aria-label="時間帯の終わり"
                value={f.to}
                onChange={(e) => setForm({ to: Number(e.target.value) })}
              >
                {HOURS.map((h) => (
                  <option key={h} value={h}>
                    {h}:00
                  </option>
                ))}
              </select>
            </div>
          </>
        )}
        {f.mode === "daily" && (
          <div className="sc-row">
            <span className="sc-lab">時刻</span>
            {time}
          </div>
        )}
        {f.mode === "weekly" && (
          <>
            <div className="sc-row">
              <span className="sc-lab">曜日</span>
              <fieldset className="sc-days" aria-label="曜日">
                {[1, 2, 3, 4, 5, 6, 0].map((d) => {
                  const on = f.days.includes(d);
                  return (
                    <button
                      key={d}
                      type="button"
                      className={on ? "sc-day on" : "sc-day"}
                      aria-pressed={on}
                      onClick={() =>
                        setForm({
                          days: on ? (f.days.length > 1 ? f.days.filter((x) => x !== d) : f.days) : [...f.days, d],
                        })
                      }
                    >
                      {DOW[d]}
                    </button>
                  );
                })}
              </fieldset>
            </div>
            <div className="sc-row">
              <span className="sc-lab">時刻</span>
              {time}
            </div>
          </>
        )}
        {f.mode === "monthly" && (
          <>
            <div className="sc-row">
              <span className="sc-lab">日</span>
              <select
                className="in"
                aria-label="日"
                value={String(f.dom)}
                onChange={(e) => setForm({ dom: e.target.value === "L" ? "L" : Number(e.target.value) })}
              >
                {Array.from({ length: 28 }, (_, i) => i + 1).map((d) => (
                  <option key={d} value={d}>
                    {d}日
                  </option>
                ))}
                <option value="L">末日</option>
              </select>
              <span className="sc-lab sc-lab-in">時刻</span>
              {time}
            </div>
            <p className="sc-help">29日〜31日がない月もあるため、月末に実行するときは「末日」を選びます。</p>
          </>
        )}
        {f.mode === "cron" && (
          <>
            <div className="sc-row">
              <label className="sc-lab" htmlFor="sc-cron">
                Cron式
              </label>
              <input
                id="sc-cron"
                type="text"
                className="in sc-cron"
                value={f.cron}
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
                placeholder="例：0 9 * * 1-5"
                onChange={(e) => setForm({ cron: e.target.value })}
              />
            </div>
            <WithMore more="曜日は0か7が日曜です。日に L と書くと末日になります。">
              <p className="sc-help">分・時・日・月・曜日の順に、スペースで区切って書きます。</p>
            </WithMore>
          </>
        )}
      </div>
      <div className="sc-prev" aria-live="polite">
        {pending ? (
          <div className="sc-warn" role="alert">
            このCron式はフォームの選択肢では表せません。フォームに切り替えると、前にフォームで選んでいた内容に戻ります。
            <button type="button" className="sc-link" onClick={() => switchMode(pending, true)}>
              フォームに切り替える
            </button>
          </div>
        ) : !parsed.ok ? (
          <div className="sc-err" role="alert">
            {parsed.err}
          </div>
        ) : (
          <>
            <div className="sc-sum">
              <span className="strong">{describeCron(parsed)}</span>
              {f.mode === "cron" ? (
                asForm ? (
                  <button type="button" className="sc-link" onClick={() => switchMode(asForm.mode ?? "daily")}>
                    フォームで編集
                  </button>
                ) : (
                  <span className="sc-code">フォームでは表せない式です</span>
                )
              ) : (
                <>
                  <span className="sc-code">{cron}</span>
                  <button type="button" className="sc-link" onClick={() => switchMode("cron")}>
                    Cron式で編集
                  </button>
                </>
              )}
            </div>
            <div className="sc-next">
              <span className="sc-lab">次回からの予定</span>
              {runs.length ? (
                <ol>
                  {runs.map((r) => (
                    <li key={r}>{formatRun(r, s.tz)}</li>
                  ))}
                </ol>
              ) : (
                <span className="muted">終了条件までに実行される回はありません</span>
              )}
            </div>
          </>
        )}
      </div>
      <div className="sc-common">
        <div className="sc-row">
          <label className="sc-lab" htmlFor="sc-tz">
            タイムゾーン
          </label>
          <select id="sc-tz" className="in" value={s.tz} onChange={(e) => set({ tz: e.target.value })}>
            {SCHEDULE_TIMEZONES.map(([v, t]) => (
              <option key={v} value={v}>
                {t}
              </option>
            ))}
          </select>
        </div>
        <div className="sc-row">
          <label className="sc-lab" htmlFor="sc-start">
            開始日
          </label>
          <input
            id="sc-start"
            type="date"
            className="in"
            value={s.start}
            onChange={(e) => set({ start: e.target.value })}
          />
        </div>
        <div className="sc-row">
          <label className="sc-lab" htmlFor="sc-end">
            終了
          </label>
          <select
            id="sc-end"
            className="in"
            value={s.end}
            onChange={(e) => set({ end: e.target.value as Schedule["end"] })}
          >
            <option value="none">しない</option>
            <option value="date">日付で終了</option>
            <option value="count">回数で終了</option>
          </select>
          {s.end === "date" && (
            <input
              type="date"
              className="in"
              aria-label="終了日"
              value={s.until}
              onChange={(e) => set({ until: e.target.value })}
            />
          )}
          {s.end === "count" && (
            <span className="sc-cnt">
              <input
                type="number"
                className="in"
                aria-label="回数"
                min={1}
                max={999}
                inputMode="numeric"
                value={s.count}
                onChange={(e) => set({ count: Number(e.target.value) })}
              />
              回（初回を含む）
            </span>
          )}
        </div>
        <div className="sc-row">
          <label className="sc-lab" htmlFor="sc-missed">
            予定を逃したとき
          </label>
          <select
            id="sc-missed"
            className="in"
            value={s.missed}
            onChange={(e) => set({ missed: e.target.value as Schedule["missed"] })}
          >
            <option value="skip">その回はスキップ</option>
            <option value="catchup">復帰後に1回だけ実行</option>
          </select>
        </div>
      </div>
    </div>
  );
}
