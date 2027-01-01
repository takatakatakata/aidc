import { GITHUB_LEVEL_LABEL, type GithubConnectionView, type IosStatus, type SettingsResponse } from "@aidc/shared";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { fenceText, Safety } from "./AccessTab.tsx";
import { useLive } from "./api.ts";
import { type SettingsTab, type SheetState, useApp } from "./context.tsx";
import { currentLayout } from "./phone.ts";
import { SetupTab } from "./Setup.tsx";
import { type ScopeState, scopeState } from "./scope.ts";
import { Icon, Notice, SectionHead, Sheet, type SideGroup, SideNav, WithMore } from "./ui.tsx";

// 使い方（要件 Q116）。左の目次で項目を選び、右に1つずつ示す。
// 「AIDC の考え方」に、方針と Claude Code・AIDC の分け方を示す。「動作範囲の図」に、社員がどこで何をできるかを示す。
// 「操作」に、操作ごとの範囲といまの状態（設定 › 権限と設定 › ツールと同じ値）を、
// Claude Code・AIDC・あなたの行うことに分けて示す。行を押すと、範囲と制限の説明が開く。
// 仕組みを広げたときは、考え方の表・図・範囲の一覧を合わせて直す。

type Page = "setup" | "policy" | "map" | "ops" | "safety";
const PAGES: SideGroup<Page>[] = [
  [["setup", "初回設定", "check"]],
  [
    ["policy", "考え方", "doc"],
    ["map", "動作範囲", "fit"],
    ["ops", "操作", "list"],
    ["safety", "安全対策", "lock"],
  ],
];

export function GuideSheet({ onBack, page: initial = "policy" }: { onBack?: () => void; page?: string }) {
  const { nav } = useApp();
  const id = useId();
  const [page, setPage] = useState(initial as Page);
  const content = useRef<HTMLDivElement>(null);
  // 初回設定手順は、PCでだけ使う
  const pages = PAGES.filter((g) => currentLayout() === "pc" || g[0]?.[0] !== "setup");
  // biome-ignore lint/correctness/useExhaustiveDependencies: 項目を替えるたびに、上から見せる
  useEffect(() => {
    content.current?.scrollTo(0, 0);
  }, [page]);
  // 設定から戻ったときに、同じ項目を開く
  const open = (s: SheetState) => {
    nav.replace({ kind: "guide", page });
    nav.open(s);
  };
  return (
    <Sheet
      title="使い方"
      sub="AIDC の仕組みと、社員（AI）にできること"
      onClose={nav.close}
      onBack={onBack}
      wide
      contentRef={content}
      side={{
        id,
        value: page,
        nav: <SideNav<Page> id={id} label="使い方の目次" groups={pages} value={page} onChange={setPage} />,
      }}
    >
      {page === "setup" ? (
        <SetupTab />
      ) : page === "policy" ? (
        <Policy />
      ) : page === "safety" ? (
        <Safety />
      ) : (
        <Scope page={page} open={open} />
      )}
    </Sheet>
  );
}

// AIDC の考え方の表：分け方・行うこと（箇条書き）・決める場所
const POLICY: [string, string[], string][] = [
  [
    "Claude Code に任せること",
    [
      "考えること、ファイルの読み書き",
      "コマンドの実行と、その範囲を制限するサンドボックス",
      "WebSearch・WebFetch",
      "操作を許可するかの判断（権限モード）",
      "スキル・プラグイン・MCP などのツール",
    ],
    "設定 › 権限、設定 › ツール",
  ],
  [
    "AIDC が行うこと",
    [
      "組織（部署・役割・社員）",
      "仕事の進め方（計画書・依頼・確認・承認）",
      "あなたの窓口（受信箱・スマホ）",
      "だれにどの権限を付与するか",
    ],
    "人事 › 部署、プロジェクト、受信箱",
  ],
  [
    "AIDC が Claude Code を補うこと",
    [
      "許可されていない操作の権限プロンプトを、あなたの受信箱に届ける（「このプロジェクトでは今後も」で許可すると、次から確認しない）",
      "サンドボックスの外で実行するコマンドは、あなたに確認する（許可ルールで外で動かすと決めたコマンドは、そのルールに従う）",
      "AIDC の保存データや認証情報を、社員に読み取らせない",
      "社員が起動したサーバーを監視する",
    ],
    "設定 › 権限、受信箱",
  ],
  [
    "AIDC が代わりに行うこと",
    [
      "認証情報を AI に見せない接続（GitHub・Expo）",
      "サンドボックスの中ではできない確認（ブラウザ・iOS のシミュレーター）",
      "あなたが成果物を試す「プレビュー」",
    ],
    "設定 › ツール、プロジェクトの詳細",
  ],
];

