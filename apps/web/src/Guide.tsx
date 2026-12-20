import { GITHUB_LEVEL_LABEL, type GithubConnectionView, type IosStatus, type SettingsResponse } from "@aidc/shared";
import { fenceText } from "./AccessTab.tsx";
import { useLive } from "./api.ts";
import { useApp } from "./context.tsx";
import { currentLayout } from "./phone.ts";
import { type ScopeState, scopeState } from "./scope.ts";
import { Notice, Sheet } from "./ui.tsx";

// 使い方（要件 Q116）。初めの項目「AIDC の考え方」に、方針と Claude Code・AIDC の分け方を示す。
// 次の項目「AIDC が動ける範囲」に、社員がどこで何をできるかの図と、操作ごとのいまの状態
// （設定 › Claude Code と設定 › アクセス権限と同じ値）を、Claude Code・AIDC・あなたの行うことに分けて示す。
// 仕組みを広げたときは、考え方の表・図・範囲の表を合わせて直す。

export function GuideSheet({ onBack }: { onBack?: () => void }) {
  const { nav } = useApp();
  return (
    <Sheet title="使い方" sub="AIDC の仕組みと、社員（AI）にできること" onClose={nav.close} onBack={onBack} wide>
      <Policy />
      <Scope />
    </Sheet>
  );
}

// AIDC の考え方の表：分け方・行うこと（箇条書き）・決める場所
const POLICY: [string, string[], string][] = [
  [
    "Claude Code に任せること",
    [
      "考えること",
      "ファイルの読み書き",
      "コマンドの実行とそれを閉じ込めるサンドボックス",
      "WebSearch・WebFetch",
      "操作を許すかの判断（権限モード）",
      "スキル・プラグイン・MCP などの道具",
    ],
    "設定 › Claude Code。AIDC は、どの設定で社員に渡すかだけを決めます",
  ],
  [
    "AIDC が行うこと",
    [
      "組織（部署・役割・社員）",
      "仕事の進め方（計画書・依頼・確かめ・承認）",
      "あなたの窓口（受信箱・スマホ）",
      "だれに何を持たせるか",
    ],
    "部署の管理、プロジェクト、受信箱",
  ],
  [
    "AIDC が Claude Code を補うこと",
    [
      "範囲の外の操作の権限プロンプトをあなたの受信箱に届ける（「このプロジェクトでは今後も」で許すと許可ルールになる）",
      "サンドボックスの外で動かすコマンドは必ずあなたに聞く",
      "AIDC の保存データや合言葉を社員に読ませない",
      "社員が立てたサーバーを見張る",
    ],
    "設定 › Claude Code（権限モード・サンドボックス）、受信箱",
  ],
  [
    "AIDC が代わりに行うこと",
    [
      "合言葉を AI に見せない接続（GitHub・Expo）",
      "サンドボックスの中ではできない確かめ（ブラウザ・iOS のシミュレーター）",
      "あなたが成果を触る「動かしてみる」",
    ],
    "設定 › アクセス権限・外部ツール、プロジェクトの詳細",
  ],
];

