import type { ExpoAccountView, ExpoInfo, ExpoPreview } from "@aidc/shared";
import qrcode from "qrcode-generator";
import { useId, useMemo, useRef, useState } from "react";
import { call, errorText, useLive } from "./api.ts";
import { useUnsaved } from "./context.tsx";
import { when } from "./labels.ts";
import { Field } from "./Projects.tsx";
import { isPhone } from "./phone.ts";
import { ToolSection } from "./ToolSection.tsx";
import { Notice, SectionHead } from "./ui.tsx";

// Expo Go に届ける（要件 Q122 (8)・Q112）。プロジェクトの詳細の項目と、設定 › ツールの Expo の接続

const mb = (bytes: number) =>
  bytes < 100_000 ? `${Math.max(1, Math.round(bytes / 1000))}KB` : `${(bytes / 1e6).toFixed(1)}MB`;

/** QRコード（白地に黒。カメラで読み取れるよう、周りに余白を取る） */
function Qr({ text, label }: { text: string; label: string }) {
  const cells = useMemo(() => {
    const q = qrcode(0, "M");
    q.addData(text);
    q.make();
    const n = q.getModuleCount();
    const dark: [number, number][] = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) dark.push([c, r]);
    return { n, dark };
  }, [text]);
  return (
    <svg
      className="expo-qr"
      viewBox={`-4 -4 ${cells.n + 8} ${cells.n + 8}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
    >
      <rect x={-4} y={-4} width={cells.n + 8} height={cells.n + 8} fill="#fff" />
      {cells.dark.map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width={1} height={1} fill="#000" />
      ))}
    </svg>
  );
}

/** 送る前に示すもの。承認すると、この中身を送る */
function PreviewCard({ p, phone }: { p: ExpoPreview; phone: boolean }) {
  return (
    <dl className="kv expo-preview">
      <dt>送るもの</dt>
      <dd>
        「{p.title}」を iPhone 用にビルドしたファイル {p.files}個（{mb(p.bytes)}）。成果のほかのファイルは送りません。
      </dd>
      <dt>送り先</dt>
      <dd>
        Expo のアカウント「{p.account}」のプロジェクト「{p.slug}」{p.create && "（初めてなので、Expo の側に作ります）"}
      </dd>
      <dt>だれが取れるか</dt>
      <dd>
        Expo Go
        で開けるのは、このアカウントだけです。ただし、開くためのリンクやQRコードを知っている人は、ログインなしで中身を取れます。
      </dd>
      {p.install && (
        <>
          <dt>公開用のツール</dt>
          <dd>
            Expo の公式の道具（eas-cli {p.install.version}、約{p.install.mb}MB）を、初めにこの Mac に入れます（npm
            の公式の置き場から）。
          </dd>
        </>
      )}
      {p.replaces && (
        <>
          <dt>前に公開したもの</dt>
          <dd>削除して、これに置き換えます。</dd>
        </>
      )}
      {phone && (
        <>
          <dt>本人確認</dt>
          <dd>承認するときに、Face ID などで本人を確認します。</dd>
        </>
      )}
    </dl>
  );
}

/** プロジェクトの詳細の「Expo に公開」。Expo のアプリがなければ出さない */
export function ExpoSection({ projectId }: { projectId: string }) {
  const res = useLive<ExpoInfo>(`/api/projects/${projectId}/expo`, ["tryout", "projects", "settings"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [stopping, setStopping] = useState(false);
  const info = res.data;
  if (!info?.app) return null;
  const pc = !isPhone();
  const { job, published, blocked } = info;
  const base = `/api/projects/${projectId}/expo`;
  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    }
    await res.reload();
    setBusy(false);
  };
  const prepare = () => act(() => call("POST", `${base}/prepare`));
  const working = job && job.state !== "failed" && job.state !== "ready";

  return (
    <section className="pd-sec expo" aria-label="Expo に公開">
      <SectionHead
        title="Expo に公開"
        note="外部のサービス Expo に公開し、iPhone・iPad の Expo Go で開きます。"
        more="PCが止まっていても開け、Web 版ではなく iPhone 用のアプリとして動きます。公開のたびに、送るものを示して承認を求めます。"
      />
      <Notice text={error} />
      {published && !working && (
        <div className="expo-published">
          <p>
            {when(published.publishedAt)}に公開しました{published.by ? `（${published.by}から）` : ""}。
          </p>
          {pc ? (
            <div className="expo-open">
              <Qr text={published.link} label={`「${published.title}」を Expo Go で開くQRコード`} />
              <p className="small">
                iPhone のカメラでQRコードを読み取ると、Expo Go で開きます。Expo Go の PROJECTS の「{published.slug}
                」からも開けます。
              </p>
            </div>
          ) : (
            <div className="try-acts">
              <a className="btn" href={published.link}>
                Expo Go で開く
              </a>
              <span className="muted small">Expo Go の PROJECTS の「{published.slug}」からも開けます。</span>
            </div>
          )}
          {stopping ? (
            <section className="expo-stop" aria-label="公開をやめる">
              <p>
                公開をやめると、リンク・QRコード・PROJECTS
                から新しく開けなくなります。ただし、次のものは削除できません。
              </p>
              <ul>
                <li>
                  一度開いた端末に残っているコピー（Expo Go が「残っているコピーを使うか」を聞き、選ぶと開けます）
                </li>
                <li>やめる前に、リンクやQRコードから取られた中身</li>
              </ul>
              <p className="muted small">
                Expo の側のプロジェクト「{published.slug}」は残ります。削除するときは、Expo のサイトで行ってください。
              </p>
              <div className="try-acts">
                <button
                  type="button"
                  className="btn danger"
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await call("DELETE", base);
                      setStopping(false);
                    })
                  }
                >
                  公開をやめる
                </button>
                <button type="button" className="btn" onClick={() => setStopping(false)}>
                  やめない
                </button>
              </div>
            </section>
          ) : (
            !job && (
              <div className="try-acts">
                <button
                  type="button"
                  className="btn"
                  onClick={() => void prepare()}
                  disabled={busy || Boolean(blocked)}
                >
                  再公開
                </button>
                <button type="button" className="btn" onClick={() => setStopping(true)} disabled={busy}>
                  公開をやめる…
                </button>
              </div>
            )
          )}
        </div>
      )}
      {job?.state === "building" && (
        <div className="try-acts">
          <p role="status">「{info.app.title}」を iPhone 用にビルドしています</p>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void act(() => call("DELETE", `${base}/job`))}
          >
            中止
          </button>
        </div>
      )}
      {job?.state === "publishing" && (
        <p role="status">
          Expo に公開しています（初めて公開するときは、公開の道具を入れるため数分かかることがあります）
        </p>
      )}
      {job?.state === "stopping" && <p role="status">公開をやめています</p>}
      {job?.state === "ready" && job.preview && (
        <section className="expo-confirm" aria-label="送信前の確認">
          <h4 className="sub-h">送信前に確認してください</h4>
          <PreviewCard p={job.preview} phone={!pc} />
          <div className="try-acts">
            <button
              type="button"
              className="btn primary"
              disabled={busy}
              onClick={() => void act(() => call("POST", `${base}/publish`, { preview: job.preview?.id }))}
            >
              承認して公開
            </button>
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void act(() => call("DELETE", `${base}/job`))}
            >
              キャンセル
            </button>
          </div>
        </section>
      )}
      {job?.state === "failed" && (
        <div className="try-failed" role="alert">
          <p>公開できませんでした：{job.error}</p>
          {job.log && (
            <details>
              <summary>出力</summary>
              <pre>{job.log}</pre>
            </details>
          )}
        </div>
      )}
      {!published && (!job || job.state === "failed") && (
        <>
          {blocked && <p className="muted small">{blocked}</p>}
          <div className="try-acts">
            <button type="button" className="btn" onClick={() => void prepare()} disabled={busy || Boolean(blocked)}>
              Expo に公開
            </button>
          </div>
        </>
      )}
      {published && job?.state === "failed" && !blocked && (
        <div className="try-acts">
          <button type="button" className="btn" onClick={() => void prepare()} disabled={busy}>
            再公開
          </button>
        </div>
      )}
    </section>
  );
}

const TOKEN_STEPS = [
  "Expo のサイト（expo.dev）に、iPhone の Expo Go と同じアカウントでログインします。",
  "アカウントの設定（Account settings）の「Access tokens」で、トークンを作ります（名前は AIDC など）。",
  "表示されたトークンをコピーして、ここに貼り付けます（トークンは一度しか表示されません）。",
];

const EXPO_STEPS = [
  "Expo のサイト（expo.dev）でアカウントを作ります。",
  "iPhone に App Store の Expo Go を入れ、同じアカウントでログインします。",
  "下の「トークンの作り方」に沿ってトークンを作成して貼り付け、登録します。",
  "プロジェクトの詳細の「Expo に公開」で使います（社員は使えません）。",
];

/** 設定 › ツールの「Expo」（Q112・Q122 (8)、v0.117 でアクセス権限から移した。PCでだけ変えられる） */
export function ExpoSettings() {
  const view = useLive<ExpoAccountView>("/api/connections/expo", ["settings"]);
  const v = view.data;
  return (
    <ToolSection
      id="expo"
      title="Expo"
      ready={v ? v.registered && v.status.ok !== false : undefined}
      purpose="Expo のアプリの公開と、iPhone の Expo Go での表示に使います。"
      more="プロジェクトの詳細の「Expo に公開」で使います。使うのは CEO の操作だけで、社員は使えません。トークンはこの Mac のキーチェーンに暗号化して保存し、AI・保存データ・記録・画面には出しません。"
      steps={EXPO_STEPS}
    >
      <Notice text={view.error} />
      {v && <ExpoForm v={v} onSaved={() => void view.reload()} />}
    </ToolSection>
  );
}

function ExpoForm({ v, onSaved }: { v: ExpoAccountView; onSaved(): void }) {
  const tokenId = useId();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const [need, setNeed] = useState(false);
  const tokenRef = useRef<HTMLInputElement>(null);
  useUnsaved(Boolean(token));
  const pc = !isPhone();
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    setError(undefined);
    setDone(undefined);
    try {
      await fn();
      if (ok) setDone(ok);
      onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const s = v.status;
  return (
    <>
      {!v.vaultAvailable && (
        <p className="conn-bad">このPCでは認証情報を暗号化して保存できないため、接続を登録できません。</p>
      )}
      {v.registered && (
        <dl className="kv conn-status">
          <dt>アカウント</dt>
          <dd>{v.account}</dd>
          <dt>トークン</dt>
          <dd className="mono">{v.tokenHint}</dd>
          <dt>確認結果</dt>
          <dd>
            {s.checkedAt ? (
              <>
                {s.ok ? "接続済み" : <span className="conn-bad">{s.error ?? "接続できません"}</span>}
                <span className="muted small">（{when(s.checkedAt)}に確認）</span>
              </>
            ) : (
              <span className="muted">未確認</span>
            )}
          </dd>
          <dt>公開用のツール</dt>
          <dd>{v.toolInstalled ? "インストール済み" : "初めて公開するときにインストールします（約160MB）"}</dd>
        </dl>
      )}
      <Notice text={error} />
      {done && (
        <p role="status" className="small">
          {done}
        </p>
      )}
      {pc ? (
        <>
          <Field
            label={v.registered ? "トークンの差し替え" : "トークン"}
            id={tokenId}
            help="登録時に、Expo への接続とアカウントを確認します。"
          >
            <div>
              <input
                id={tokenId}
                ref={tokenRef}
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={token}
                onChange={(e) => setToken(e.target.value)}
              />
              <details className="token-steps">
                <summary>トークンの作り方</summary>
                <ol>
                  {TOKEN_STEPS.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ol>
              </details>
            </div>
          </Field>
          <div className="try-acts">
            <button
              type="button"
              className="btn primary"
              disabled={busy || !v.vaultAvailable}
              onClick={() => {
                setNeed(!token.trim());
                if (!token.trim()) return tokenRef.current?.focus();
                void run(async () => {
                  await call("POST", "/api/connections/expo", { token: token.trim(), version: v.version });
                  setToken("");
                }, "登録しました");
              }}
            >
              {v.registered ? "差し替え" : "登録"}
            </button>
            {v.registered && (
              <>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void run(() => call("POST", "/api/connections/expo/check"))}
                >
                  接続を確認
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => setRemoving(true)}>
                  接続を削除
                </button>
              </>
            )}
          </div>
          {need && !token.trim() && (
            <p className="need-text" role="alert">
              トークンを入力してください
            </p>
          )}
          {removing && (
            <section className="expo-stop" aria-label="Expo の接続を削除">
              <p>
                トークンをキーチェーンから削除します。公開したものは Expo に残り、AIDC
                から「公開をやめる」ことができなくなります。先に、プロジェクトごとに公開をやめてください。
              </p>
              <div className="try-acts">
                <button type="button" className="btn" onClick={() => setRemoving(false)}>
                  キャンセル
                </button>
                <button
                  type="button"
                  className="btn danger-fill"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await call("DELETE", "/api/connections/expo");
                      setRemoving(false);
                    })
                  }
                >
                  削除する
                </button>
              </div>
            </section>
          )}
        </>
      ) : (
        <p className="muted small">登録と変更は、PCで行います。</p>
      )}
    </>
  );
}
