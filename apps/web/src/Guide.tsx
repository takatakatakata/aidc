import {
  type AccessDestination,
  GITHUB_LEVEL_LABEL,
  type GithubConnectionView,
  type IosStatus,
  type SettingsResponse,
} from "@aidc/shared";
import { fenceText } from "./AccessTab.tsx";
import { useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { currentLayout } from "./phone.ts";
import { type ScopeState, scopeState } from "./scope.ts";
import { Notice, Sheet } from "./ui.tsx";

// 使い方（要件 Q116）。初めの項目「AIDC が動ける範囲」に、社員がどこで何をできるかの図と、
// 操作ごとのいまの状態（設定 › アクセス権限と同じ値）を示す。仕組みを広げたときは図と表を合わせて直す。

export function GuideSheet({ onBack }: { onBack?: () => void }) {
  const { nav } = useApp();
  return (
    <Sheet title="使い方" sub="AIDC の仕組みと、社員（AI）にできること" onClose={nav.close} onBack={onBack} wide>
      <Scope />
    </Sheet>
  );
}

function Scope() {
  const { nav } = useApp();
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const gh = useLive<GithubConnectionView>("/api/connections/github", ["settings", "org"]);
  const dest = useLive<AccessDestination[]>("/api/access/destinations", ["inbox", "projects"]);
  const values = settings.data?.values;
  const st = values ? scopeState(values, gh.data) : undefined;
  const ios = useLive<IosStatus>(st?.ios ? "/api/ios" : null, ["settings"]);
  return (
    <section className="section" aria-labelledby="guide-scope">
      <h3 id="guide-scope">AIDC が動ける範囲</h3>
      <p>
        社員（AI）は、すべてこの Mac の上で動きます。仮想の機械ではなく、Mac に入っている Node.js や Python
        をそのまま使います。そのうえで、社員が自分でできることと、AIDC
        が代わりに行うことを分け、どちらにも制限を付けています。
      </p>
      <ScopeDiagram state={st} githubRegistered={gh.data?.registered} />
      <h4 className="sub-h">操作ごとの範囲といまの状態</h4>
      <div className="table-scroll">
        <table className="t scope-table">
          <thead>
            <tr>
              <th>操作</th>
              <th>どこで、どう動くか</th>
              <th>いまの状態</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>ファイルの読み書き</td>
              <td>
                社員が自分で行います。書けるのは作業フォルダ（プロジェクトで専用フォルダを選んだときは、その中）だけです。外のファイルは読めますが、書き換えられません。
              </td>
              <td>常に使えます</td>
            </tr>
            <tr>
              <td>コマンド実行</td>
              <td>
                sandbox（macOS
                の機能で付ける柵）の中で動きます。柵の広さは、会社全体の既定とプロジェクトごとに選べます。いまの柵：書けるのは作業フォルダだけで、外への通信とサーバーの待ち受けは、ライブラリの取得を持つ社員だけができます。広い柵：ホームフォルダ・Homebrew・アプリケーションのフォルダにも書け、どこへでも通信でき、サーバーを立てられます。柵なし：柵の外で動き、コマンドのたびにCEOの確認か自動の審査を通ります（プロジェクトごとにだけ選べます）。どの柵でも、AIDC
                の合言葉と保存データ、ほかのプロジェクト、ログイン情報の置き場（~/.ssh など）は読ませません。
              </td>
              <td>
                {st && (st.command ? `使えます（権限を持つ社員。既定の柵：${fenceText(st.fence)}）` : "止めています")}
              </td>
            </tr>
            <tr>
              <td>ライブラリの取得と手元のサーバー</td>
              <td>
                いまの柵で、コマンド実行と合わせて使います。選んだ言語のライブラリの置き場にだけ通信して、ライブラリを入れます（広い柵では、この権限によらずどこへでも通信できます）。サーバーはこの
                Mac の中だけの住所（127.0.0.1）で立てられ、外からつながる住所で立てたものは AIDC
                が止めます。サーバーからは、この Mac の中のほかのサーバーにもつながるため、AIDC
                の合言葉や保存データは読ませません。
              </td>
              <td>{st && packagesText(st)}</td>
            </tr>
            <tr>
              <td>道具や置き場が足りないとき</td>
              <td>
                言語や道具がこの Mac に無いときは、部長が「この Mac
                への導入」を申請します。あなたが入れて「入れた」を押すと、AIDC
                が確かめて作業が続きから進みます。広い柵では、社員が Homebrew
                で入れることを、柵の外での実行としてCEOに確認してきます。いまの柵でライブラリの置き場で止まったときは、部長が「置き場の追加」を申請し、PCで承認すると通信できるようになります。
              </td>
              <td>{st && (st.hosts ? `足した置き場 ${st.hosts}か所` : "足した置き場はありません")}</td>
            </tr>
            <tr>
              <td>Claude Code の道具</td>
              <td>
                あなたが Claude Code に入れたスキル・プラグイン・MCP のうち、設定 ›
                アクセス権限で使わせてよいと選んだものを、役割と社員ごとに付けます。種類ごとの「すべて」を選ぶと、あとから入れたものもそのまま使わせます。AIDC
                は名前だけを読み、あなたのフック・許可の決まり・CLAUDE.md は社員に混ぜません。MCP
                とプラグインは、外部への送信を「権限のとおり」にしているときだけ使えます。
              </td>
              <td>{st && (st.claudeTools ? `使わせてよいもの ${st.claudeTools}つ` : "選んでいません")}</td>
            </tr>
            <tr>
              <td>Web検索・閲覧</td>
              <td>社員が自分で、検索サービスと Web のページにつなぎます。</td>
              <td>{st && (st.web ? "使えます（権限を持つ社員）" : "止めています")}</td>
            </tr>
            <tr>
              <td>外部サービスの閲覧</td>
              <td>利用申請で承認したサービスのページだけを、承認したプロジェクトの間読みます。</td>
              <td>
                {st &&
                  (!st.services
                    ? "止めています"
                    : dest.data?.length
                      ? `承認したもの ${dest.data.length}件`
                      : "承認したものはありません")}
              </td>
            </tr>
            <tr>
              <td>ブラウザでの確認</td>
              <td>
                AIDC が sandbox の外で Chrome を開きます。開けるのは、作業フォルダのファイル（AIDC がこの Mac
                の中だけの住所で配る）と、社員が立てたサーバーだけです。ほかの通信はすべて止めます。
              </td>
              <td>{st && (st.browser ? "使えます（権限を持つ社員）" : "止めています")}</td>
            </tr>
            <tr>
              <td>iOS での確認</td>
              <td>
                AIDC が sandbox の外で、この Mac の iOS シミュレーターを動かし、社員が Expo
                で作ったアプリを開きます。端末は毎回作って消し、起動のときから別の柵で閉じ込めます。端末からは、あなたのファイルと
                AIDC のデータを読めず、つながるのはその社員のサーバーだけです。ストアへの提出は扱いません。
              </td>
              <td>
                {st &&
                  (!st.ios
                    ? "止めています"
                    : ios.data && !ios.data.ready
                      ? "準備が足りません（設定 › アクセス権限で確かめられます）"
                      : "使えます（権限を持つ社員）")}
              </td>
            </tr>
            <tr>
              <td>動かしてみる</td>
              <td>
                あなたが、プロジェクトの詳細から社員の作ったアプリを動かして触ります。AIDC
                が成果の写しを作り、外への通信もあなたのファイルの読み取りもできない柵の中で組み立てて、AIDC
                とは分けた窓で開きます。登録したスマホ・タブレットからも、PCが起きていて AIDC
                が動いていれば、外出先で開けます。その端末では、短い文字が外へ出る道を完全には止められないため、アプリに個人情報やパスワードを入力しないでください。成果のファイルは変わりません。終えると写しは消えます。サーバーが要るアプリは動かせません。
              </td>
              <td>あなたが押したときだけ</td>
            </tr>
            <tr>
              <td>自分の iPhone で開く</td>
              <td>
                あなたが行います。Expo のアカウント（無料）で、Mac のターミナル（npx expo login）と iPhone の Expo Go
                の両方にログインし、同じ Wi-Fi でアプリのフォルダから npx expo start を動かして、QR
                コードを読みます。ログインが要るのは実機だけなので、社員の確認では分かりません。
              </td>
              <td>AIDC は行いません</td>
            </tr>
            <tr>
              <td>iPhone に届ける（Expo Go）</td>
              <td>
                あなたが、Expo のアプリをプロジェクトの詳細から Expo に公開し、iPhone の Expo Go
                で開きます。PCが止まっていても開け、Web 版ではなく iPhone 用のアプリとして動きます。初めに、設定 ›
                アクセス権限で Expo
                のトークンを登録します（PCで）。押すと柵の中で組み立て、送るもの・送り先・だれが取れるかを示すので、確かめて承認します。Expo
                Go で開けるのはあなたのアカウントだけですが、リンクやQRコードを知っている人は中身を取れます。アプリの
                Expo SDK の版が、App Store の Expo Go
                と同じである必要があります。「公開をやめる」と新しく開けなくなりますが、一度開いた端末に残る写しは消せません。
              </td>
              <td>あなたが承認したときだけ。社員は使えない</td>
            </tr>
            <tr>
              <td>GitHub</td>
              <td>
                AIDC が sandbox
                の外で、キーチェーンに保存したトークンを使って操作します。AIにはトークンを見せません。リポジトリごとの段階の上限までです。
              </td>
              <td>{st && githubText(st, gh.data)}</td>
            </tr>
            <tr>
              <td>AIへの送信</td>
              <td>AIへの指示、作業に使う資料、作業フォルダの内容、コマンドの結果を Anthropic に送り、AIが考えます。</td>
              <td>常に（AIを動かすとき）</td>
            </tr>
          </tbody>
        </table>
      </div>
      {st?.external === "read" && (
        <p className="muted">外部への送信を「読むだけにする」にしているため、GitHub は読む操作だけ使えます。</p>
      )}
      <Notice text={settings.error ?? gh.error} />
      {currentLayout() === "pc" && (
        <div className="btns">
          <button type="button" className="btn" onClick={() => nav.open({ kind: "settings", tab: "access" })}>
            設定 › アクセス権限を開く
          </button>
        </div>
      )}
    </section>
  );
}

function packagesText(st: ScopeState) {
  if (!st.packages) return st.external === "none" ? "止めています（外部への送信）" : "止めています";
  const list = [...st.languages, ...(st.hosts ? [`足した置き場 ${st.hosts}か所`] : [])];
  return list.length ? `使えます（${list.join("、")}。権限を持つ社員）` : "言語を選んでいません";
}

function githubText(st: ScopeState, gh?: GithubConnectionView) {
  if (!gh?.registered) return "登録していません";
  if (!st.github) return "止めています";
  if (!gh.repos.length) return "リポジトリを登録していません";
  const read = st.external === "read";
  return gh.repos
    .map((r) => `${r.repo}（上限：${read ? GITHUB_LEVEL_LABEL.read : GITHUB_LEVEL_LABEL[r.max]}）`)
    .join("、");
}

type Box = { x: number; y: number; w?: number; h?: number; title: string; sub: string; off?: boolean | string };

function Node({ x, y, w = 160, h = 56, title, sub, off }: Box) {
  return (
    <g className={off ? "sd-node off" : "sd-node"}>
      <rect x={x} y={y} width={w} height={h} rx={6} />
      <text x={x + w / 2} y={y + h / 2 - 9} className="sd-title">
        {title}
      </text>
      <text x={x + w / 2} y={y + h / 2 + 11} className="sd-sub">
        {typeof off === "string" ? off : off ? "いまは止めている" : sub}
      </text>
    </g>
  );
}

/** 社員が動ける範囲の図。止めている操作は点線で示す */
export function ScopeDiagram({ state, githubRegistered }: { state?: ScopeState; githubRegistered?: boolean }) {
  const off = (k: "command" | "web" | "browser" | "github" | "packages" | "ios") => (state ? !state[k] : false);
  // GitHub は、登録していないときと止めているときで書き分ける
  const ghOff = off("github") && (githubRegistered === false ? "登録していない" : true);
  return (
    <figure className="scope-figure">
      <svg viewBox="0 0 820 520" role="img" aria-labelledby="scope-title scope-desc" className="scope-diagram">
        <title id="scope-title">AIDC が動ける範囲の図</title>
        <desc id="scope-desc">
          この Mac の上で、社員（Claude Code）がファイルを読み書きし、sandbox
          の柵の中でコマンドを動かす。コマンドから外へは、いまの柵ではライブラリの置き場にだけ、広い柵ではどこへでもつながる。ブラウザでの確認、iOS
          での確認、GitHub の操作は AIDC が柵の外で代わりに行い、Chrome
          は作業フォルダと社員のサーバーだけを、別の柵で閉じ込めた iOS
          シミュレーターは社員のサーバーだけを開く。外へは、Anthropic、Web、 ライブラリの置き場、GitHub にだけつながる。
        </desc>
        <defs>
          <marker id="sd-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M2 1L8 5L2 9" fill="none" stroke="context-stroke" strokeWidth="1.5" />
          </marker>
        </defs>
        <rect x={16} y={16} width={590} height={484} rx={12} className="sd-mac" />
        <text x={32} y={38} className="sd-label">
          この Mac
        </text>
        <rect x={226} y={212} width={370} height={96} rx={10} className="sd-fence" />
        <text x={238} y={231} className="sd-label accent">
          sandbox（柵）{state ? `：既定は${fenceText(state.fence)}` : ""}
        </text>

        <g className="sd-node">
          <rect x={36} y={48} width={160} height={144} rx={6} />
          <text x={116} y={100} className="sd-title">
            社員
          </text>
          <text x={116} y={120} className="sd-sub">
            Claude Code
          </text>
          <text x={116} y={140} className="sd-sub">
            AIが考えて道具を使う
          </text>
        </g>
        <Node x={644} y={48} title="Anthropic" sub="AIの推論（常に）" />
        <Node x={644} y={136} title="Web" sub="検索・閲覧" off={off("web")} />
        <Node
          x={236}
          y={240}
          title="コマンド"
          sub={state?.open ? "どこへでも通信" : off("packages") ? "外へは通信しない" : "サーバーは中だけ"}
          off={off("command")}
        />
        <Node
          x={426}
          y={240}
          title="作業フォルダ"
          sub={state?.open ? "ホームフォルダにも書ける" : "書けるのはここだけ"}
        />
        <Node x={36} y={344} title="AIDC" sub="道具を代わりに行う" />
        <Node
          x={644}
          y={240}
          title={state?.open ? "インターネット" : "ライブラリの置き場"}
          sub={state?.open ? "広い柵ではどこへでも" : "選んだ言語だけ"}
          off={state?.open ? off("command") : off("packages")}
        />
        <Node x={236} y={344} title="Chrome" sub="この Mac の中だけ開く" off={off("browser")} />
        <Node x={426} y={344} title="iOS シミュレーター" sub="別の柵で閉じ込める" off={off("ios")} />
        <Node x={426} y={432} title="GitHub の道具" sub="トークンはAIに見せない" off={ghOff} />
        <Node x={644} y={432} title="GitHub" sub="許したリポジトリだけ" off={ghOff} />

        <g className="sd-arrows">
          <line x1={196} y1={76} x2={641} y2={76} />
          <line x1={196} y1={164} x2={641} y2={164} className={off("web") ? "off" : undefined} />
          <path d="M196 184 L506 184 L506 237" />
          <path d="M156 192 L156 268 L233 268" className={off("command") ? "off" : undefined} />
          <line x1={396} y1={268} x2={423} y2={268} className={off("command") ? "off" : undefined} />
          <line x1={76} y1={192} x2={76} y2={341} />
          <line x1={196} y1={372} x2={233} y2={372} className={off("browser") ? "off" : undefined} />
          <path
            d="M376 296 L376 318 L620 318 L620 268 L641 268"
            className={(state?.open ? off("command") : off("packages")) ? "off" : undefined}
          />
          <line x1={286} y1={341} x2={286} y2={299} className={off("browser") || off("packages") ? "off" : undefined} />
          <path d="M136 400 L136 416 L506 416 L506 403" className={off("ios") ? "off" : undefined} />
          <path d="M466 344 L466 332 L326 332 L326 299" className={off("ios") ? "off" : undefined} />
          <path d="M96 400 L96 460 L423 460" className={off("github") ? "off" : undefined} />
          <line x1={586} y1={460} x2={641} y2={460} className={off("github") ? "off" : undefined} />
        </g>
        <text x={420} y={68} className="sd-edge">
          指示と作業の内容
        </text>
        <text x={420} y={156} className="sd-edge">
          Web検索・閲覧
        </text>
        <text x={498} y={204} className="sd-edge end">
          ファイルの読み書き
        </text>
        <text x={84} y={300} className="sd-edge start">
          AIDC の道具
        </text>
        <text x={614} y={333} className="sd-edge end">
          ライブラリの取得
        </text>
        <text x={280} y={324} className="sd-edge end">
          サーバー
        </text>
      </svg>
      <figcaption className="muted">
        点線は、いまの設定（設定 ›
        アクセス権限）で止めている操作です。社員ごとに使えるのは、その社員の権限か、承認したプロジェクトの権限で持たせたものだけです。
      </figcaption>
    </figure>
  );
}