function Policy() {
  return (
    <section className="section" aria-labelledby="guide-policy">
      <h3 id="guide-policy">AIDC の考え方</h3>
      <p className="guide-policy">Claude Code でできることは Claude Code に任せ、AIDC は組織の管理に集中する</p>
      <p>
        部長とメンバーは、どれもこの Mac に入っている Claude Code
        そのものです。考えること、ファイルの読み書き、コマンド、Web での調べものは Claude Code が行います。AIDC
        は、それを会社として動かすための仕組みだけを足します。
      </p>
      <div className="table-scroll">
        <table className="t policy-table">
          <thead>
            <tr>
              <th>分け方</th>
              <th>行うこと</th>
              <th>決める場所</th>
            </tr>
          </thead>
          <tbody>
            {POLICY.map(([who, items, where]) => (
              <tr key={who}>
                <td>{who}</td>
                <td>
                  <ul className="policy-list">
                    {items.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                </td>
                <td>{where}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted">
        Claude Code の設定で同じことができるものは、AIDC
        には足しません。たとえば、ライブラリを入れるための権限は、Claude Code
        のサンドボックスと許可するドメインの追加で足りるため除きました。
      </p>
    </section>
  );
}

function Scope() {
  const { nav } = useApp();
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const gh = useLive<GithubConnectionView>("/api/connections/github", ["settings", "org"]);
  const values = settings.data?.values;
  const st = values ? scopeState(values, gh.data) : undefined;
  const ios = useLive<IosStatus>(st?.ios ? "/api/ios" : null, ["settings"]);
  return (
    <section className="section" aria-labelledby="guide-scope">
      <h3 id="guide-scope">AIDC が動ける範囲</h3>
      <p>
        社員（AI）は、すべてこの Mac の上で動きます。仮想の機械ではなく、Mac に入っている Node.js や Python
        をそのまま使います。社員が Claude Code として自分で行うことと、Claude Code のサンドボックスの中ではできないため
        AIDC が代わりに行うことを分け、どちらにも制限を付けています。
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
            <tr className="scope-group">
              <th colSpan={3} scope="colgroup">
                Claude Code が行うこと（設定 › Claude Code で決める）
              </th>
            </tr>
            <tr>
              <td>ファイルの読み書き</td>
              <td>
                社員が自分で行います。書けるのは作業フォルダ（プロジェクトで専用フォルダを選んだときは、その中）だけです。外のファイルは読めますが、書き換えられません。
              </td>
              <td>常に使えます</td>
            </tr>
            <tr>
              <td>Bash</td>
              <td>
                サンドボックス（macOS の機能で付ける Claude Code の
                sandbox）の中で動きます。サンドボックスの広さは、会社全体の既定（設定 › Claude
                Code）とプロジェクトごとに選べます。サンドボックス「作業フォルダだけ」：書けるのは作業フォルダだけで、通信とサーバーの待ち受けはできません。通信が要るときは、社員が許可するドメインの追加をし、あなたに確認が届きます。サンドボックス「広い」：ホームフォルダ・Homebrew・アプリケーションのフォルダ・Mac
                の一時フォルダにも書け、どこへでも通信でき、サーバーを立てられます。サンドボックスなし：サンドボックスの外で動き、コマンドのたびにCEOの確認か
                auto モードの分類器を通ります（プロジェクトごとにだけ選べます）。どのサンドボックスでも、AIDC
                の合言葉と保存データ、ほかのプロジェクト、ログイン情報の置き場（~/.ssh など）は読ませません。
              </td>
              <td>
                {st &&
                  (st.command
                    ? `使えます（権限を持つ社員。既定のサンドボックス：${fenceText(st.fence)}）`
                    : "止めています")}
              </td>
            </tr>
            <tr>
              <td>手元のサーバー</td>
              <td>
                サンドボックス「広い」とサンドボックスなしのプロジェクトで、Bash
                と合わせて使えます（サンドボックス「作業フォルダだけ」では立てられません）。サーバーはこの Mac
                の中だけの住所（127.0.0.1）で立てられ、外からつながる住所で立てたものは AIDC
                が止めます。サーバーからは、この Mac の中のほかのサーバーにもつながるため、AIDC
                の合言葉や保存データは読ませません。
              </td>
              <td>{st && serversText(st)}</td>
            </tr>
            <tr>
              <td>WebSearch・WebFetch</td>
              <td>社員が Claude Code のツールで、検索サービスと Web のページにつなぎます。</td>
              <td>{st && (st.web ? "使えます（権限を持つ社員）" : "止めています")}</td>
            </tr>
            <tr>
              <td>スキル・プラグイン・MCP</td>
              <td>
                あなたが Claude Code に入れたスキル・プラグイン・MCP のうち、設定 › Claude Code
                で使わせてよいと選んだものを、役割と社員ごとに付けます。種類ごとの「すべて」を選ぶと、あとから入れたものもそのまま使わせます。AIDC
                は名前だけを読み、あなたのフック・許可の決まり・CLAUDE.md は社員に混ぜません。MCP
                とプラグインは、外部への送信を「権限のとおり」にしているときだけ使えます。
              </td>
              <td>{st && (st.claudeTools ? `使わせてよいもの ${st.claudeTools}つ` : "選んでいません")}</td>
            </tr>
            <tr>
              <td>AIへの送信</td>
              <td>AIへの指示、作業に使う資料、作業フォルダの内容、コマンドの結果を Anthropic に送り、AIが考えます。</td>
              <td>常に（AIを動かすとき）</td>
            </tr>
          </tbody>
          <tbody>
            <tr className="scope-group">
              <th colSpan={3} scope="colgroup">
                AIDC が行うこと（設定 › アクセス権限で決める）
              </th>
            </tr>
            <tr>
              <td>道具が足りないとき</td>
              <td>
                言語や道具がこの Mac に無いときは、社員が Homebrew
                などで入れることを、サンドボックスの外での実行としてあなたに確認してきます。社員に入れられないもの（パスワードの要るもの、Xcode、ログインやライセンスの要るもの、画面で進めるインストーラ）は、部長が「この
                Mac への導入」を依頼します。あなたが入れて「入れた」を押すと、AIDC が確かめて作業が続きから進みます。
              </td>
              <td>確認や依頼が届いたときだけ</td>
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
                で作ったアプリを開きます。Bash
                と合わせて使い、サンドボックス「広い」かサンドボックスなしのプロジェクトで使えます。端末は毎回作って消し、起動のときから別のサンドボックスで閉じ込めます。端末からは、あなたのファイルと
                AIDC のデータを読めず、つながるのはその社員のサーバーだけです。ストアへの提出は扱いません。
              </td>
              <td>
                {st &&
                  (!st.ios
                    ? "止めています"
                    : ios.data && !ios.data.ready
                      ? "準備が足りません（設定 › 外部ツールで確かめられます）"
                      : "使えます（権限を持つ社員）")}
              </td>
            </tr>
            <tr>
              <td>GitHub</td>
              <td>
                AIDC が sandbox
                の外で、キーチェーンに保存したトークンを使って操作します。AIにはトークンを見せません。リポジトリごとの段階の上限までです。
              </td>
              <td>{st && githubText(st, gh.data)}</td>
            </tr>
          </tbody>
          <tbody>
            <tr className="scope-group">
              <th colSpan={3} scope="colgroup">
                あなたが行うこと
              </th>
            </tr>
            <tr>
              <td>動かしてみる</td>
              <td>
                あなたが、プロジェクトの詳細から社員の作ったアプリを動かして触ります。AIDC
                が成果の写しを作り、外への通信もあなたのファイルの読み取りもできないサンドボックスの中で組み立てて、AIDC
                とは分けた窓で開きます。登録したスマホ・タブレットからも、PCが起きていて AIDC
                が動いていれば、外出先で開けます。その端末では、短い文字が外へ出る道を完全には止められないため、アプリに個人情報やパスワードを入力しないでください。成果のファイルは変わりません。終えると写しは消えます。サーバーが要るアプリは動かせません。
              </td>
              <td>あなたが押したときだけ</td>
            </tr>
            <tr>
              <td>iPhone に届ける（Expo Go）</td>
              <td>
                あなたが、Expo のアプリをプロジェクトの詳細から Expo に公開し、iPhone の Expo Go
                で開きます。PCが止まっていても開け、Web 版ではなく iPhone 用のアプリとして動きます。初めに、設定 ›
                外部ツールで Expo
                のトークンを登録します（PCで）。押すとサンドボックスの中で組み立て、送るもの・送り先・だれが取れるかを示すので、確かめて承認します。Expo
                Go で開けるのはあなたのアカウントだけですが、リンクやQRコードを知っている人は中身を取れます。アプリの
                Expo SDK の版が、App Store の Expo Go
                と同じである必要があります。「公開をやめる」と新しく開けなくなりますが、一度開いた端末に残る写しは消せません。
              </td>
              <td>あなたが承認したときだけ。社員は使えない</td>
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
          </tbody>
        </table>
      </div>
      {st?.external === "read" && (
        <p className="muted">外部への送信を「読むだけにする」にしているため、GitHub は読む操作だけ使えます。</p>
      )}
      <Notice text={settings.error ?? gh.error} />
      {currentLayout() === "pc" && (
        <div className="btns">
          <button type="button" className="btn" onClick={() => nav.open({ kind: "settings", tab: "ai" })}>
            設定 › Claude Code を開く
          </button>
          <button type="button" className="btn" onClick={() => nav.open({ kind: "settings", tab: "access" })}>
            設定 › アクセス権限を開く
          </button>
          <button type="button" className="btn" onClick={() => nav.open({ kind: "settings", tab: "tools" })}>
            設定 › 外部ツールを開く
          </button>
        </div>
      )}
    </section>
  );
}

function serversText(st: ScopeState) {
  if (!st.command) return "止めています";
  return st.servers
    ? "使えます（Bash を持つ社員）"
    : "既定のサンドボックス（「作業フォルダだけ」）では使えません。プロジェクトでサンドボックス「広い」を選ぶと使えます";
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
  const off = (k: "command" | "web" | "browser" | "github" | "net" | "servers" | "ios") => (state ? !state[k] : false);
  // GitHub は、登録していないときと止めているときで書き分ける
  const ghOff = off("github") && (githubRegistered === false ? "登録していない" : true);
  return (
    <figure className="scope-figure">
      <svg viewBox="0 0 820 520" role="img" aria-labelledby="scope-title scope-desc" className="scope-diagram">
        <title id="scope-title">AIDC が動ける範囲の図</title>
        <desc id="scope-desc">
          この Mac の上で、社員（Claude Code）がファイルを読み書きし、sandbox
          のサンドボックスの中でコマンドを動かす。コマンドから外へは、サンドボックス「作業フォルダだけ」ではCEOが確認で許した通信先にだけ、「広い」ではどこへでもつながる。ブラウザでの確認、iOS
          での確認、GitHub の操作は AIDC がサンドボックスの外で代わりに行い、Chrome
          は作業フォルダと社員のサーバーだけを、別のサンドボックスで閉じ込めた iOS
          シミュレーターは社員のサーバーだけを開く。外へは、Anthropic、Web、コマンドの通信先、GitHub にだけつながる。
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
          サンドボックス{state ? `：既定は${fenceText(state.fence)}` : ""}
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
          sub={state?.open ? "どこへでも通信" : off("net") ? "外へは通信しない" : "通信は確認で許す"}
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
          title={state?.open ? "インターネット" : "許した通信先"}
          sub={state?.open ? "「広い」ではどこへでも" : "CEOが確認で許したもの"}
          off={off("net")}
        />
        <Node x={236} y={344} title="Chrome" sub="この Mac の中だけ開く" off={off("browser")} />
        <Node x={426} y={344} title="iOS シミュレーター" sub="別のサンドボックスで閉じ込める" off={off("ios")} />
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
          <path d="M376 296 L376 318 L620 318 L620 268 L641 268" className={off("net") ? "off" : undefined} />
          <line x1={286} y1={341} x2={286} y2={299} className={off("browser") || off("servers") ? "off" : undefined} />
          <path d="M136 400 L136 416 L506 416 L506 403" className={off("ios") ? "off" : undefined} />
          <path d="M466 344 L466 332 L326 332 L326 299" className={off("ios") ? "off" : undefined} />
          <path d="M96 400 L96 460 L423 460" className={off("github") ? "off" : undefined} />
          <line x1={586} y1={460} x2={641} y2={460} className={off("github") ? "off" : undefined} />
        </g>
        <text x={420} y={68} className="sd-edge">
          指示と作業の内容
        </text>
        <text x={420} y={156} className="sd-edge">
          WebSearch・WebFetch
        </text>
        <text x={498} y={204} className="sd-edge end">
          ファイルの読み書き
        </text>
        <text x={84} y={300} className="sd-edge start">
          AIDC の道具
        </text>
        <text x={614} y={333} className="sd-edge end">
          コマンドの通信
        </text>
        <text x={280} y={324} className="sd-edge end">
          サーバー
        </text>
      </svg>
      <figcaption className="muted">
        上の段（社員からサンドボックスとその先）は Claude Code が行うこと、下の段（AIDC から先）は AIDC
        が代わりに行うことです。点線は、いまの設定（設定 › Claude Code と設定 ›
        アクセス権限）で止めている操作です。社員ごとに使えるのは、その社員の権限か、承認したプロジェクトの権限で持たせたものだけです。
      </figcaption>
    </figure>
  );
}