function Policy() {
  return (
    <section className="section" aria-labelledby="guide-policy">
      <h3 id="guide-policy">AIDC の考え方</h3>
      <p className="guide-policy">Claude Code でできることは Claude Code に任せ、AIDC は組織の管理に集中する</p>
      <WithMore more="考えること、ファイルの読み書き、コマンド、Web での調べものは Claude Code が行います。AIDC は、それを会社として動かすための仕組みだけを加えます。Claude Code の設定で同じことができるものは、加えません。たとえば、ライブラリを入れるための権限は、Claude Code のサンドボックスと許可するドメインの追加で足りるため除きました。">
        <p>部長とメンバーは、この Mac に入っている Claude Code そのものです。</p>
      </WithMore>
      <dl className="policy">
        {POLICY.map(([who, items, where]) => (
          <div key={who}>
            <dt>{who}</dt>
            <dd>
              <ul className="policy-list">
                {items.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
              <p className="muted small">設定：{where}</p>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** 1つの操作：名前、ひとことの説明、いまの状態、押すと開く説明（範囲・制限・注意） */
interface Op {
  name: string;
  sub: string;
  state: ReactNode;
  /** いま使えるか。使えるものだけを緑で示す */
  on?: boolean;
  points: string[];
}

function OpList({ ops }: { ops: Op[] }) {
  const id = useId();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (n: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (!next.delete(n)) next.add(n);
      return next;
    });
  return (
    <ul className="line-list ops">
      {ops.map((o, i) => (
        <li key={o.name}>
          <button
            type="button"
            className="line"
            aria-expanded={open.has(o.name)}
            aria-controls={`${id}-${i}`}
            onClick={() => toggle(o.name)}
          >
            <span className="line-name">{o.name}</span>
            <span className="line-sub">{o.sub}</span>
            <span className={o.on ? "line-end ok" : "line-end"}>{o.state}</span>
            <Icon name="next" />
          </button>
          <ul className="line-body" id={`${id}-${i}`} hidden={!open.has(o.name)}>
            {o.points.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

function Scope({ page, open }: { page: Exclude<Page, "setup" | "policy" | "safety">; open(s: SheetState): void }) {
  const settings = useLive<SettingsResponse>("/api/settings", ["settings"]);
  const gh = useLive<GithubConnectionView>("/api/connections/github", ["settings", "org"]);
  const values = settings.data?.values;
  const st = values ? scopeState(values, gh.data) : undefined;
  const ios = useLive<IosStatus>(st?.ios ? "/api/ios" : null, ["settings"]);
  const error = <Notice text={settings.error ?? gh.error} />;
  const go = (tab: SettingsTab, label: string) =>
    currentLayout() === "pc" && (
      <button type="button" className="btn" onClick={() => open({ kind: "settings", tab })}>
        設定 › {label}を開く
      </button>
    );
  if (page === "map")
    return (
      <section className="section" aria-labelledby="guide-scope">
        <SectionHead
          id="guide-scope"
          title="動作範囲"
          note="社員（AI）は、すべてこの Mac の中で、制限された範囲で動きます。"
          more="仮想マシンではなく、Mac に入っている Node.js や Python をそのまま使います。社員が Claude Code として自分で行うことと、Claude Code のサンドボックスの中ではできないため AIDC が代わりに行うことを分け、どちらにも制限を付けています。"
        />
        {error}
        <ScopeDiagram state={st} githubRegistered={gh.data?.registered} />
      </section>
    );
  return (
    <>
      <section className="section" aria-labelledby="guide-cc">
        <SectionHead
          id="guide-cc"
          title="Claude Code が行うこと"
          note="社員が、Claude Code のツールで自分で行います。"
        />
        {error}
        <OpList ops={claudeCodeOps(st)} />
        <div className="btns">
          {go("perm", "権限")}
          {go("tools", "ツール")}
        </div>
      </section>
      <section className="section" aria-labelledby="guide-aidc">
        <SectionHead
          id="guide-aidc"
          title="AIDC が行うこと"
          note="Claude Code ではできないことを、AIDC が代わりに行います。"
        />
        {error}
        <OpList ops={aidcOps(st, gh.data, ios.data)} />
        {st?.external === "read" && (
          <p className="muted">外部送信の制限を「読み取りのみ」にしているため、GitHub は読み取りだけ使えます。</p>
        )}
        <div className="btns">{go("tools", "ツール")}</div>
      </section>
      <section className="section" aria-labelledby="guide-you">
        <SectionHead id="guide-you" title="あなたが行うこと" note="社員にはできない操作です。" />
        <OpList ops={YOUR_OPS} />
      </section>
    </>
  );
}

function claudeCodeOps(st?: ScopeState): Op[] {
  return [
    {
      name: "ファイルの読み書き",
      sub: "書き込みは作業フォルダに限ります",
      state: "常に利用可能",
      on: true,
      points: [
        "社員が自分で行います。",
        "プロジェクトで専用フォルダを選んだときは、その中だけに書き込めます。",
        "外のファイルは読み取れますが、書き換えられません。",
      ],
    },
    {
      name: "Bash",
      sub: st ? `既定のサンドボックス：${fenceText(st.fence)}` : "サンドボックスの中で動きます",
      state: st && (st.command ? "利用可能" : "オフ"),
      on: st?.command,
      points: [
        "サンドボックス（macOS の機能で付ける Claude Code の sandbox）の中で動きます。広さは、会社全体の既定とプロジェクトごとに選べます。使えるのは、権限を持つ社員だけです。",
        "「強化」：書き込みは作業フォルダに限り、通信とサーバーの起動はできません。通信が必要なときは、社員が「許可するドメインの追加」を申請し、あなたに確認が届きます。",
        "「標準」：ホームフォルダ・Homebrew・アプリケーションのフォルダ・Mac の一時フォルダにも書き込めます。通信先に制限がなく、サーバーも起動できます。",
        "「サンドボックスなし」：サンドボックスの外で実行し、コマンドのたびにあなたか Claude Code（Auto）が判断します。プロジェクトごとにだけ選べます。",
        "どれを選んでも、AIDC の認証情報と保存データ、ほかのプロジェクト、ログイン情報の保存場所（~/.ssh など）は読み取れません。",
      ],
    },
    {
      name: "ローカルサーバー",
      sub: "Bash と合わせて使います",
      state: st && serversText(st),
      on: st?.servers && st.command,
      points: [
        "サンドボックス「標準」と「サンドボックスなし」のプロジェクトで使えます。「強化」では起動できません。",
        "サーバーはこの Mac 専用のアドレス（127.0.0.1）で起動します。外部から接続できるアドレスで起動したものは、AIDC が停止します。",
        "サーバーからは、この Mac のほかのサーバーにも接続できます。そのため、AIDC の認証情報や保存データは読み取れないようにしています。",
      ],
    },
    {
      name: "WebSearch・WebFetch",
      sub: "検索サービスと Web ページに接続します",
      state: st && (st.web ? "利用可能" : "オフ"),
      on: st?.web,
      points: ["社員が Claude Code のツールで行います。使えるのは、権限を持つ社員だけです。"],
    },
    {
      name: "スキル・プラグイン・MCP",
      sub: "スキルとプラグインは初めから全員が使えます。MCP は許可したものを、役割か社員に付与します",
      state: st && (st.claudeTools ? `MCP ${st.claudeTools}件を許可` : "MCP は未許可"),
      on: true,
      points: [
        "あなたが Claude Code に追加したスキルとプラグインは、次の実行から全員が使えます。使わせないものは、設定 › ツール、役割、社員の詳細で外します。",
        "MCP とコネクタは、設定 › ツールで許可したものだけを使えます。操作ごとの「許可・確認・禁止」は、許可ルールで決めます。",
        "許可していない MCP が見つかったときは、社員に渡さずに作業を始め直し、受信箱でお知らせします。",
        "AIDC が読み取るのは名前だけです。あなたの Claude Code のフック・許可ルール・CLAUDE.md は、社員には適用しません。社員の許可ルールは、設定 › 権限で決めます。",
        "MCP とプラグインは、外部送信の制限を「権限に従う」にしているときだけ使えます。",
      ],
    },
    {
      name: "AIへの送信",
      sub: "AIの処理のため、内容を Anthropic に送信します",
      state: "常に送信",
      points: [
        "送信内容：AIへの指示、作業に使う資料、作業フォルダの内容、コマンドの結果。",
        "AIの実行時だけ送信します。",
      ],
    },
  ];
}

function aidcOps(st?: ScopeState, gh?: GithubConnectionView, ios?: IosStatus): Op[] {
  const iosShort = st?.ios && ios && !ios.ready;
  return [
    {
      name: "ブラウザでの確認",
      sub: "作成したページの動作を Chrome で確認します",
      state: st && (st.browser ? "利用可能" : "オフ"),
      on: st?.browser,
      points: [
        "AIDC がサンドボックスの外で Chrome を開きます。使えるのは、権限を持つ社員だけです。",
        "開けるのは、作業フォルダのファイル（AIDC がこの Mac 専用のアドレスで表示）と、社員が起動したサーバーだけです。ほかの通信はすべて止めます。",
      ],
    },
    {
      name: "iOS での確認",
      sub: "Expo のアプリの動作を iOS シミュレーターで確認します",
      state: st && (!st.ios ? "オフ" : iosShort ? "準備が必要" : "利用可能"),
      on: st?.ios && !iosShort,
      points: [
        ...(iosShort ? ["不足しているものは、設定 › ツールで確認できます。"] : []),
        "AIDC がサンドボックスの外で動かします。使えるのは、権限を持つ社員だけです。",
        "Bash と合わせて使い、サンドボックス「標準」か「サンドボックスなし」のプロジェクトで使えます。",
        "シミュレーターは毎回新しく作成し、使用後に削除します。専用のサンドボックスで動き、あなたのファイルと AIDC のデータは読み取れません。接続できるのは、その社員のサーバーだけです。",
        "App Store への提出はできません。",
      ],
    },
    {
      name: "GitHub",
      sub: "リポジトリごとに決めた上限まで操作します",
      state: st && githubText(st, gh),
      on: gh?.registered && st?.github && gh.repos.length > 0,
      points: [
        ...(gh?.registered && st?.github && gh.repos.length ? [`登録したリポジトリ：${githubRepos(st, gh)}。`] : []),
        "AIDC がサンドボックスの外で、キーチェーンに保存したトークンを使って操作します。",
        "AIにはトークンを見せません。",
      ],
    },
    {
      name: "不足しているツールの追加",
      sub: "必要になると、あなたに確認か依頼が届きます",
      state: "確認が必要",
      points: [
        "必要な言語やツールがこの Mac にない場合、社員が Homebrew などで追加します。サンドボックスの外での実行になるため、事前にあなたに確認が届きます。",
        "社員が追加できないもの（パスワード・ログイン・ライセンスが必要なもの、Xcode、画面操作が必要なインストーラ）は、部長が「この Mac への導入」を依頼します。",
        "インストール後に「入れた」を押すと、AIDC が確認し、作業を続きから再開します。",
      ],
    },
  ];
}

const YOUR_OPS: Op[] = [
  {
    name: "プレビュー",
    sub: "アプリを試せます。個人情報やパスワードは入力しないでください",
    state: "手動",
    points: [
      "プロジェクトの詳細から開きます。登録したスマホ・タブレットからも、PCと AIDC が起動していれば、外出先でも開けます。",
      "スマホ・タブレットでは、短い文字列の外部への送信を完全には防げません。アプリに個人情報やパスワードを入力しないでください。",
      "AIDC が成果物をコピーし、外部との通信とあなたのファイルの読み取りができないサンドボックスでビルドして、別のウィンドウで開きます。",
      "成果物のファイルは変更しません。コピーは終了時に削除します。",
      "サーバーが必要なアプリは動かせません。",
    ],
  },
  {
    name: "Expo に公開",
    sub: "リンクを知る人は中身を取得できます。端末に残るコピーは削除できません",
    state: "承認が必要",
    points: [
      "リンクやQRコードを知っている人は、アプリの中身を取得できます。Expo Go で開けるのはあなたのアカウントだけです。",
      "「公開をやめる」と新しく開けなくなりますが、一度開いた端末に残るコピーは削除できません。",
      "社員は使えません。あなたが、Expo のアプリをプロジェクトの詳細から公開します。PCが止まっていても開け、Web 版ではなく iPhone 用のアプリとして動きます。",
      "初めに、設定 › ツールで Expo のトークンを登録します（PCで）。",
      "「Expo に公開」を押すとサンドボックスの中でビルドし、送信内容・送信先・取得できる人を表示します。確認して承認します。",
      "アプリの Expo SDK のバージョンが、App Store の Expo Go と同じである必要があります。",
    ],
  },
  {
    name: "自分の iPhone で開く",
    sub: "Expo Go で、開発中のアプリを直接開きます",
    state: "AIDC の対象外",
    points: [
      "Expo のアカウント（無料）で、Mac のターミナル（npx expo login）と iPhone の Expo Go の両方にログインします。",
      "同じ Wi-Fi で、アプリのフォルダから npx expo start を動かし、QRコードを読みます。",
      "実機だけで必要なログインのため、社員は事前に確認できません。",
    ],
  },
];

function serversText(st: ScopeState) {
  if (!st.command) return "オフ";
  return st.servers ? "利用可能" : "既定では利用不可";
}

function githubText(st: ScopeState, gh?: GithubConnectionView) {
  if (!gh?.registered) return "未登録";
  if (!st.github) return "オフ";
  if (!gh.repos.length) return "リポジトリ未登録";
  return `利用可能（${gh.repos.length}件）`;
}

/** 登録したリポジトリと、いまの段階の上限 */
const githubRepos = (st: ScopeState, gh: GithubConnectionView) =>
  gh.repos.map((r) => `${r.repo}（上限：${GITHUB_LEVEL_LABEL[st.external === "read" ? "read" : r.max]}）`).join("、");

type Box = { x: number; y: number; w?: number; h?: number; title: string; sub: string; off?: boolean | string };

function Node({ x, y, w = 160, h = 56, title, sub, off }: Box) {
  return (
    <g className={off ? "sd-node off" : "sd-node"}>
      <rect x={x} y={y} width={w} height={h} rx={6} />
      <text x={x + w / 2} y={y + h / 2 - 9} className="sd-title">
        {title}
      </text>
      <text x={x + w / 2} y={y + h / 2 + 11} className="sd-sub">
        {typeof off === "string" ? off : off ? "オフ" : sub}
      </text>
    </g>
  );
}

type OffKey = "command" | "web" | "browser" | "github" | "net" | "servers" | "ios";

/** スマホの動作範囲：図では横に送らないと読めないため、同じ内容を上から並べる */
function ScopeList({ off, ghOff, open }: { off(k: OffKey): boolean; ghOff: boolean | string; open?: boolean }) {
  const rows: { head: string; items: [string, string, boolean | string][] }[] = [
    {
      head: "社員が自分で行うこと",
      items: [
        ["Anthropic", "AIの推論のため、内容を常に送信", false],
        ["作業フォルダ", open ? "ホームフォルダも書き込み可" : "書き込みはこの中だけ", false],
        ["Web", "検索・閲覧", off("web")],
        ["コマンド", "サンドボックスの中で実行", off("command")],
        ["コマンドの通信", open ? "制限なし" : "CEOが許可した通信先だけ", off("command") || off("net")],
      ],
    },
    {
      head: "AIDC が代わりに行うこと",
      items: [
        ["Chrome", "この Mac の中だけに接続", off("browser")],
        ["iOS シミュレーター", "社員のサーバーだけに接続", off("ios")],
        ["GitHub", "許可したリポジトリだけ。トークンは非公開", ghOff],
      ],
    },
  ];
  return (
    <>
      {rows.map((g) => (
        <div key={g.head}>
          <h4 className="sub-h">{g.head}</h4>
          <ul className="line-list">
            {g.items.map(([name, sub, o]) => (
              <li key={name} className="line still">
                <span className="line-name">{name}</span>
                <span className="line-sub">{sub}</span>
                <span className={o ? "line-end" : "line-end ok"}>
                  {typeof o === "string" ? o : o ? "オフ" : "利用可能"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}

/** 社員が動作範囲の図。止めている操作は点線で示す */
export function ScopeDiagram({ state, githubRegistered }: { state?: ScopeState; githubRegistered?: boolean }) {
  const off = (k: "command" | "web" | "browser" | "github" | "net" | "servers" | "ios") => (state ? !state[k] : false);
  // GitHub は、登録していないときと止めているときで書き分ける
  const ghOff = off("github") && (githubRegistered === false ? "未登録" : true);
  if (currentLayout() === "phone") return <ScopeList off={off} ghOff={ghOff} open={state?.open} />;
  return (
    <figure className="scope-figure">
      <svg viewBox="0 0 820 520" role="img" aria-labelledby="scope-title scope-desc" className="scope-diagram">
        <title id="scope-title">AIDC の動作範囲の図</title>
        <desc id="scope-desc">
          この Mac の上で、社員（Claude Code）がファイルを読み書きし、sandbox
          のサンドボックスの中でコマンドを動かす。コマンドから外へは、サンドボックス「強化」ではCEOが許可した通信先にだけ、「標準」では制限なくつながる。ブラウザでの確認、iOS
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
            判断してツールを使う
          </text>
        </g>
        <Node x={644} y={48} title="Anthropic" sub="AIの推論（常に）" />
        <Node x={644} y={136} title="Web" sub="検索・閲覧" off={off("web")} />
        <Node
          x={236}
          y={240}
          title="コマンド"
          sub={state?.open ? "通信先の制限なし" : off("net") ? "外へは通信しない" : "通信は確認して許可"}
          off={off("command")}
        />
        <Node x={426} y={240} title="作業フォルダ" sub={state?.open ? "ホームも書き込み可" : "書き込みはここだけ"} />
        <Node x={36} y={344} title="AIDC" sub="操作を代行" />
        <Node
          x={644}
          y={240}
          title={state?.open ? "インターネット" : "許可した通信先"}
          sub={state?.open ? "「標準」では制限なし" : "CEOが許可したもの"}
          off={off("net")}
        />
        <Node x={236} y={344} title="Chrome" sub="この Mac の中だけ" off={off("browser")} />
        <Node x={426} y={344} title="iOS シミュレーター" sub="専用のサンドボックス" off={off("ios")} />
        <Node x={426} y={432} title="GitHub の操作" sub="トークンは非公開" off={ghOff} />
        <Node x={644} y={432} title="GitHub" sub="許可したものだけ" off={ghOff} />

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
          AIDC の機能
        </text>
        <text x={614} y={333} className="sd-edge end">
          コマンドの通信
        </text>
        <text x={280} y={324} className="sd-edge end">
          サーバー
        </text>
      </svg>
      <figcaption className="muted">
        上の段は社員が自分で行うこと、下の段は AIDC が代わりに行うことです。点線は、現在の設定でオフの操作です。
      </figcaption>
    </figure>
  );
}
