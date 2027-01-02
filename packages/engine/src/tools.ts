import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type {
  ApplicationData,
  Capability,
  GithubLevel,
  PermissionAsk,
  StaffingData,
  StandardTrial,
} from "@aidc/shared";
import {
  APPLICATION_TYPE_LABEL,
  applicationType,
  areaProblem,
  parseAfter,
  parseArea,
  stepList,
  waitingFor,
} from "@aidc/shared";
import { callAdvisorTool } from "./advisor.ts";
import { APP_SHOT_DIR, captureApp, captureResultText, normalizeCaptureInput } from "./app-capture.ts";
import { AssetError, assetForRun, stageUnityPackage, useAsset } from "./assets.ts";
import { BrowserInputError, checkInBrowser, normalizeInput, resultText, SHOT_DIR, waitForPort } from "./browser.ts";
import {
  checkOnDevice,
  DEVICE_DIR,
  DEVICE_RUN_SECONDS,
  DeviceInputError,
  normalizeDeviceInput,
} from "./device-check.ts";
import { callGithubTool, githubToolDefs, isGithubTool } from "./github.ts";
import type { GodotUse } from "./godot.ts";
import { IOS_SHOT_DIR, IosInputError, iosResultText, normalizeIosInput } from "./ios.ts";
import { findReadable, findRunDocuments, listForAgent, readForAgent } from "./library.ts";
import { checkTool, TOOL_NAME } from "./mac-tools.ts";
import { tokenize } from "./names.ts";
import { PROMPT_TOOL, permissionPrompt } from "./op-confirm.ts";
import {
  addHistory,
  addManagerEvent,
  attachToRequest,
  type Ctx,
  ceoId,
  createCeoRequest,
  finishCancelled,
  finishRun,
  markForCeo,
  postMessage,
  saveDocument,
  setPhase,
  settlePermission,
} from "./ops.ts";
import { type RunRules, TRIAL_LABEL, trialsOfRun, triedCapability } from "./permission-rules.ts";
import {
  capabilitiesOf,
  capabilityLabel,
  capabilityList,
  externalAllowed,
  judge,
  judgeText,
  parseCapability,
} from "./permissions.ts";
import { NeedError, planShortages, readNeeds } from "./plan-needs.ts";
import { currentPlan, employeeByHandle, employeeById, employeeRows, projectRow } from "./queries.ts";
import { settingValue } from "./settings.ts";
import { describeSteps, nextStepsAdvice, readySteps, syncApprovalPhase } from "./steps.ts";
import { draftSkills, inspectTool, reportToolCheck, requestToolInstall, ToolInputError } from "./tool-install.ts";
import { launchCheckText, setLaunches, TryError } from "./tryout.ts";
import type { UnityUse } from "./unity.ts";
import {
  normalizeUnityInput,
  UNITY_ACTIONS,
  UNITY_LIMIT_SECONDS,
  UnityInputError,
  type UnityScope,
  unityResultText,
} from "./unity-run.ts";
import { all, newId, now, one, run, tx } from "./util.ts";
import { callerDir, tidyAfterDone } from "./workspaces.ts";

const CAPABILITY_HELP =
  "web、command、browser、ios、ultracode、install、github:<owner/repo>:<read・branch・main・release>、skill:<名前>・plugin:<名前>・mcp:<名前> のいずれか";

// AIDC が部長とメンバーに渡す道具（MCP）。AIの操作はすべてここを通し、AIDC が状態と権限を確かめる。
// 道具の入力には AIDC が作った識別子を使わず、ステップの番号で指す（記録した応答を再生しても同じ結果になる）。

export type Caller = {
  agentRunId: string;
  employeeId: string;
  /** プロジェクトの回（相談役の実行では空） */
  runId: string;
  role: "manager" | "member" | "advisor";
  taskId?: string;
  /** 相談役が答えているスレッド */
  threadId?: string;
  /** ブラウザでの確認（check_in_browser）を渡しているか。権限「ブラウザでの確認」があるときだけ */
  browser?: boolean;
  /** GitHub のリポジトリごとの段階（接続の権限があるときだけ。Q112） */
  github?: Record<string, GithubLevel>;
  /** その作業で動いている社員のサーバーが待ち受けているポート（この Mac の中だけ。Q117）。ブラウザでの確認で開ける */
  serverPorts?: () => number[];
  /** ローカルサーバーを許しているか（サーバーを止める道具を渡す。Q117） */
  servers?: boolean;
  /** 標準で試している道具（Q137）。文字数を数える・サーバーを止める道具を渡さない */
  tried?: readonly StandardTrial[];
  /** その作業で動いている社員のサーバーを止める（止めたら true） */
  stopServer?: (port: number) => boolean;
  /** iOS での確認（check_on_ios）を渡しているか。権限「iOS での確認」があり、ローカルサーバーを許すときだけ（Q119） */
  ios?: boolean;
  /** Unity を動かす（run_unity）を渡しているか。使う Unity と、囲いの範囲（Q122 (11)。メンバーだけ） */
  unity?: { use: UnityUse; scope: Omit<UnityScope, "root"> };
  /** ゲームの画面を写す（capture_game）を渡しているか（Q122 (12)） */
  capture?: { denyRead: string[]; allowRead: string[]; godot?: GodotUse };
  /** 実機で確かめる（check_on_device）を渡しているか。CEO がプロジェクトで端末を許したときだけ（Q128） */
  device?: boolean;
  /** 素材を使う（use_asset）を渡しているか。プロジェクトで使う素材が選ばれているメンバーの実行（Q126） */
  assets?: boolean;
  /** スキル・道具の導入を申請できるか（権限「スキル・道具の導入」。Q139） */
  install?: boolean;
  /** 導入したものの確認を任されているか（Q139 (6)） */
  checking?: boolean;
  /** その実行の中止の知らせ（時間のかかる道具を止める） */
  signal?: AbortSignal;
  /** 作業フォルダ（権限プロンプトで、相対パスを直し、書き込み先の外を見分ける。Q123） */
  cwd?: string;
  /** 書き込み先（絶対パス。M13 段階C）。この外への作業フォルダの中の書き込みは、確認に回さずに断る */
  writeArea?: string[];
  /** 範囲外の操作をCEOに確認できる（部長・メンバーの実行。Q123） */
  confirm?: boolean;
  /** そのコマンドだけ許可するドメインの追加も確認に回す（すべての通信先に通信できるサンドボックス「標準」では false。Q124） */
  askDomains?: boolean;
  /** 今回の起動に効く許可ルールと、サンドボックスの外で動かすコマンド（Q135・Q136） */
  rules?: RunRules;
  /** つながってよい MCP（RunTools.expected）。undefined なら、どれでもよいか、MCP を渡していない（Q125） */
  mcpExpected?: string[];
  /** フックで許した操作の印（それでも確認が届いたら「確認」のルールに当たっている。Q135 (4)） */
  hookAllowed?: Set<string>;
  /** フックの中でCEOが許した操作の印（すぐあとに同じ操作の確認が届いても、2回聞かない） */
  answered?: Set<string>;
  /** 起動のあとに、確認の答えで許可ルールに足したコマンド。Claude Code には次の起動から渡るため、それまではフックで通す（Q135 (7)） */
  granted?: string[];
};

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolResult {
  text: string;
  isError?: boolean;
}

/** 道具の使い方の誤りなど、AIに直してもらうためのエラー */
class ToolError extends Error {}

/** 標準で試している AIDC の道具の権限は、申請しても渡さない（Q137） */
function notOnTrial(ctx: Ctx, runId: string, c: Capability) {
  const t = triedCapability(trialsOfRun(ctx.db, runId), c);
  if (t)
    throw new ToolError(
      `「${TRIAL_LABEL[t]}」は、CEOがこのプロジェクトで Claude Code の標準の機能で試しています。AIDC の道具は申請せず、指示文の【標準で試す】のやり方で進めてください`,
    );
}

/** 提出物の必須項目が足りない（要件「計画・レビュー・報告の必須項目」）。回数まで訂正を求め、超えたら責任者に渡す */
class MissingFields extends ToolError {
  constructor(readonly fields: string[]) {
    super(`必須項目が足りません：${fields.join("、")}`);
  }
}

const str = { type: "string" };
/** CEOに見てほしい資料（要件 Q129 (3)）。依頼のカードに出し、資料にCEO向けの印を付ける */
const CEO_DOCS = {
  type: "array",
  items: str,
  description:
    "CEOに見てほしい資料（作業フォルダの中の場所か資料名。資料室に保存した物）。依頼のカードに出し、CEO向けの印を付ける。結果のまとめ・手順・見比べの図など、CEOが判断や確認に使う物だけにする",
};
const stepNo = { type: "integer", minimum: 1, description: "計画書のステップの番号（1から）" };

const COUNT_TOOL: ToolDef = {
  name: "count_text",
  description: "作業フォルダのテキストファイルの文字数・行数・段落数を数える（分量の確認に使う）。",
  inputSchema: {
    type: "object",
    properties: { file: { ...str, description: "作業フォルダの中のファイル名" } },
    required: ["file"],
  },
};

/** ブラウザでの確認（権限「ブラウザでの確認」があるときだけ渡す。要件「ブラウザでの確認」） */
export const BROWSER_TOOL: ToolDef = {
  name: "check_in_browser",
  description:
    "作業フォルダの HTML か、あなたがコマンドで立てたサーバー（http://127.0.0.1:ポート/…）を Google Chrome で開き、手順どおりに操作して、ページのエラー・コンソールの出力・指定した文字・式の結果・スクリーンショットを受け取る。" +
    "sandbox の中では Chrome を起動できないため、AIDC が代わりに起動する。作業フォルダの HTML は、AIDC が作業フォルダを http://127.0.0.1:ポート/ で配って開く（ビルドした結果のフォルダの index.html もそのまま開ける）。" +
    "画面を出さずに開き、音は消す。作業フォルダとあなたのサーバーのほかへの通信はすべて止める。" +
    "毎回新しいプロフィールで開く（保存したデータは1回の確認の中でだけ残る。reload で読み込み直しても残る）。1回は180秒まで。" +
    "サーバーを通して2人がつながる成果（チャット・対戦など）は people を 2 にすると、保存領域とログインを分けた2人分の画面 A と B に同じ場所を開き、手順ごとに who で操作する画面を選べる。結果・エラー・コンソールの出力には、どちらの画面のものかが付く。" +
    `スクリーンショットは作業フォルダの ${SHOT_DIR}/ に置かれ、Read で見られる。`,
  inputSchema: {
    type: "object",
    properties: {
      file: { ...str, description: "開く HTML の、作業フォルダの中の場所（例：game/index.html、dist/index.html）" },
      url: {
        ...str,
        description:
          "file の代わりに開く、あなたのサーバーの住所（例：http://127.0.0.1:5173/）。サーバーは 127.0.0.1 で待ち受け、裏で動かしたまま開く",
      },
      suffix: { ...str, description: "場所に続ける ?… や #…（例：#debug&t=30）。なければ省く" },
      width: { type: "integer", description: "画面の幅（既定 1280）" },
      height: { type: "integer", description: "画面の高さ（既定 800）" },
      people: {
        type: "integer",
        enum: [1, 2],
        description: "開く画面の人数（既定 1）。2 なら、A と B の2人分を、A・B の順に開く",
      },
      steps: {
        type: "array",
        description:
          '開いたあとに順に行う操作。{ "wait": 秒 }、{ "key": "ArrowUp" など, "action": "press"（既定）|"down"|"up", "modifiers": ["Meta"] など }、' +
          '{ "click": [x, y] }、{ "drag": [[x, y], [x, y], …], "ms": かける時間 }（マウスを押したまま点を順にたどって離す。既定 500ミリ秒）、' +
          '{ "touch": [[x, y], …], "ms": かける時間 }（指で押して点を順になぞって離す。1点なら押して離す。ms を付けると長押し）、' +
          '{ "screenshot": "名前.png" }、{ "text": "CSS セレクター" }（その要素の文字）、' +
          '{ "eval": "JavaScript の式" }（ページの中で評価した結果。Promise は待つ）、{ "reload": true }。' +
          "キーは ArrowUp・ArrowDown・ArrowLeft・ArrowRight・Space・Enter・Escape・Tab・Backspace・Shift・Control・Alt・Meta・英字1文字・数字1文字。100個まで。" +
          'people が 2 のときは、wait のほかのすべての手順に "who": "A" か "B" を付ける（例：{ "who": "A", "click": [100, 200] }）。wait は2人に共通。screenshot のファイル名の頭には A- か B- が付く。' +
          "click・drag・touch は Chrome への本物の入力として送るため、canvas のゲーム（Godot など）にも届く。ページの中で作った出来事（dispatchEvent）で代えたり、そのための細工を成果物に入れたりしない",
        items: { type: "object" },
      },
    },
  },
};

/** ローカルサーバーを止める（ローカルサーバーを許した社員だけ。sandbox の中からは、前に動かしたサーバーを止められない） */
export const STOP_SERVER_TOOL: ToolDef = {
  name: "stop_server",
  description:
    "あなたがコマンドで立てたサーバーを止める。コードを直したあとに立て直すとき（Expo の Metro など、書き換えを自分で読み直さないサーバー）に使う。sandbox の中のコマンドでは、前に動かしたサーバーを止められないため、AIDC が代わりに止める。作業の終わりに残ったサーバーは AIDC が止めるので、そのために呼ぶ必要はない。",
  inputSchema: {
    type: "object",
    properties: {
      port: { type: "integer", description: "サーバーが待ち受けているポート（ふつうは環境変数 PORT の番号）" },
    },
    required: ["port"],
  },
};

/** iOS での確認（権限「iOS での確認」があるときだけ渡す。Q119） */
export const IOS_TOOL: ToolDef = {
  name: "check_on_ios",
  description:
    "あなたがコマンドで立てた Expo の開発用サーバー（Metro）のアプリを、この Mac の iOS シミュレーターの Expo Go で開き、手順どおりに操作して、画面の要素・スクリーンショット・アプリの記録とエラーを受け取る。" +
    "sandbox の中ではシミュレーターを動かせないため、AIDC が代わりに動かす。端末は毎回新しく作り、終わると消す（保存したデータは次の確認には残らない）。端末からは、あなたの Metro と、server に書いたあなたのサーバーのほかへは通信できない。" +
    `始めるまでに約1分かかるため、確かめたい操作はまとめて steps に書く。同時に動かせるのは1台で、ほかの社員が使っていれば順番を待つ。1回は180秒まで。スクリーンショットは作業フォルダの ${IOS_SHOT_DIR}/ に置かれ、Read で見られる。`,
  inputSchema: {
    type: "object",
    properties: {
      device: { type: "string", enum: ["iphone", "ipad"], description: "端末（既定 iphone）" },
      orientation: { type: "string", enum: ["portrait", "landscape"], description: "縦（既定）か横" },
      appearance: { type: "string", enum: ["light", "dark"], description: "明るい表示（既定）か暗い表示" },
      port: { type: "integer", description: "Metro のポート。省くと、あなたのサーバーの中から見つける" },
      server: {
        type: "integer",
        description:
          "サーバーを通してつながるアプリ（チャット・対戦など）だけ：あなたが立てた、アプリの相手のサーバーのポート。アプリには、開くリンクの #aidc= で住所（http://127.0.0.1:<ポート>）が渡る",
      },
      steps: {
        type: "array",
        description:
          '開いたあとに順に行う操作。{ "tap": "画面の文字か accessibilityLabel か testID" } か { "tap": [x, y] }（"hold": 秒 を添えると長押し）、' +
          '{ "type": "入れる文字" }（先に入力欄を tap する。日本語も入る）、{ "key": "return"|"delete"|"select_all" }、' +
          '{ "scroll": "down"（下の続きを見る）|"up"|"left"|"right" }、{ "wait": 秒 }、{ "screenshot": "名前.png" }、' +
          '{ "elements": true }（画面の要素の一覧。名前と位置）。60個まで。書かなければ、開けるかだけを確かめる',
        items: { type: "object" },
      },
    },
  },
};

/** Unity を動かす（Unity が使える状態で、条件に合うメンバーにだけ渡す。Q122 (11)） */
export const UNITY_TOOL: ToolDef = {
  name: "run_unity",
  description:
    "Unity を画面なしで1回動かす。sandbox の中のコマンドでは Unity が動かないため、AIDC が自分のサンドボックスで囲んで代わりに動かす。外への通信はできない。" +
    "action：create（新しいプロジェクトを URP で作る）、run（編集用の静的メソッドを動かす。method を省くと、取り込みと C# のコンパイルだけを確かめる）、" +
    "import（.unitypackage を取り込む。素材棚の素材は asset に名前を書く）、check（場面・プレハブ・マテリアルの壊れた参照を確かめる）、build（EditorBuildSettings の場面を書き出す）。" +
    `コンパイルの誤り・例外と、Console.WriteLine で「AIDC 」から始めて書いた行を返す。ふつう10〜60秒、初めての取り込みと書き出しは1〜6分かかる（1回${UNITY_LIMIT_SECONDS / 60}分まで）。同時に動かせるのは1つで、ほかの社員が使っていれば順番を待つ。始める前に、スキル「aidc-tools:unity」を読む。`,
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: [...UNITY_ACTIONS] },
      project: {
        ...str,
        description: "Unity のプロジェクトのフォルダ（作業フォルダの中の場所。省くと作業フォルダそのもの）",
      },
      method: {
        ...str,
        description:
          "run で動かすメソッド（例：BuildScene.Run。Assets の Editor フォルダに置いたクラスの、public static で引数のないもの）",
      },
      package: { ...str, description: "import で取り込む .unitypackage の、作業フォルダの中の場所" },
      asset: {
        ...str,
        description:
          "import で取り込む、このプロジェクトの使う素材（素材棚）の名前。AIDC が元のファイルから取り込み、作業フォルダには残さない（package の代わり）",
      },
      target: {
        type: "string",
        enum: ["mac", "ios"],
        description:
          "build の書き出し先（既定 mac）。mac は Build/mac/、ios は Build/ios/（Xcode のプロジェクト）に書き出す",
      },
      graphics: { type: "boolean", description: "run で GPU を使う（ライトマップを焼くときなど。既定 false）" },
    },
    required: ["action"],
  },
};

/** 素材を使う（素材棚。プロジェクトで使う素材が選ばれているときだけメンバーに渡す。Q126） */
export const USE_ASSET_TOOL: ToolDef = {
  name: "use_asset",
  description:
    "このプロジェクトの使う素材（CEO が素材棚から選んだもの）のうち、フォルダの素材の中を見る（list）か、作業フォルダへ写す（copy）。" +
    "元のファイルは読むだけ。Unity のパッケージ（.unitypackage）は run_unity の import で asset に名前を書いて取り込む。" +
    "大きな素材は list で中を見て、要るものだけを part で写す。リンクは写さない。写したら、ライセンスと入手先を成果の資料に記録する。",
  inputSchema: {
    type: "object",
    properties: {
      asset: { ...str, description: "素材の名前（指示文の「使う素材」にあるもの）" },
      action: { type: "string", enum: ["list", "copy"], description: "list は中を見る、copy は作業フォルダへ写す" },
      part: { ...str, description: "素材の中のフォルダかファイル（省くと素材全体）" },
      to: { ...str, description: "copy で写す先の、作業フォルダの中のフォルダ（例：Assets/ThirdParty/足音）" },
      replace: { type: "boolean", description: "写す先に同じ名前のファイルがあれば置き換える（既定 false）" },
    },
    required: ["asset", "action"],
  },
};

/** ゲームの画面を写す（Unity か Godot が使える状態で、条件に合う社員にだけ渡す。Q122 (12)） */
export const CAPTURE_TOOL: ToolDef = {
  name: "capture_game",
  description:
    "run_unity で書き出した Mac 版のゲーム（.app）か、Godot のプロジェクトを、窓を見せずに動かし、指定した時刻の画面を写す。" +
    "sandbox の中のコマンドでは画面を使えないため、AIDC が代わりに動かす。通信はできず、保存したものは残らない。ゲームが「AIDC 」から始めて書いた行（Unity は Debug.Log、Godot は print）と、例外・エラーも返す。キーやタッチの操作はできない（確かめたい場面は、args で渡した引数を見て、ゲームがそこから始まるように作る）。Unity の Mac 版は、写しても遊びが止まらないので、動きの続きを見るときは、1回の起動で時刻を並べて写す（起動が少ないほど速い）。" +
    `写しは作業フォルダの ${APP_SHOT_DIR}/ に置かれ、Read で見られる（git には入らない）。2枚以上写したときは、小さく並べた一覧の絵も1枚返すので、まず一覧を見て、細かく見たいものだけ元の絵を読む（Read した絵は会話に残り、そのあとの返事のたびに読み直されて使用量が増える）。`,
  inputSchema: {
    type: "object",
    properties: {
      app: { ...str, description: "書き出した Mac 版の場所（例：Build/mac/Game.app）" },
      godot: {
        ...str,
        description:
          "app の代わりに、Godot のプロジェクト（project.godot のあるフォルダ。先に --import で取り込んでおく）",
      },
      at: {
        type: "array",
        items: { type: "number" },
        description: "写す時刻。起動からの秒（0.5〜90、8個まで。既定 [3]）",
      },
      width: { type: "integer", description: "幅（既定 1280）" },
      height: { type: "integer", description: "高さ（既定 720）" },
      args: { type: "array", items: str, description: "ゲームに渡す引数（20個まで）" },
    },
  },
};

/** 実機で確かめる（CEO がプロジェクトで端末を許したときだけ渡す。Q128） */
export const DEVICE_TOOL: ToolDef = {
  name: "check_on_device",
  description:
    "この Mac につないだ（ケーブルか同じ Wi-Fi）CEO の iPhone・iPad（実機）で、このプロジェクトの iPhone アプリを動かして確かめる。sandbox の中のコマンドでは実機を使えないため、AIDC が代わりに行う。" +
    "install を書くと、先に、部長が set_launch（kind ios）で添えた iPhone アプリ（Xcode のプロジェクトか実機向けの .app）を、AIDC がビルド・署名して入れる（1〜数分。中身はいまの作業場所のもの）。そのあと args を付けて起動し、アプリが自分で終わるのを seconds まで待ち（過ぎたら止める）、アプリの保存領域から pull の場所を持ち帰る。launch: false で、起動せずに持ち帰るだけもできる（CEO が遊んだあとの記録を読むときなど）。" +
    `持ち帰ったものとアプリの出力は作業フォルダの ${DEVICE_DIR}/ に置かれ、Read で読める（画像も見られる。git には入らない）。アプリが「AIDC 」から始めて書いた行と例外・エラーも返す。` +
    "起動するのは、このプロジェクトのアプリ（AIDC が決めた ID のもの）だけ。タップなどの操作は送れないので、確かめたい場面や測定は、引数を見てアプリが自分で始め、終わったら自分で終わるように作る。記録はアプリの Documents の下に書く。" +
    "端末がロックされていると起動できない。そのときは部長に伝える（部長が CEO に、ロックを外し、自動ロックを「なし」にするよう頼む）。実機は AIDC 全体で同時に1つしか使えないため、ほかの作業が使っていれば終わるまで待つ。",
  inputSchema: {
    type: "object",
    properties: {
      device: { ...str, description: "使う端末の機種の名前（例：iPad、iPhone 17）。使える端末が1台なら省ける" },
      install: {
        type: ["boolean", "string"],
        description:
          "先に入れるもの。部長が set_launch で添えた iPhone アプリの場所（例：Build/ios/Unity-iPhone.xcodeproj）。添えたものが1つなら true でよい",
      },
      launch: { type: "boolean", description: "起動するか（既定 true）。false なら持ち帰るだけ" },
      args: { type: "array", items: str, description: 'アプリに渡す引数（20個まで。例：["-aidcBench", "All"]）' },
      seconds: {
        type: "integer",
        description: `アプリが自分で終わるのを待つ上限（5〜${DEVICE_RUN_SECONDS}秒、既定 120）。過ぎたら止める`,
      },
      pull: {
        type: "array",
        items: str,
        description:
          "持ち帰る場所。アプリの保存領域の中の、Documents・Library・tmp から始まるファイルかフォルダ（8か所まで。例：Documents/AidcLogs）",
      },
    },
  },
};

/** 担当がまだいないステップの assignee に書く言葉 */
const STAFF_WAIT = new Set(["人員待ち", "未定"]);

/** スキル・プラグイン・MCP を、入れずに調べる（Q139） */
const INSPECT_TOOL: ToolDef = {
  name: "inspect_tool",
  description:
    "スキル・プラグイン・MCP を、導入する前に AIDC が調べる（まだ導入しない）。社員が作ったスキルは kind skill とフォルダ（path）と版（version）、置き場のプラグインは kind plugin と名前（name）と置き場（source）、MCP は kind mcp と名前と、url か command・args。中身（スキル・MCP・フック・プログラムの数、サンドボックスの外で動くもの）を返す。プラグインは、読むための写しを作業フォルダに置く。",
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["skill", "plugin", "mcp"] },
      path: { ...str, description: "skill：SKILL.md が入っているフォルダ（作業フォルダからの相対）" },
      version: { ...str, description: "skill：版（例：0.1.0。直して出し直すときは上げる）" },
      name: { ...str, description: "plugin・mcp：名前" },
      source: {
        ...str,
        description:
          "plugin：置き場。GitHub の owner/repo か https の住所（公式は anthropics/claude-plugins-official）",
      },
      url: { ...str, description: "mcp：つなぐ先の住所（https。鍵や合言葉を含めない）" },
      command: { type: "string", enum: ["npx", "uvx"], description: "mcp：この Mac で動かすもの" },
      args: {
        type: "array",
        items: str,
        description: "mcp：引数。パッケージは版を決めて書く（例：-y、@scope/server@1.2.3）",
      },
    },
    required: ["kind"],
  },
};

/** 調べたものの導入を CEO に申請する（Q139） */
const REQUEST_INSTALL_TOOL: ToolDef = {
  name: "request_tool_install",
  description:
    "inspect_tool で調べたものの導入を、CEOに申請する。中のプログラムと公式の説明を自分で読んでから使う。CEOが許可すると AIDC が入れ、tester だけが使えるようになる。ほかに使う人は、確認の結果を見てからCEOが決めるので、申請には書かない。自分では入れない（claude plugin install・claude mcp add を実行しない）。",
  inputSchema: {
    type: "object",
    properties: {
      name: { ...str, description: "inspect_tool で調べたものの名前（スキルは SKILL.md の name）" },
      tester: {
        ...str,
        description: "導入したあとに確かめる社員の@ID（自分とは別の社員。候補は inspect_tool の結果に出る）",
      },
      purpose: { ...str, description: "何に使うか。いまあるものでは足りない理由" },
      author: { ...str, description: "作った人・配っている人と、信頼できると考えた根拠" },
      network: { ...str, description: "通信先と、送るもの（プログラムや説明を読んで確かめたこと）" },
      login: { ...str, description: "要るログインや鍵と、CEOが行う手順。要らなければ「不要」" },
      cost: { ...str, description: "費用。なければ「無料」" },
      alternatives: { ...str, description: "ほかの候補と、これを選んだ理由" },
      risks: { ...str, description: "読んで分かった危ない所。なければ、何を読んで確かめたか" },
      trial: { ...str, description: "スキルだけ：下書きを試した社員と、その結果。試していなければ、その理由" },
    },
    required: ["name", "tester", "purpose", "author", "network", "login", "cost", "alternatives", "risks"],
  },
};

/** 導入したものの確認の結果を出す（Q139 (7)） */
const CHECK_TOOL: ToolDef = {
  name: "report_tool_check",
  description:
    "導入したスキル・道具を、実際の仕事に近いことで試した結果をCEOに出す。CEOはこれを読んで、使う人を決めるか削除する。",
  inputSchema: {
    type: "object",
    properties: {
      name: { ...str, description: "確かめるものの名前（【確かめる道具】）" },
      result: { type: "string", enum: ["ok", "ng"], description: "ok=問題なし、ng=問題あり（使う人を広げない）" },
      tried: { ...str, description: "試した仕事" },
      outcome: { ...str, description: "結果。使わないときとの違いを、数や具体例で書く" },
      problems: { ...str, description: "困った点・危ない動き。なければ「なし」" },
      standalone: {
        ...str,
        description: "スキルだけ：AIDC の道具を使わずに、手順を最後まで終えられたか。終えられなければ、止まった所",
      },
    },
    required: ["name", "result", "tried", "outcome", "problems"],
  },
};
const INSTALL_TOOLS = [INSPECT_TOOL, REQUEST_INSTALL_TOOL, CHECK_TOOL];

/** プレビュー（Q122）の動かし方を添える。AIDC が実際に組み立てて確かめるため、時間がかかる */
const LAUNCH_TOOL: ToolDef = {
  name: "set_launch",
  description:
    "CEOが「プレビュー」で開けるように、アプリの動かし方を成果に添える。AIDC が外への通信のないサンドボックスの中で実際にビルドして確かめ、できなければ理由を返す。出し直すと置き換わる。サーバーが要るアプリ（チャット・対戦など）は server に始めるコマンドを添えると、AIDC が実際に始めて画面が返るかを確かめ、止める。対象は Node.js のサーバーで、画面と WebSocket を1つのポート（環境変数 PORT の番号、127.0.0.1）で配るもの。外への通信と、ほかのサーバー（データベースなど）への接続はできない。Xcode でビルドする iPhone のアプリ（Godot の iOS への書き出しなど）は kind を ios にして、Xcode のプロジェクト（.xcodeproj）の場所を添える（社員はビルドしない）。CEO は「iPhone にインストール」で、AIDC がビルドと署名をして自分の iPhone に入れる。",
  inputSchema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        minItems: 1,
        maxItems: 3,
        description: "動かせるアプリ（ふつうは1件）",
        items: {
          type: "object",
          properties: {
            title: { ...str, description: "アプリの名前" },
            folder: {
              ...str,
              description:
                "アプリのフォルダ（作業フォルダからの相対）。ビルドするなら package.json と node_modules がある所",
            },
            command: {
              ...str,
              description:
                "ビルドのコマンド。Vite は npm run build、Expo は npx expo export --platform web --output-dir dist。そのまま開ける HTML なら省略する",
            },
            output: {
              ...str,
              description: "ビルドしたものが入り、index.html があるフォルダ（folder からの相対。例：dist）",
            },
            server: {
              ...str,
              description:
                "サーバーが要るアプリだけ：サーバーを始めるコマンド（例：npm start、node server.js）。folder で動かす。ビルドが要るなら command も書く。output は書かない",
            },
            device: { type: "string", enum: ["iphone", "ipad", "pc"], description: "合う大きさ" },
            kind: {
              type: "string",
              enum: ["web", "ios"],
              description:
                "web（省略時）：ブラウザで開くアプリ。ios：iPhone のアプリ。folder に Xcode のプロジェクト（.xcodeproj）の場所を書き、command と output は書かない",
            },
          },
          required: ["title", "folder", "device"],
        },
      },
    },
    required: ["items"],
  },
};

export const MANAGER_TOOLS: ToolDef[] = [
  {
    name: "submit_plan",
    description:
      "計画書をCEOに提出し、確認を依頼する。やることをステップとして並べ、各ステップの after に先に完了する必要があるステップを書く（省くと1つ前のステップのあと）。after のステップが終わっていれば、ほかのステップの途中でも依頼できる。CEOが承認するまで作業は始められない。実行中に計画を変える（ステップを足す・直す）ときも、変更後の計画書全体を出し直す。完了したステップは carry_over で引き継ぐ。",
    inputSchema: {
      type: "object",
      properties: {
        summary: { ...str, description: "計画の概要。目標・合格条件の確認方法、人員の過不足、前提を含める" },
        steps: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            properties: {
              title: { ...str, description: "ステップの名前（例：調査）" },
              detail: { ...str, description: "やること" },
              assignee: {
                ...str,
                description:
                  "依頼するメンバーの@ID。そのステップに合うメンバーがいないときは「人員待ち」とし、request_staff でCEOに人員の追加を依頼する",
              },
              deliverable: { ...str, description: "成果物（ファイル名と形式）" },
              check_method: { ...str, description: "成果の確認方法" },
              after: {
                type: "array",
                items: { type: "integer", minimum: 1 },
                description:
                  "先に完了する必要があるステップの番号（自分より小さい番号だけ）。省くと1つ前のステップのあと、[] は最初から始められる。本当に待つ必要があるステップだけを書く（例：設計のあとに分けて作る3つのステップは、どれも [2]）",
              },
              area: {
                ...str,
                description:
                  "このステップの書き込み先（作業フォルダの中のフォルダやファイルを「、」で区切る。例：src/ui/、index.html）。フォルダは末尾に「/」。そのステップで作る試験のファイルも入れる。同時に進みうるステップには必ず書き、互いに重ならないようにする。場所の外への書き込みは AIDC が止める。統合や試験など、ほかと同時に進まないステップは省く（作業フォルダ全体。書くとその外を直せなくなる）",
              },
              carry_over: {
                type: "integer",
                minimum: 1,
                description:
                  "計画の変更のときだけ使う。いまの計画書で完了したステップの番号を書くと、その成果を引き継ぎ、完了として扱う",
              },
              needs: {
                type: "array",
                description:
                  "担当がこのステップで使う権限。【権限】で持っているものも書き、どれも要らなければ []。AIDC が担当の権限と許可ルールに比べ、足りないものだけを計画書の確認でCEOに聞く",
                items: {
                  type: "object",
                  properties: {
                    capability: {
                      ...str,
                      description:
                        "権限の名前（web・command・browser・ios・ultracode・install・github:<owner/repo>:<read・branch・main・release>・skill:<名前>・plugin:<名前>・mcp:<名前>）。run とどちらか1つ",
                    },
                    run: {
                      ...str,
                      description:
                        "サンドボックスの外で動かさないとできないコマンドだけ（例：git push *、gh pr create *、npx cf deploy *、brew install *）。続きが変わる所は * で書き、道具と操作まで書く。作業フォルダの中で済むビルド・試験・npm install などは書かない（capability の command で足りる）",
                    },
                    why: { ...str, description: "何に使うか（CEOが読む。1文）" },
                    recommend: {
                      type: "string",
                      enum: ["project", "always", "ask", "allow"],
                      description:
                        "勧める答え。capability は project（このプロジェクトの間だけ。省いたとき）か always（この社員に常に）、run は ask（毎回確認。省いたとき）か allow（確認なし）。省いたときと違うものを勧めるときだけ書く",
                    },
                    recommend_why: { ...str, description: "勧める理由（recommend を書くとき）" },
                  },
                  required: ["why"],
                },
              },
              ceo_approval: {
                type: "boolean",
                description:
                  "CEOの承認を勧めるステップなら true（回の終わりの承認や、CEOが遊んで・使って確かめるステップなど）。承認が要るかはCEOが計画書の確認で決め、勧めたステップにははじめから印が付く",
              },
            },
            required: ["title", "detail", "assignee", "deliverable", "check_method", "needs"],
          },
        },
      },
      required: ["summary", "steps"],
    },
  },
  {
    name: "request_work",
    description:
      "承認された計画書のステップをメンバーに依頼する。そのステップの after のステップが終わっていないと依頼できない。依頼はすぐに受け付けられ、メンバーの報告はあとで届く。依頼できるステップが複数あれば、続けて依頼する。",
    inputSchema: {
      type: "object",
      properties: {
        step: stepNo,
        instruction: {
          ...str,
          description:
            "依頼文。目的、前のステップの成果（ファイル名と要点）、成果物の形式とファイル名、確認方法を書く。宛先と「ステップN「…」をお願いします。」は AIDC が付けるので書かない",
        },
        documents: {
          type: "array",
          items: str,
          description: "メンバーに読ませる資料室の資料名（list_documents で確かめる）。メンバーは read_document で読む",
        },
        try_skills: {
          type: "array",
          items: str,
          description:
            "この作業だけで試させるスキルの下書き（作業フォルダの中の、SKILL.md が入ったフォルダ）。導入はされず、この担当のこの作業でだけ使える",
        },
      },
      required: ["step", "instruction"],
    },
  },
  {
    name: "review_work",
    description: "メンバーから報告された成果を確認し、受理するか差し戻す。差し戻すと同じメンバーにやり直しを依頼する。",
    inputSchema: {
      type: "object",
      properties: {
        step: stepNo,
        decision: { type: "string", enum: ["accept", "return"] },
        comment: {
          ...str,
          description:
            "確認の観点と結果。差し戻すときは直すべき点と直し方。宛先と「受理しました」「差し戻します」は AIDC が付けるので書かない",
        },
      },
      required: ["step", "decision", "comment"],
    },
  },
  {
    name: "complete_step",
    description:
      "受理した成果でステップを終える。CEOの承認が必要なステップは、AIDCがCEOに確認を依頼し、承認されるまで次に進めない。",
    inputSchema: {
      type: "object",
      properties: {
        step: stepNo,
        summary: { ...str, description: "成果の要点と根拠（CEOが確認するときに読む）" },
        documents: CEO_DOCS,
      },
      required: ["step", "summary"],
    },
  },
  {
    name: "mark_for_ceo",
    description:
      "この回の資料に「CEO向け」の印を付ける（外す）。CEOのメッセージでは、印の付いた資料だけがファイルで出て、ほかは畳まれる。結果のまとめ・手順・見比べの図など、CEOが判断や確認に使う物に付ける。コードや途中のスクリーンショットには付けない。",
    inputSchema: {
      type: "object",
      properties: {
        documents: { ...CEO_DOCS, description: "資料（作業フォルダの中の場所か資料名）" },
        for_ceo: { type: "boolean", description: "印を外すときだけ false" },
      },
      required: ["documents"],
    },
  },
  {
    name: "save_document",
    description: "成果物や途中資料を部署の資料室に保存する。作業フォルダのファイルか、本文を渡す。",
    inputSchema: {
      type: "object",
      properties: {
        title: { ...str, description: "資料の名前" },
        kind: { type: "string", enum: ["deliverable", "working"], description: "deliverable=成果物、working=途中資料" },
        file: { ...str, description: "作業フォルダの中のファイル名（本文の代わり）" },
        body: { ...str, description: "資料の本文（Markdown）" },
      },
      required: ["title", "kind"],
    },
  },
  {
    name: "message_ceo",
    description: "部署の部屋でCEOにメンションして連絡する。CEOの判断や回答が必要なら question を true にする。",
    inputSchema: {
      type: "object",
      properties: {
        body: { ...str, description: "連絡の内容。判断を求めるときは選択肢と影響を書く" },
        question: { type: "boolean", description: "CEOの回答が必要か" },
        documents: CEO_DOCS,
      },
      required: ["body"],
    },
  },
  LAUNCH_TOOL,
  {
    name: "report_completion",
    description:
      "すべてのステップを終えたら、目標・合格条件の達成状況と根拠、プロジェクト実績書を出して完了を報告する。",
    inputSchema: {
      type: "object",
      properties: {
        summary: { ...str, description: "成果の要約" },
        assessment: { ...str, description: "目標・合格条件ごとの達成状況と根拠。確認できなかった項目と残課題" },
        record: { ...str, description: "プロジェクト実績書（Markdown）" },
        documents: CEO_DOCS,
      },
      required: ["summary", "assessment", "record"],
    },
  },
  {
    name: "decide_permission",
    description:
      "メンバーからの権限の申請を却下する。部長は権限を渡せないため、要るものは request_decision（step）でCEOに権限の追加を依頼する。",
    inputSchema: {
      type: "object",
      properties: {
        step: stepNo,
        decision: { type: "string", enum: ["deny"] },
        comment: { ...str, description: "却下の理由と、いまの権限で進める方法" },
      },
      required: ["step", "decision", "comment"],
    },
  },
  {
    name: "request_decision",
    description:
      "CEOの判断が要るときに、選択肢と影響をまとめて決裁を依頼する。権限の追加を依頼するときは、メンバーの申請なら step を、あなた自身に要るなら capability を入れる（選択肢は AIDC が「このプロジェクトの間だけ／常に／いまの部署の全員に常に／許可しない」にする。recommendation でどれを勧めるか示す）。",
    inputSchema: {
      type: "object",
      properties: {
        title: { ...str, description: "決裁してほしいこと（一行）" },
        situation: { ...str, description: "状況と、判断が要る理由" },
        options: {
          type: "array",
          items: {
            type: "object",
            properties: { label: str, impact: { ...str, description: "選んだときの影響" } },
            required: ["label", "impact"],
          },
          description: "選択肢（2つ以上）。権限の追加を依頼するときは省略する",
        },
        recommendation: { ...str, description: "あなたの推奨と理由" },
        documents: CEO_DOCS,
        step: { ...stepNo, description: "メンバーの権限の申請をCEOに上げるときの、ステップの番号" },
        capability: {
          ...str,
          description:
            "あなた自身に要る権限をCEOに依頼するときの権限（web・command・browser・ios・github:<owner/repo>:<段階>・skill:<名前>・plugin:<名前>・mcp:<名前>）",
        },
      },
      required: ["title", "situation", "recommendation"],
    },
  },
  {
    name: "submit_application",
    description:
      "この Mac への導入か、CEOにしかできない準備をCEOに依頼する。type=prepare は、ログイン・契約・サービスの登録・鍵の入力などの準備に使い（社員は代わりに行えない）、service に何を準備するか、purpose にどのステップで要るか、how にどこで何をするかを書く。CEOが「済ませた」を押すと出来事が届く。type=install（省いたとき）は、作業に要る言語や道具がこの Mac に無く、メンバーがサンドボックスの外での実行（CEOの確認つき）でも入れられないもの（パスワードの要るもの、Xcode、ログインやライセンスの要るもの、画面で進めるインストーラ）に使う。CEOが入れて「入れた」を押すと、AIDC が入ったことを確かめる。計画の時点でも、作業の途中でも出せる。",
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["install", "prepare"], description: "依頼の種類（省くと install）" },
        service: {
          ...str,
          description: "入れてほしいものと版（例：Go 1.23 以上）。prepare では準備の名前（例：GitHub へのログイン）",
        },
        purpose: { ...str, description: "なぜ要るか（どのステップで、何のために使うか）" },
        command: { ...str, description: "install のとき必須。入ったかを確かめるコマンドの名前だけ（例：go）" },
        how: { ...str, description: "CEOが行う手順の案内（公式の入手先、コマンド、画面の場所など）" },
        upgrade: { type: "boolean", description: "入っている版が古いために入れ直しを頼むときだけ true" },
      },
      required: ["service", "purpose", "how"],
    },
  },
  {
    name: "request_staff",
    description:
      "計画に要る役割のメンバーが部署にいないときに、CEOに人員の追加を依頼する。CEOが雇用・配属するか、雇用せずに進めるよう指示するまで、該当のステップは「人員待ち」になる。CEOの対応は出来事として届く。",
    inputSchema: {
      type: "object",
      properties: {
        role: { ...str, description: "必要な役割（例：テスト）。「人事 › 役割」にある名前を使う" },
        duties: { ...str, description: "その人に任せる担当業務と、求める人材像（CEOが雇用の案を作るときに使う）" },
        reason: { ...str, description: "いまのメンバーでは足りない理由" },
        steps: {
          type: "array",
          items: { type: "integer", minimum: 1 },
          description: "人員待ちになる計画書のステップの番号",
        },
      },
      required: ["role", "duties", "reason"],
    },
  },
  COUNT_TOOL,
  {
    name: "report_cancellation",
    description:
      "CEOがプロジェクトを中止したときだけ使う。中止時点のプロジェクト実績書を出す。出すとプロジェクトは中止になる。",
    inputSchema: {
      type: "object",
      properties: {
        record: {
          ...str,
          description:
            "中止時点のプロジェクト実績書（Markdown）。行ったこと、終わったステップと成果物、途中のもの、残った課題",
        },
      },
      required: ["record"],
    },
  },
];

const LIBRARY_TOOLS: ToolDef[] = [
  {
    name: "list_documents",
    description:
      "読める資料の一覧を見る。読めるのは、自部署の資料室、会社の資料室、プロジェクトの参考資料（他部署の資料は指定された版）だけ。",
    inputSchema: {
      type: "object",
      properties: { keyword: { ...str, description: "資料名に含まれる言葉（省くとすべて）" } },
    },
  },
  {
    name: "read_document",
    description:
      "資料を読む。文字の資料は本文を返す。1回に返すのは12,000字までで、長い資料は outline: true で見出しの一覧（行番号付き）を見てから、from_line・to_line で要る節を読む。範囲を省いて長い資料を読むと、見出しの一覧と先頭の一部だけを返す。PDF・画像・動画などは作業フォルダの「参考資料」にコピーして置き場所を返す。",
    inputSchema: {
      type: "object",
      properties: {
        title: { ...str, description: "資料名（list_documents の「」の中）" },
        version: { type: "integer", description: "版（省くと読める最新の版）" },
        from_line: { type: "integer", description: "読み始める行（1から。省くと1行目から）" },
        to_line: {
          type: "integer",
          description: "読み終わる行（その行を含む。省くと最後まで。上限を超える分は続きの行番号を返す）",
        },
        outline: {
          type: "boolean",
          description: "true なら本文ではなく見出しの一覧を行番号付きで返す（from_line・to_line で範囲を絞れる）",
        },
      },
      required: ["title"],
    },
  },
];

export const MEMBER_TOOLS: ToolDef[] = [
  {
    name: "submit_report",
    description: "部長に作業の結果を報告する。成果物は作業フォルダにファイルとして保存し、files にファイル名を入れる。",
    inputSchema: {
      type: "object",
      properties: {
        summary: {
          ...str,
          description:
            "何をしたか、確認したこと、残った懸念。宛先と「ステップN「…」の報告です。」は AIDC が付けるので書かない",
        },
        files: { type: "array", items: str, description: "成果物のファイル名（作業フォルダの中）" },
      },
      required: ["summary"],
    },
  },
  {
    name: "request_permission",
    description:
      "作業に必要な権限（道具）が足りないときに、部長に申請する。申請すると作業はここで止まり、決裁が出たら続きから再開する。",
    inputSchema: {
      type: "object",
      properties: {
        capability: {
          ...str,
          description:
            "申請する権限（web=WebSearch・WebFetch、command=Bash、browser=ブラウザでの確認（作業フォルダの HTML や自分のサーバーを Chrome で開いて確かめる）、ios=iOS での確認（Expo で作ったアプリを、自分の Metro から iOS シミュレーターで開いて確かめる。command と合わせて使い、サンドボックスが「標準」かサンドボックスなしのときだけ使える）、ultracode=UltraCode（Workflow の道具でサブエージェントを並列に動かし、網羅的な調査や確かめ合いをする）、skill:<名前>・plugin:<名前>・mcp:<名前>=CEOのスキル・プラグイン・MCP。通信先が足りないだけなら申請せず、Bash の allowed_domains でCEOの確認を受ける）",
        },
        reason: { ...str, description: "何のために要るか、使わないとどうなるか" },
      },
      required: ["capability", "reason"],
    },
  },
  COUNT_TOOL,
  {
    name: "report_blocker",
    description:
      "情報が足りない、判断がつかない、道具や権限が足りないなどで作業を進められないときに、部長に手詰まりを報告する。報告すると作業はここで止まり、部長が判断する。",
    inputSchema: {
      type: "object",
      properties: {
        reason: { ...str, description: "進められない理由（何が足りないか、何を試したか）" },
        impact: { ...str, description: "影響（このままだと成果物や期限にどう響くか）" },
        options: {
          type: "array",
          minItems: 1,
          items: str,
          description: "部長が選べる選択肢（例：条件を緩める、資料を追加する、CEOに確認する）",
        },
      },
      required: ["reason", "impact", "options"],
    },
  },
];

// 資料室を読む道具は部長とメンバーの両方に渡す
MANAGER_TOOLS.push(
  ...LIBRARY_TOOLS,
  BROWSER_TOOL,
  STOP_SERVER_TOOL,
  IOS_TOOL,
  CAPTURE_TOOL,
  DEVICE_TOOL,
  INSPECT_TOOL,
  REQUEST_INSTALL_TOOL,
);
MEMBER_TOOLS.push(
  ...LIBRARY_TOOLS,
  BROWSER_TOOL,
  STOP_SERVER_TOOL,
  IOS_TOOL,
  UNITY_TOOL,
  CAPTURE_TOOL,
  DEVICE_TOOL,
  USE_ASSET_TOOL,
  ...INSTALL_TOOLS,
);

const LAUNCH_IOS_TOOL: ToolDef = {
  ...LAUNCH_TOOL,
  description:
    "Xcode でビルドする iPhone のアプリ（Godot の iOS への書き出しなど）の場所を成果に添える。kind を ios にして、Xcode のプロジェクト（.xcodeproj）の場所を書く（社員はビルドしない）。CEO は「iPhone にインストール」で、AIDC がビルドと署名をして自分の iPhone に入れる。ブラウザで開くアプリは、このプロジェクトでは .claude/launch.json に書くため、ここには添えない。",
};

/** その実行に見せる道具（ブラウザでの確認・サーバーを止める・iOS での確認は、権限があるときだけ） */
export function toolsOf(caller: Caller): ToolDef[] {
  const list = caller.role === "manager" ? MANAGER_TOOLS : MEMBER_TOOLS;
  const hidden = new Set([
    ...(caller.browser ? [] : [BROWSER_TOOL]),
    ...(caller.servers && !caller.tried?.includes("server") ? [] : [STOP_SERVER_TOOL]),
    ...(caller.tried?.includes("count") ? [COUNT_TOOL] : []),
    ...(caller.ios ? [] : [IOS_TOOL]),
    ...(caller.unity ? [] : [UNITY_TOOL]),
    ...(caller.capture ? [] : [CAPTURE_TOOL]),
    ...(caller.device ? [] : [DEVICE_TOOL]),
    ...(caller.assets ? [] : [USE_ASSET_TOOL]),
    ...(caller.install ? [] : [INSPECT_TOOL, REQUEST_INSTALL_TOOL]),
    ...(caller.checking ? [] : [CHECK_TOOL]),
  ]);
  // ブラウザのアプリはプレビュー、iPhone のアプリは実機の切り替えで分け、両方を標準で試すときだけ渡さない（Q137）
  const base = list
    .filter((t) => !hidden.has(t))
    .filter((t) => t !== LAUNCH_TOOL || !["preview", "device"].every((x) => caller.tried?.includes(x as StandardTrial)))
    .map((t) => (t === LAUNCH_TOOL && caller.tried?.includes("preview") ? LAUNCH_IOS_TOOL : t));
  const withGithub = caller.github ? [...base, ...githubToolDefs(caller.github)] : base;
  // 確認の道具は Claude Code が使う（--permission-prompt-tool に指定した道具は社員には見えない。技術検証 M18 t2）
  return caller.confirm ? [...withGithub, PROMPT_TOOL_DEF] : withGithub;
}

/** 確認の道具（Q123）。Claude Code が範囲外の操作のときに呼ぶ */
const PROMPT_TOOL_DEF: ToolDef = {
  name: PROMPT_TOOL,
  description: "AIDC が範囲外の操作をCEOに確認する（Claude Code が使う。社員は呼ばない）",
  inputSchema: { type: "object", properties: {}, additionalProperties: true },
};

/**
 * 道具を呼ぶ（時間のかかる道具も扱う）。ブラウザと iOS での確認は、画面を待つため、ここで非同期に行う。
 * ほかの道具は callTool と同じ
 */
export async function callToolAsync(
  ctx: Ctx,
  caller: Caller,
  name: string,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  if (name === PROMPT_TOOL && caller.confirm) return { text: await permissionPrompt(ctx, caller, input ?? {}) };
  if (isGithubTool(name) && caller.role !== "advisor") {
    if (!toolsOf(caller).some((t) => t.name === name)) return { text: `この道具は使えません：${name}`, isError: true };
    const res = await callGithubTool(
      ctx,
      {
        employeeId: caller.employeeId,
        runId: caller.runId,
        taskId: caller.taskId,
        role: caller.role,
        github: caller.github ?? {},
      },
      name,
      input ?? {},
    );
    addHistory(ctx, {
      kind: `tool:${name}`,
      summary: res.text.slice(0, 200),
      actorId: caller.employeeId,
      runId: caller.runId,
      taskId: caller.taskId,
      data: { input, error: res.isError ?? false },
    });
    return res;
  }
  // この Mac への導入の申請は、出す前に AIDC が確かめ、もう入っているものを CEO に頼ませない（Q118）
  if (name === "submit_application" && input?.type === "install" && input.upgrade !== true) {
    const command = typeof input.command === "string" ? input.command.trim() : "";
    const c = command ? await (ctx.checkTool ?? checkTool)(command) : undefined;
    if (c?.found)
      return {
        text: `「${command}」はこの Mac に入っています（${[c.version, c.path].filter(Boolean).join("、")}）。メンバーのコマンドから使えます。版が足りないときだけ、upgrade を true にして申請してください。`,
        isError: true,
      };
  }
  if (name === LAUNCH_TOOL.name && caller.role === "manager") return attachLaunch(ctx, caller, input ?? {});
  if (name === IOS_TOOL.name && caller.role !== "advisor") return checkOnIos(ctx, caller, input ?? {});
  if (name === UNITY_TOOL.name && caller.role === "member") return runUnity(ctx, caller, input ?? {});
  if (name === CAPTURE_TOOL.name && caller.role !== "advisor") return captureGame(ctx, caller, input ?? {});
  if (name === DEVICE_TOOL.name && caller.role !== "advisor") return checkDevice(ctx, caller, input ?? {});
  if (INSTALL_TOOLS.some((t) => t.name === name) && caller.role !== "advisor")
    return installTool(ctx, caller, name, input ?? {});
  if (name === USE_ASSET_TOOL.name && caller.role === "member") return useAssetTool(ctx, caller, input ?? {});
  if (name !== BROWSER_TOOL.name || caller.role === "advisor") return callTool(ctx, caller, name, input);
  if (!caller.browser)
    return {
      text: `この作業では「ブラウザでの確認」の権限が渡されていません。${askFor(caller, "browser")}`,
      isError: true,
    };
  try {
    const root = callerDir(ctx, caller);
    const ports = await waitForPort(input?.url, () => caller.serverPorts?.() ?? [], caller.signal);
    const opts = normalizeInput(root, input ?? {}, ports);
    const r = await (ctx.checkInBrowser ?? checkInBrowser)(root, opts, { ports });
    const text = resultText(r);
    addHistory(ctx, {
      kind: `tool:${name}`,
      summary: `ブラウザで確認した：${opts.url ?? opts.file}（${opts.people ? "2人分の画面、" : ""}エラー ${r.errors.length}件、スクリーンショット ${r.shots.length}枚）`,
      actorId: caller.employeeId,
      runId: caller.runId,
      taskId: caller.taskId,
      data: { input, version: r.version, errors: r.errors.length, shots: r.shots },
    });
    return { text };
  } catch (e) {
    if (e instanceof BrowserInputError) return { text: e.message, isError: true };
    throw e;
  }
}

/** 足りない権限の頼み方（メンバーは部長に申請し、部長はCEOに依頼する。Q111） */
const askFor = (caller: Caller, c: string) =>
  caller.role === "manager"
    ? `要るときは request_decision の capability に ${c} を入れてCEOに依頼してください`
    : `要るときは request_permission で ${c} を申請してください`;

/** 動かし方を添える（Q122） */
async function attachLaunch(ctx: Ctx, caller: Caller, input: Record<string, unknown>): Promise<ToolResult> {
  // iPhone のアプリは、社員が標準のコマンドで端末に入れて試している（Q137）
  if (
    caller.tried?.includes("device") &&
    Array.isArray(input.items) &&
    input.items.some((i) => (i as { kind?: unknown } | null)?.kind === "ios")
  )
    return {
      text: "このプロジェクトでは、iPhone・iPad のアプリは、メンバーが xcodebuild と xcrun devicectl で端末に入れます（CEO が標準で試しています）。kind ios は添えません",
      isError: true,
    };
  // ブラウザで開くアプリは、標準の .claude/launch.json で試している（Q137）
  if (
    caller.tried?.includes("preview") &&
    Array.isArray(input.items) &&
    input.items.some((i) => (i as { kind?: unknown } | null)?.kind !== "ios")
  )
    return {
      text: "このプロジェクトでは、ブラウザで開くアプリの起動のしかたは .claude/launch.json に書きます（CEO が標準で試しています）。ここに添えられるのは iPhone のアプリ（kind ios）だけです",
      isError: true,
    };
  try {
    const list = await setLaunches(ctx, caller.runId, input.items, caller.signal);
    const titles = list.map((l) => `「${l.title}」`).join("、");
    addHistory(ctx, {
      kind: `tool:${LAUNCH_TOOL.name}`,
      summary: `動かし方を添えた：${titles}`,
      actorId: caller.employeeId,
      runId: caller.runId,
      data: { input },
    });
    return {
      text: [`${titles}の動かし方を添えました。確かめた範囲は次のとおりです（報告にはこの範囲で書いてください）。`]
        .concat(list.map((l) => `- ${launchCheckText(l)}`))
        .join("\n"),
    };
  } catch (e) {
    if (!(e instanceof TryError)) throw e;
    const log = e.log ? `\n出力の終わりの部分：\n${e.log.slice(-3_000)}` : "";
    return { text: `動かし方を添えられませんでした。${e.message}${log}`, isError: true };
  }
}

/** iOS での確認（Q119）。開けるのは、その社員の作業で動いている Metro だけ */
async function checkOnIos(ctx: Ctx, caller: Caller, input: Record<string, unknown>): Promise<ToolResult> {
  if (!caller.ios)
    return {
      text: `この作業では「iOS での確認」が使えません。権限が無いか、このプロジェクトのサンドボックス（「強化」）ではサーバーを立てられないためです。${askFor(caller, "ios")}（command も要り、サンドボックスが「標準」かサンドボックスなしのときだけ使えます）`,
      isError: true,
    };
  try {
    const root = callerDir(ctx, caller);
    const opts = normalizeIosInput(input);
    if (!ctx.ios) throw new IosInputError("この AIDC では iOS での確認を使えません");
    const r = await ctx.ios.check(root, opts, { ports: caller.serverPorts?.() ?? [], signal: caller.signal });
    addHistory(ctx, {
      kind: `tool:${IOS_TOOL.name}`,
      summary: `iOS シミュレーターで確認した：${opts.device === "ipad" ? "iPad" : "iPhone"}（エラー ${r.errors.length}件、スクリーンショット ${r.shots.length}枚）`,
      actorId: caller.employeeId,
      runId: caller.runId,
      taskId: caller.taskId,
      data: { input, device: r.device, opened: r.opened, errors: r.errors.length, shots: r.shots },
    });
    return { text: iosResultText(r) };
  } catch (e) {
    if (e instanceof IosInputError) return { text: e.message, isError: true };
    throw e;
  }
}

/** Unity を動かす（Q122 (11)） */
async function runUnity(ctx: Ctx, caller: Caller, input: Record<string, unknown>): Promise<ToolResult> {
  if (!caller.unity || !ctx.unityHost)
    return { text: "この作業では Unity を使えません。report_blocker で部長に知らせてください", isError: true };
  try {
    const root = callerDir(ctx, caller);
    // 素材棚の素材は、元のファイルを道具の一時置き場に写して取り込み、終わったら消す（Q126）
    const asset =
      input.action === "import" && input.asset !== undefined
        ? assetForRun(ctx.db, caller.runId, input.asset)
        : undefined;
    const staged = asset && stageUnityPackage(root, asset);
    let o: ReturnType<typeof normalizeUnityInput>;
    let r: Awaited<ReturnType<NonNullable<Ctx["unityHost"]>["run"]>>;
    try {
      o = normalizeUnityInput(root, staged ? { ...input, package: staged.rel } : input);
      r = await ctx.unityHost.run(caller.unity.use, { ...caller.unity.scope, root }, o, caller.signal);
    } finally {
      staged?.done();
    }
    addHistory(ctx, {
      kind: `tool:${UNITY_TOOL.name}`,
      summary: `Unity を動かした：${o.action}${o.method ? ` ${o.method}` : ""}${asset ? ` 素材「${asset.name}」` : ""}（${r.code === 0 ? "成功" : "失敗"}、${r.seconds}秒）`,
      actorId: caller.employeeId,
      runId: caller.runId,
      taskId: caller.taskId,
      data: { input, code: r.code, seconds: r.seconds, timedOut: r.timedOut },
    });
    return { text: unityResultText(o, r), ...(r.code !== 0 && { isError: true }) };
  } catch (e) {
    if (e instanceof UnityInputError || e instanceof AssetError) return { text: e.message, isError: true };
    throw e;
  }
}

/** スキルと道具を足す（Q139） */
async function installTool(
  ctx: Ctx,
  caller: Caller,
  name: string,
  input: Record<string, unknown>,
): Promise<ToolResult> {
  if (!toolsOf(caller).some((t) => t.name === name))
    return {
      text:
        name === CHECK_TOOL.name
          ? "この作業で確かめる導入はありません"
          : `この作業では、スキルや道具の導入を申請できません。${askFor(caller, "install")}`,
      isError: true,
    };
  try {
    const text =
      name === INSPECT_TOOL.name
        ? await inspectTool(ctx, caller, input)
        : name === CHECK_TOOL.name
          ? reportToolCheck(ctx, caller, input)
          : requestToolInstall(ctx, caller, input);
    addHistory(ctx, {
      kind: `tool:${name}`,
      summary: text.split("\n")[0] ?? "",
      actorId: caller.employeeId,
      runId: caller.runId,
      taskId: caller.taskId,
      data: { input },
    });
    return { text };
  } catch (e) {
    if (e instanceof ToolInputError) return { text: e.message, isError: true };
    throw e;
  }
}

/** 素材を使う（Q126） */
function useAssetTool(ctx: Ctx, caller: Caller, input: Record<string, unknown>): ToolResult {
  if (!caller.assets) return { text: "このプロジェクトには使う素材が選ばれていません", isError: true };
  try {
    const asset = assetForRun(ctx.db, caller.runId, input.asset);
    const r = useAsset(asset, callerDir(ctx, caller), input, caller.writeArea);
    if (r.copied !== undefined)
      addHistory(ctx, {
        kind: `tool:${USE_ASSET_TOOL.name}`,
        summary: `素材「${asset.name}」を作業フォルダへ写した（ファイル ${r.copied}個）`,
        actorId: caller.employeeId,
        runId: caller.runId,
        taskId: caller.taskId,
        data: { input },
      });
    return { text: r.text };
  } catch (e) {
    if (e instanceof AssetError) return { text: e.message, isError: true };
    throw e;
  }
}

/** ゲームの画面を写す（Q122 (12)） */
async function captureGame(ctx: Ctx, caller: Caller, input: Record<string, unknown>): Promise<ToolResult> {
  if (!caller.capture) return { text: "この作業ではゲームの画面を写せません", isError: true };
  try {
    const root = callerDir(ctx, caller);
    const o = normalizeCaptureInput(root, input);
    const r = await (ctx.captureApp ?? captureApp)(root, o, { ...caller.capture, signal: caller.signal });
    addHistory(ctx, {
      kind: `tool:${CAPTURE_TOOL.name}`,
      summary: `ゲームの画面を写した：${r.shots.length}枚（${r.seconds}秒）`,
      actorId: caller.employeeId,
      runId: caller.runId,
      taskId: caller.taskId,
      data: { input, shots: r.shots, ...(r.sheet && { sheet: r.sheet }), seconds: r.seconds },
    });
    return { text: captureResultText(root, o, r), ...(!r.ok && { isError: true }) };
  } catch (e) {
    if (e instanceof UnityInputError) return { text: e.message, isError: true };
    throw e;
  }
}

/** 実機で確かめる（Q128） */
async function checkDevice(ctx: Ctx, caller: Caller, input: Record<string, unknown>): Promise<ToolResult> {
  if (!caller.device) return { text: "この作業では実機を使えません", isError: true };
  try {
    const o = normalizeDeviceInput(input);
    return await checkOnDevice(ctx, caller, callerDir(ctx, caller), o);
  } catch (e) {
    if (e instanceof DeviceInputError) return { text: e.message, isError: true };
    throw e;
  }
}

const text = (v: unknown, label: string) => {
  if (typeof v !== "string" || !v.trim()) throw new MissingFields([label]);
  return v.trim();
};

/** 行番号の引数（数か数の文字。それ以外は省いたものとする） */
const lineArg = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : Number.NaN;
  return Number.isFinite(n) ? Math.trunc(n) : undefined;
};

const LEAD_MENTION = /^(?:(?:<@[\w-]+>|@[a-z0-9][a-z0-9.-]*)[ \t　]*)+/;

/**
 * AIが書いた文の冒頭から、AIDC が見出しとして付ける文（宛先と「ステップ1「…」をお願いします。」など）の
 * 繰り返しを取り除く。AIは会話の記録に残った見出しをまねて書くことがあり、そのままだと同じ文が2回並ぶ。
 * 見出しと同じ文が続く場合だけ、その前の宛先ごと取り除く。見出ししか書かれていなければ空になる。
 */
export function dropEcho(body: string, echoes: string[]): string {
  let rest = body.trim();
  for (;;) {
    const bare = rest.replace(LEAD_MENTION, "");
    const echo = echoes.find((e) => e && bare.startsWith(e));
    if (!echo) break;
    rest = bare.slice(echo.length).trim();
  }
  return rest;
}

/** 見出しと本文を1つの投稿にする（本文が空なら見出しだけ） */
const headed = (head: string, body: string) => (body ? `${head}\n${body}` : head);

/** 必須の文字列項目をまとめて確かめる（足りないものをすべて示す） */
function requireAll(fields: [unknown, string][]) {
  const missing = fields.filter(([v]) => typeof v !== "string" || !v.trim()).map(([, label]) => label);
  if (missing.length) throw new MissingFields(missing);
}

/** 作業フォルダの中のファイルの場所（外を指す名前は断る） */
function workspaceFile(ctx: Ctx, caller: Caller, runId: string, file: string) {
  // メンバーのステップに作業場所（写し）があれば、その中のファイル（M13 段階C）
  const root = realpathSync(callerDir(ctx, caller, runId));
  const target = resolve(root, file);
  if (!existsSync(target)) throw new ToolError(`作業フォルダに ${file} がありません`);
  const rel = relative(root, realpathSync(target));
  if (rel.startsWith("..") || isAbsolute(rel)) throw new ToolError("作業フォルダの外のファイルは扱えません");
  const st = statSync(join(root, rel));
  if (st.isDirectory())
    throw new ToolError(
      `${file} はフォルダです。ファイルだけを指定してください。書き出したアプリや Xcode のプロジェクト（.app・.xcodeproj）はフォルダなので、報告の文に場所を書きます`,
    );
  if (!st.isFile()) throw new ToolError(`${file} はファイルではありません`);
  return join(root, rel);
}

export function callTool(ctx: Ctx, caller: Caller, name: string, input: Record<string, unknown>): ToolResult {
  if (caller.role === "advisor") return callAdvisorTool(ctx, caller, name, input);
  const allowed = toolsOf(caller).some(
    (t) =>
      t.name === name &&
      ![BROWSER_TOOL, IOS_TOOL, LAUNCH_TOOL, LAUNCH_IOS_TOOL, UNITY_TOOL, CAPTURE_TOOL, USE_ASSET_TOOL].includes(t),
  );
  if (!allowed) return { text: `この道具は使えません：${name}`, isError: true };
  try {
    const res = tx(ctx.db, () => dispatch(ctx, caller, name, input ?? {}));
    addHistory(ctx, {
      kind: `tool:${name}`,
      summary: res.slice(0, 200),
      actorId: caller.employeeId,
      runId: caller.runId,
      taskId: caller.taskId,
      data: { input },
    });
    return { text: res };
  } catch (e) {
    if (e instanceof MissingFields) return correction(ctx, caller, name, input ?? {}, e.fields);
    if (e instanceof ToolError) return { text: e.message, isError: true };
    throw e;
  }
}

/**
 * 必須項目が足りない提出を数え、設定の回数までは作成したAIに訂正を求める。
 * 回数を超えたら、原文と不足項目を責任者（メンバーの提出は部長、部長の提出はCEO）に渡す
 */
function correction(
  ctx: Ctx,
  caller: Caller,
  name: string,
  input: Record<string, unknown>,
  fields: string[],
): ToolResult {
  // 訂正を求める回数は設定（run.corrections）で決める
  const limit = Number(settingValue(ctx.db, "run.corrections"));
  run(
    ctx.db,
    `INSERT INTO tool_corrections (agent_run_id, tool, count) VALUES (?, ?, 1)
     ON CONFLICT (agent_run_id, tool) DO UPDATE SET count = count + 1`,
    caller.agentRunId,
    name,
  );
  const count =
    one<{ count: number }>(
      ctx.db,
      "SELECT count FROM tool_corrections WHERE agent_run_id = ? AND tool = ?",
      caller.agentRunId,
      name,
    )?.count ?? 1;
  if (count <= limit) {
    return {
      text: `必須項目が足りません：${fields.join("、")}。そろえて ${name} を出し直してください（訂正の依頼 ${count}/${limit}回目）`,
      isError: true,
    };
  }
  return { text: tx(ctx.db, () => escalate(ctx, caller, name, input, fields)) };
}

function escalate(ctx: Ctx, caller: Caller, name: string, input: Record<string, unknown>, fields: string[]) {
  const r = one<{ id: string; project_id: string; department_id: string }>(
    ctx.db,
    "SELECT id, project_id, department_id FROM project_runs WHERE id = ?",
    caller.runId,
  );
  if (!r) throw new ToolError("プロジェクトが見つかりません");
  const me = employeeById(ctx.db, caller.employeeId);
  const original = JSON.stringify(input, null, 2);
  const detail = `不足している項目：${fields.join("、")}\n原文（${name}）：\n${original}`;
  addHistory(ctx, {
    kind: "correction_escalated",
    summary: `${me?.name ?? ""}の ${name} は訂正しても必須項目が足りないため、責任者に渡しました`,
    actorId: caller.employeeId,
    runId: r.id,
    taskId: caller.taskId,
    data: { tool: name, fields },
  });
  if (caller.role === "member" && caller.taskId) {
    // 作業は報告として部長に渡し、部長が受理か差し戻しを判断する
    const task = one<{ status: string; step_id: string }>(
      ctx.db,
      "SELECT status, step_id FROM tasks WHERE id = ?",
      caller.taskId,
    );
    if (task?.status === "running") {
      run(
        ctx.db,
        "UPDATE tasks SET status = 'reported', report = ?, updated_at = ? WHERE id = ?",
        `【必須項目が足りないまま届いた報告】\n${detail}`,
        now(),
        caller.taskId,
      );
    }
    const step = one<{ seq: number; title: string }>(
      ctx.db,
      "SELECT seq, title FROM plan_steps WHERE id = ?",
      task?.step_id ?? "",
    );
    addManagerEvent(
      ctx,
      r.id,
      "correction_escalated",
      `@${me?.handle} のステップ${step?.seq}「${step?.title}」の ${name} は、訂正を求めても必須項目が足りませんでした。\n${detail}\n原文を読んで、review_work で受理するか差し戻してください。`,
    );
    ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
    return "訂正の回数を超えたため、原文と不足項目を部長に渡しました。作業はここで終えてください。";
  }
  const title = projectRow(ctx.db, r.project_id)?.title ?? "";
  const reqId = createCeoRequest(ctx, {
    runId: r.id,
    departmentId: r.department_id,
    fromId: caller.employeeId,
    kind: "report",
    title: `必須項目が足りない提出：${title}`,
    body: `部長の ${name} は、訂正を求めても必須項目が足りませんでした。部屋で指示を送ってください。\n${detail}`,
  });
  postMessage(ctx, {
    departmentId: r.department_id,
    runId: r.id,
    senderId: caller.employeeId,
    kind: "system",
    body: `${name} の必須項目（${fields.join("、")}）が足りないまま訂正の回数を超えたため、原文と不足項目をCEOに渡しました。`,
    requestId: reqId,
  });
  return "訂正の回数を超えたため、原文と不足項目をCEOに渡しました。CEOの指示を待ってください。今回の作業はここで終えてください。";
}

/** この Mac への導入の依頼（Q118）。入れるのは CEO で、AIDC は入ったことだけを確かめる */
function installApplication(input: Record<string, unknown>): ApplicationData {
  requireAll([
    [input.service, "service（入れてほしいもの）"],
    [input.purpose, "purpose（なぜ要るか）"],
    [input.command, "command（確かめるコマンドの名前）"],
    [input.how, "how（入れ方の案内）"],
  ]);
  const command = text(input.command, "command（確かめるコマンドの名前）");
  if (!TOOL_NAME.test(command))
    throw new ToolError("command には、コマンドの名前だけを書いてください（例：go。引数やパスは書けません）");
  return {
    type: "install",
    service: text(input.service, "service（入れてほしいもの）"),
    purpose: text(input.purpose, "purpose（なぜ要るか）"),
    usage: "",
    period: "",
    paid: false,
    domains: [],
    install: { command, how: text(input.how, "how（入れ方の案内）") },
  };
}

/** CEOの準備の依頼（ログイン・契約・鍵の入力など。Q138 (5)）。済んだかは CEO が答える */
function prepareApplication(input: Record<string, unknown>): ApplicationData {
  requireAll([
    [input.service, "service（準備の名前）"],
    [input.purpose, "purpose（なぜ要るか）"],
    [input.how, "how（どこで何をするか）"],
  ]);
  return {
    type: "prepare",
    service: text(input.service, "service（準備の名前）"),
    purpose: text(input.purpose, "purpose（なぜ要るか）"),
    usage: "",
    period: "",
    paid: false,
    domains: [],
    prepare: { how: text(input.how, "how（どこで何をするか）") },
  };
}

function dispatch(ctx: Ctx, caller: Caller, name: string, input: Record<string, unknown>): string {
  const r = one<{ id: string; project_id: string; department_id: string; phase: string }>(
    ctx.db,
    "SELECT id, project_id, department_id, phase FROM project_runs WHERE id = ?",
    caller.runId,
  );
  if (!r) throw new ToolError("プロジェクトが見つかりません");
  if (r.phase === "completed" || r.phase === "cancelled") throw new ToolError("このプロジェクトは終了しています");
  const cancelling = Boolean(
    one<{ c: string | null }>(ctx.db, "SELECT cancel_requested_at AS c FROM project_runs WHERE id = ?", r.id)?.c,
  );
  if (cancelling && name !== "report_cancellation") {
    throw new ToolError(
      caller.role === "manager"
        ? "CEOがプロジェクトを中止しました。新しい作業は行わず、report_cancellation で中止時点の実績書を出してください"
        : "CEOがプロジェクトを中止しました。作業はここで終えてください",
    );
  }
  const me = employeeById(ctx.db, caller.employeeId);
  const ceo = ceoId(ctx);
  const ceoHandle = employeeById(ctx.db, ceo)?.handle ?? "ceo";
  const say = (
    kind: Parameters<typeof postMessage>[1]["kind"],
    body: string,
    extra: Partial<Parameters<typeof postMessage>[1]> = {},
  ) =>
    postMessage(ctx, { departmentId: r.department_id, runId: r.id, senderId: caller.employeeId, kind, body, ...extra });
  const plan = () => currentPlan(ctx.db, r.id);
  const approvedStep = (n: unknown) => {
    const p = plan();
    if (p?.status !== "approved") throw new ToolError("計画書がまだ承認されていません");
    const s = p.steps.find((x) => x.seq === n);
    if (!s) throw new ToolError(`ステップ${String(n)}は計画書にありません（1〜${p.steps.length}）`);
    return { plan: p, step: s };
  };
  const latestTask = (stepId: string) =>
    one<{ id: string; status: string; assignee_id: string; attempt: number; instruction: string; report: string }>(
      ctx.db,
      "SELECT * FROM tasks WHERE step_id = ? ORDER BY attempt DESC LIMIT 1",
      stepId,
    );
  /** CEOに見てほしい資料（道具の documents）を回の資料から探す（Q129 (3)） */
  const ceoDocs = (v: unknown) => {
    const refs = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    const { found, missing } = findRunDocuments(ctx.db, r.id, refs);
    if (missing.length)
      throw new ToolError(
        `次の資料はこの回の資料にありません：${missing.join("、")}。save_document で資料室に保存してから、作業フォルダの中の場所か資料名で指定してください`,
      );
    return found;
  };

  switch (name) {
    case "mark_for_ceo": {
      const found = ceoDocs(input.documents);
      if (!found.length) throw new MissingFields(["documents（資料）"]);
      const on = input.for_ceo !== false;
      markForCeo(
        ctx,
        found.map((d) => d.id),
        on,
      );
      return `${found.map((d) => `「${d.title}」`).join("")}${on ? "にCEO向けの印を付けました" : "のCEO向けの印を外しました"}`;
    }
    case "submit_plan": {
      const change = r.phase === "running";
      if (!change && r.phase !== "planning") {
        throw new ToolError(
          r.phase === "plan_review"
            ? "計画書はCEOの確認待ちです。CEOの判断を待ってください"
            : "いまは計画書を出せません。CEOの承認を待っています",
        );
      }
      const before = change ? plan() : null;
      if (change) {
        // 作業中のステップは新しい計画書に引き継げないため、報告を確かめてから変更させる
        const busy = all<{ seq: number; status: string }>(
          ctx.db,
          `SELECT s.seq, t.status FROM tasks t JOIN plan_steps s ON s.id = t.step_id
            WHERE t.run_id = ? AND t.status IN ('queued', 'running', 'reported') ORDER BY s.seq`,
          r.id,
        );
        if (busy.length) {
          const working = busy.filter((b) => b.status !== "reported").map((b) => b.seq);
          const reported = busy.filter((b) => b.status === "reported").map((b) => b.seq);
          throw new ToolError(
            `メンバーに依頼中の作業があります（${[
              working.length ? `${stepList(working)}は作業中` : "",
              reported.length ? `${stepList(reported)}は報告の確認待ち` : "",
            ]
              .filter(Boolean)
              .join("、")}）。報告を受けて review_work で確認してから、計画を変更してください`,
          );
        }
      }
      const steps = Array.isArray(input.steps) ? (input.steps as Record<string, unknown>[]) : [];
      requireAll([
        [input.summary, "summary（計画の概要）"],
        ...steps.flatMap((s, i): [unknown, string][] => [
          [s.title, `ステップ${i + 1}の title`],
          [s.detail, `ステップ${i + 1}の detail`],
          [s.assignee, `ステップ${i + 1}の assignee（担当者）`],
          [s.deliverable, `ステップ${i + 1}の deliverable（成果物）`],
          [s.check_method, `ステップ${i + 1}の check_method（確認方法）`],
        ]),
      ]);
      if (steps.length === 0) throw new MissingFields(["steps（ステップを1つ以上）"]);
      const summary = text(input.summary, "summary（計画の概要）");
      const members = employeeRows(ctx.db).filter(
        (e) => e.department_id === r.department_id && e.position === "member" && e.status === "active",
      );
      const resolved = steps.map((s, i) => {
        const handle = text(s.assignee, `ステップ${i + 1}の assignee`).replace(/^@/, "");
        const waiting = STAFF_WAIT.has(handle);
        const m = waiting ? null : members.find((x) => x.handle === handle);
        if (m === undefined) {
          throw new ToolError(
            `ステップ${i + 1}の @${handle} はこの部署のメンバーではありません（メンバー：${members.map((x) => `@${x.handle}（${x.role_name}）`).join("、")}）。合うメンバーがいなければ「人員待ち」とし、request_staff で人員の追加を依頼してください`,
          );
        }
        return {
          title: text(s.title, `ステップ${i + 1}の title`),
          detail: text(s.detail, `ステップ${i + 1}の detail`),
          assignee: m,
          deliverable: text(s.deliverable, `ステップ${i + 1}の deliverable`),
          check: text(s.check_method, `ステップ${i + 1}の check_method`),
          after: afterOf(s.after, i),
          area: areaOf(s.area, i),
          carried: carriedStep(s.carry_over, i),
          hint: s.ceo_approval === true,
          needs: needsOf(s.needs, i, m?.id ?? null),
        };
      });
      function needsOf(v: unknown, i: number, employeeId: string | null) {
        // 引き継ぐステップは、もう作業をしない
        if (steps[i]?.carry_over !== undefined && steps[i]?.carry_over !== null) return null;
        try {
          return readNeeds({ db: ctx.db, runId: r?.id ?? "", projectId: r?.project_id ?? "", employeeId }, v, i + 1);
        } catch (e) {
          throw e instanceof NeedError ? new ToolError(e.message) : e;
        }
      }
      function areaOf(v: unknown, i: number) {
        if (v === undefined || v === null) return [];
        if (typeof v !== "string") throw new ToolError(`ステップ${i + 1}の area は文字で書いてください（例：src/ui/）`);
        const parsed = parseArea(v, i + 1);
        if ("error" in parsed) throw new ToolError(parsed.error);
        return parsed.paths;
      }
      function afterOf(v: unknown, i: number) {
        const parsed = parseAfter(v, i + 1);
        if ("error" in parsed) throw new ToolError(parsed.error);
        return parsed.after;
      }
      function carriedStep(n: unknown, i: number) {
        if (n === undefined || n === null) return undefined;
        if (!before) throw new ToolError("carry_over は、実行中に計画を変更するときだけ使えます");
        const old = before.steps.find((x) => x.seq === n);
        if (!old) throw new ToolError(`ステップ${i + 1}の carry_over：いまの計画書にステップ${String(n)}はありません`);
        if (old.status !== "done") {
          throw new ToolError(`ステップ${i + 1}の carry_over：いまの計画書のステップ${old.seq}はまだ終わっていません`);
        }
        return old;
      }
      // 同時に進みうるステップどうしは、書き込み先を書き、重ならないようにする（M13 段階C）
      const areaError = areaProblem(
        resolved.map((s, i) => ({ seq: i + 1, after: s.after, area: s.area, done: Boolean(s.carried) })),
      );
      if (areaError) throw new ToolError(areaError);
      const carriedSeqs = resolved.flatMap((s) => (s.carried ? [s.carried.seq] : []));
      if (new Set(carriedSeqs).size !== carriedSeqs.length) {
        throw new ToolError("同じステップを2回以上 carry_over で引き継いでいます");
      }
      const firstNew = resolved.findIndex((s) => !s.carried);
      if (firstNew === -1) throw new ToolError("これから行うステップがありません。新しいステップを入れてください");
      if (resolved.slice(firstNew).some((s) => s.carried)) {
        throw new ToolError("引き継ぐステップ（carry_over）は、これから行うステップより前に並べてください");
      }
      const revision =
        (one<{ n: number }>(ctx.db, "SELECT count(*) AS n FROM plans WHERE run_id = ?", r.id)?.n ?? 0) + 1;
      const planId = newId("plan");
      run(
        ctx.db,
        "INSERT INTO plans (id, run_id, revision, summary, status) VALUES (?, ?, ?, ?, 'submitted')",
        planId,
        r.id,
        revision,
        summary,
      );
      resolved.forEach((s, i) => {
        const stepId = newId("step");
        run(
          ctx.db,
          `INSERT INTO plan_steps (id, plan_id, seq, title, detail, assignee_id, deliverable, check_method, status, return_count, depends_on, area, approval_hint, needs)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          stepId,
          planId,
          i + 1,
          s.title,
          s.detail,
          s.assignee?.id ?? null,
          s.deliverable,
          s.check,
          s.carried ? "done" : "pending",
          s.carried?.returnCount ?? 0,
          JSON.stringify(s.after),
          // 読み取った形（「、」でつなぐ）で残す。メンバーの実行に渡すときに同じ決まりで読み直す
          s.area.join("、"),
          s.hint && !s.carried ? 1 : 0,
          s.needs ? JSON.stringify(s.needs) : "",
        );
        // 引き継いだステップは、作業用ブランチと作業場所も引き継ぐ（統合のステップが取り込めるように。M13 段階C）
        if (s.carried) {
          run(
            ctx.db,
            "UPDATE plan_steps SET (branch, workdir) = (SELECT branch, workdir FROM plan_steps WHERE id = ?) WHERE id = ?",
            s.carried.id,
            stepId,
          );
        }
      });
      const title = projectRow(ctx.db, r.project_id)?.title ?? "";
      const short = planShortages(ctx.db, planId);
      const reqId = createCeoRequest(ctx, {
        runId: r.id,
        departmentId: r.department_id,
        fromId: caller.employeeId,
        kind: "plan_review",
        title: `${change ? "計画の変更" : "計画書"}の確認：${title}${revision > 1 ? `（第${revision}版）` : ""}`,
        body: summary,
        planId,
      });
      setPhase(ctx, r.id, "plan_review");
      say(
        "ceo_request",
        // 概要とステップは計画書で読めるので、メッセージに書き写さない（要件 v0.133）
        `@${ceoHandle} ${change ? "計画を変更したいので、" : ""}計画書${revision > 1 ? `（第${revision}版）` : ""}を${change ? "出し直しました" : "作りました"}。${short.length ? `足りない権限が${short.length}件あるので、あわせて` : ""}確認をお願いします。`,
        { requestId: reqId },
      );
      return `計画書（第${revision}版、${resolved.length}ステップ${carriedSeqs.length ? `、うち${carriedSeqs.length}ステップは完了済みとして引き継ぎ` : ""}）をCEOに提出しました。CEOの確認を待ってください。承認されるまで、いまの計画書のまま止まります。今回の作業はここで終えてください。`;
    }

    case "request_work": {
      // 承認段階はステップごと（M13 段階B）。承認待ちのステップのあとに行うステップは、依存の確かめで止まる
      if (r.phase !== "running" && r.phase !== "awaiting_approval") {
        throw new ToolError(
          {
            planning: "計画書がまだ承認されていません。submit_plan で計画書を出してください",
            plan_review: "計画書のCEOの確認待ちです。承認されるまで依頼できません",
            completion_review: "完了承認待ちです",
          }[r.phase] ?? "いまは依頼できません",
        );
      }
      const { plan: p, step } = approvedStep(input.step);
      const ask = `ステップ${step.seq}「${step.title}」をお願いします。`;
      const instruction = dropEcho(text(input.instruction, "instruction（依頼文）"), [ask]);
      const waits = waitingFor(step, p.steps);
      if (waits.length) {
        const approval = p.steps.filter((s) => waits.includes(s.seq) && s.status === "awaiting_approval");
        const { ready } = readySteps(p);
        throw new ToolError(
          `${p.steps
            .filter((s) => waits.includes(s.seq))
            .map((s) => `ステップ${s.seq}「${s.title}」`)
            .join(
              "・",
            )}が終わっていないため、そのあとに行うステップ${step.seq}はまだ依頼できません${approval.length ? `（${stepList(approval.map((s) => s.seq))}はCEOの承認待ち）` : ""}。${ready.length ? `いま依頼できるステップ：${describeSteps(ctx.db, ready)}` : "いま依頼できるステップはありません"}`,
        );
      }
      if (step.status === "done") throw new ToolError(`ステップ${step.seq}はすでに終わっています`);
      if (step.status === "awaiting_approval") throw new ToolError(`ステップ${step.seq}はCEOの承認待ちです`);
      const last = latestTask(step.id);
      if (last && ["queued", "running", "reported"].includes(last.status)) {
        throw new ToolError(
          last.status === "reported"
            ? `ステップ${step.seq}の報告が届いています。先に review_work で確認してください`
            : `ステップ${step.seq}はすでに依頼済みで、作業中です`,
        );
      }
      if (!step.assigneeId)
        throw new ToolError(
          `ステップ${step.seq}は人員待ちで、担当が決まっていません。CEOが人員を追加したら、submit_plan で担当を入れて計画を出し直してから依頼してください`,
        );
      const assignee = employeeById(ctx.db, step.assigneeId);
      if (!assignee) throw new ToolError(`ステップ${step.seq}の担当が見つかりません`);
      const titles = Array.isArray(input.documents)
        ? input.documents.filter((t): t is string => typeof t === "string" && !!t.trim()).map((t) => t.trim())
        : [];
      const { found, missing } = findReadable(ctx.db, r.id, titles);
      if (missing.length)
        throw new ToolError(
          `次の資料は読める資料にありません：${missing.join("、")}。list_documents で資料名を確かめてください`,
        );
      const instructionWithDocs = [
        instruction,
        found.length ? `参照する資料（read_document で読む）：${found.map((d) => `「${d.title}」`).join("")}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      // スキルの下書きは、導入せずにこの作業でだけ渡す（Q139 (3)）。始まるときに、もう一度中身を確かめて写しを渡す
      let tries: string[];
      try {
        tries = draftSkills(callerDir(ctx, caller), input.try_skills).paths;
      } catch (e) {
        if (e instanceof ToolInputError) throw new ToolError(e.message);
        throw e;
      }
      // 同じメンバーへの2件目の依頼は受け付け、前の作業が終わってから始める（実行管理が1人1件ずつ動かす）
      const earlier = one<{ seq: number }>(
        ctx.db,
        `SELECT s.seq FROM tasks t JOIN plan_steps s ON s.id = t.step_id
          WHERE t.run_id = ? AND t.assignee_id = ? AND t.status IN ('queued', 'running') ORDER BY t.created_at LIMIT 1`,
        r.id,
        assignee.id,
      );
      const taskId = newId("task");
      const attempt = (last?.attempt ?? 0) + 1;
      run(
        ctx.db,
        "INSERT INTO tasks (id, run_id, step_id, assignee_id, requester_id, attempt, instruction, grants, try_skills, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        taskId,
        r.id,
        step.id,
        assignee.id,
        caller.employeeId,
        attempt,
        instructionWithDocs || ask,
        "[]",
        JSON.stringify(tries),
        now(),
        now(),
      );
      run(ctx.db, "UPDATE plan_steps SET status = 'in_progress' WHERE id = ?", step.id);
      syncApprovalPhase(ctx, r.id);
      say("request", headed(`@${assignee.handle} ${ask}`, instructionWithDocs), {
        taskId,
        mentions: [assignee.id],
      });
      ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
      ctx.kick();
      // 権限は社員とプロジェクトの権限で決まる（Q110）。部長が依頼ごとに渡す仕組みはない
      const caps = capabilitiesOf(ctx.db, { employeeId: assignee.id, runId: r.id });
      const others = readySteps(p).ready.filter((s) => s.id !== step.id);
      return `ステップ${step.seq}を @${assignee.handle} に依頼しました（${attempt}回目、@${assignee.handle} が使える権限：${caps.length ? caps.map(capabilityLabel).join("、") : "ファイルの読み書きだけ"}${input.grant !== undefined ? "。権限は社員の権限で決まるため、grant は使いません" : ""}）。${earlier ? `@${assignee.handle} はステップ${earlier.seq}の作業が終わってから、このステップを始めます。` : ""}${
        others.length
          ? `ほかに依頼できるステップ（${describeSteps(ctx.db, others)}）があります。続けて request_work で依頼してください。報告はあとで届きます。`
          : "報告が届いたらお知らせします。今回の作業はここで終えてください。"
      }`;
    }

    case "review_work": {
      const { step } = approvedStep(input.step);
      const decision = input.decision;
      const comment = dropEcho(
        text(input.comment, "comment（確認の結果）"),
        decision === "accept"
          ? [`ステップ${step.seq}の成果を受理しました。`, "受理しました。", "受理します。"]
          : [`ステップ${step.seq}を差し戻します。`, "差し戻します。"],
      );
      const last = latestTask(step.id);
      if (last?.status !== "reported") throw new ToolError(`ステップ${step.seq}に確認待ちの報告はありません`);
      const assignee = employeeById(ctx.db, last.assignee_id);
      if (decision === "accept") {
        run(
          ctx.db,
          "UPDATE tasks SET status = 'accepted', review = ?, updated_at = ? WHERE id = ?",
          comment,
          now(),
          last.id,
        );
        say("review", `@${assignee?.handle} ステップ${step.seq}の成果を受理しました。${comment}`, { taskId: last.id });
        ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
        return `ステップ${step.seq}の成果を受理しました。complete_step でステップを終えてください。`;
      }
      if (decision !== "return") throw new ToolError("decision は accept か return です");
      run(
        ctx.db,
        "UPDATE tasks SET status = 'returned', review = ?, updated_at = ? WHERE id = ?",
        comment,
        now(),
        last.id,
      );
      run(ctx.db, "UPDATE plan_steps SET return_count = return_count + 1 WHERE id = ?", step.id);
      const taskId = newId("task");
      run(
        ctx.db,
        "INSERT INTO tasks (id, run_id, step_id, assignee_id, requester_id, attempt, instruction, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        taskId,
        r.id,
        step.id,
        last.assignee_id,
        caller.employeeId,
        last.attempt + 1,
        `${last.instruction}\n\n【差し戻し（${last.attempt}回目の成果への指摘）】\n${comment}`,
        now(),
        now(),
      );
      say("review", `@${assignee?.handle} ステップ${step.seq}を差し戻します。${comment}`, {
        taskId,
        mentions: last.assignee_id ? [last.assignee_id] : [],
      });
      ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
      ctx.kick();
      return `ステップ${step.seq}を差し戻し、@${assignee?.handle} にやり直しを依頼しました。報告が届いたらお知らせします。今回の作業はここで終えてください。`;
    }

    case "complete_step": {
      const { plan: p, step } = approvedStep(input.step);
      const summary = text(input.summary, "summary（成果の要点と根拠）");
      const attach = ceoDocs(input.documents);
      if (step.status === "done") throw new ToolError(`ステップ${step.seq}はすでに終わっています`);
      if (step.status === "awaiting_approval") throw new ToolError(`ステップ${step.seq}はCEOの承認待ちです`);
      const last = latestTask(step.id);
      if (last?.status !== "accepted")
        throw new ToolError(`ステップ${step.seq}の成果がまだ受理されていません。review_work で受理してください`);
      if (!step.needsApproval) {
        markForCeo(
          ctx,
          attach.map((d) => d.id),
          true,
        );
        run(ctx.db, "UPDATE plan_steps SET status = 'done' WHERE id = ?", step.id);
        tidyAfterDone(ctx, r.id);
        syncApprovalPhase(ctx, r.id);
        ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
        const done = { ...p, steps: p.steps.map((s) => (s.id === step.id ? { ...s, status: "done" as const } : s)) };
        return `ステップ${step.seq}を終えました。${nextStepsAdvice(ctx.db, done)}`;
      }
      run(ctx.db, "UPDATE plan_steps SET status = 'awaiting_approval' WHERE id = ?", step.id);
      const reqId = createCeoRequest(ctx, {
        runId: r.id,
        departmentId: r.department_id,
        fromId: caller.employeeId,
        kind: "stage_approval",
        title: `ステップ${step.seq}「${step.title}」の承認`,
        body: summary,
        stepId: step.id,
      });
      attachToRequest(ctx, reqId, attach);
      syncApprovalPhase(ctx, r.id);
      say(
        "ceo_request",
        `@${ceoHandle} ステップ${step.seq}「${step.title}」が終わりました。承認をお願いします。\n${summary}`,
        {
          requestId: reqId,
        },
      );
      const held = p.steps.filter((s) => s.after.includes(step.seq)).map((s) => s.seq);
      const rest = {
        ...p,
        steps: p.steps.map((s) => (s.id === step.id ? { ...s, status: "awaiting_approval" as const } : s)),
      };
      return `ステップ${step.seq}の承認をCEOに依頼しました。${held.length ? `承認されるまで、${stepList(held)}は始められません。` : ""}${nextStepsAdvice(ctx.db, rest)}`;
    }

    case "list_documents":
      return listForAgent(ctx.db, r.id, typeof input.keyword === "string" ? input.keyword.trim() : "");

    case "read_document": {
      const res = readForAgent(
        ctx,
        { runId: r.id, employeeId: caller.employeeId },
        typeof input.title === "string" ? input.title.trim() : "",
        typeof input.version === "number" ? input.version : undefined,
        { fromLine: lineArg(input.from_line), toLine: lineArg(input.to_line), outline: input.outline === true },
      );
      if (!res.ok) throw new ToolError(res.text);
      return res.text;
    }

    case "save_document": {
      const title = text(input.title, "title（資料の名前）");
      const kind = input.kind === "working" ? "working" : "deliverable";
      const file = typeof input.file === "string" && input.file.trim() ? input.file.trim() : "";
      const doc = saveDocument(ctx, {
        departmentId: r.department_id,
        runId: r.id,
        title,
        kind,
        authorId: caller.employeeId,
        ...(file
          ? { file: workspaceFile(ctx, caller, r.id, file), path: file }
          : { body: text(input.body, "file か body") }),
      });
      if (doc.unchanged)
        return `資料室の「${title}」（第${doc.version}版）と同じ内容のため、新しい版は作りませんでした。`;
      ctx.bus.emit({ topic: "projects", projectId: r.project_id });
      return `資料室に「${title}」（第${doc.version}版）を保存しました。`;
    }

    case "message_ceo": {
      const body = text(input.body, "body（連絡の内容）");
      const attach = ceoDocs(input.documents);
      if (input.question === true) {
        // 止まったあとのやり直しで同じ質問を二重に出さない（T3）
        const same = one<{ id: string }>(
          ctx.db,
          "SELECT id FROM ceo_requests WHERE run_id = ? AND kind = 'question' AND status = 'open' AND body = ?",
          r.id,
          tokenize(ctx.db, body),
        );
        if (same) return "同じ質問をすでにCEOに出しています。回答が届いたらお知らせします。";
        const reqId = createCeoRequest(ctx, {
          runId: r.id,
          departmentId: r.department_id,
          fromId: caller.employeeId,
          kind: "question",
          title: `質問：${body.slice(0, 40)}`,
          body,
        });
        attachToRequest(ctx, reqId, attach);
        say("ceo_request", `@${ceoHandle} ${body}`, { requestId: reqId });
        return "CEOに質問しました。回答が届いたらお知らせします。回答が必要な作業はここで止めてください。";
      }
      const text_ = `@${ceoHandle} ${body}`;
      const lastSaid = one<{ body: string }>(
        ctx.db,
        "SELECT body FROM messages WHERE run_id = ? AND sender_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
        r.id,
        caller.employeeId,
      );
      if (lastSaid?.body === tokenize(ctx.db, text_)) return "同じ内容をすでにCEOに連絡しています。";
      markForCeo(
        ctx,
        attach.map((d) => d.id),
        true,
      );
      say("text", text_, { mentions: [ceo], ...(attach[0] ? { documentId: attach[0].id } : {}) });
      return "CEOに連絡しました。";
    }

    case "report_completion": {
      const p = plan();
      if (p?.status !== "approved") throw new ToolError("計画書がまだ承認されていません");
      const left = p.steps.filter((s) => s.status !== "done");
      if (left.length)
        throw new ToolError(`終わっていないステップがあります：${left.map((s) => `ステップ${s.seq}`).join("、")}`);
      if (r.phase !== "running") throw new ToolError("いまは完了を報告できません");
      requireAll([
        [input.summary, "summary（成果の要約）"],
        [input.assessment, "assessment（達成状況と根拠）"],
        [input.record, "record（プロジェクト実績書）"],
      ]);
      const summary = text(input.summary, "summary（成果の要約）");
      const assessment = text(input.assessment, "assessment（達成状況と根拠）");
      const record = text(input.record, "record（プロジェクト実績書）");
      const attach = ceoDocs(input.documents);
      const project = projectRow(ctx.db, r.project_id);
      const doc = saveDocument(ctx, {
        departmentId: r.department_id,
        runId: r.id,
        title: `プロジェクト実績書：${project?.title ?? ""}`,
        kind: "record",
        authorId: caller.employeeId,
        body: record,
      });
      const body = `${summary}\n\n【目標・合格条件の達成状況】\n${assessment}`;
      if (project?.completion_approval === 1) {
        const reqId = createCeoRequest(ctx, {
          runId: r.id,
          departmentId: r.department_id,
          fromId: caller.employeeId,
          kind: "completion_approval",
          title: `完了承認：${project.title}`,
          body,
        });
        attachToRequest(ctx, reqId, attach);
        setPhase(ctx, r.id, "completion_review");
        say("ceo_request", `@${ceoHandle} すべてのステップが終わりました。完了承認をお願いします。\n${body}`, {
          requestId: reqId,
          documentId: doc.id,
        });
        return "完了承認をCEOに依頼しました。実績書を資料室に保存しました。今回の作業はここで終えてください。";
      }
      say("report", `@${ceoHandle} プロジェクトが完了しました。\n${body}`, { documentId: doc.id, mentions: [ceo] });
      // 回を終えると未対応の依頼を取り下げるため、完了の報告は終えたあとに置く（CEOが確認するまで受信箱に残す）
      finishRun(ctx, r.id, "completed");
      const reportId = createCeoRequest(ctx, {
        runId: r.id,
        departmentId: r.department_id,
        fromId: caller.employeeId,
        kind: "report",
        title: `完了の報告：${project?.title ?? ""}`,
        body,
      });
      attachToRequest(ctx, reportId, attach);
      return "完了を報告しました。プロジェクトは完了です。";
    }

    case "stop_server": {
      const port = Number(input.port);
      const ports = caller.serverPorts?.() ?? [];
      if (!Number.isInteger(port) || !caller.stopServer?.(port))
        throw new ToolError(
          `ポート ${String(input.port)} で動いている、あなたのサーバーはありません（いま動いているもの：${ports.join("、") || "なし"}）`,
        );
      return `ポート ${port} のサーバーを止めました。同じポートで立て直せます`;
    }
    case "count_text": {
      const file = text(input.file, "file（ファイル名）");
      const body = readFileSync(workspaceFile(ctx, caller, r.id, file), "utf8");
      const lines = body.split(/\r?\n/);
      if (lines.at(-1) === "") lines.pop();
      const chars = [...body.replace(/\r?\n/g, "")].length;
      const noSpace = [...body.replace(/\s/g, "")].length;
      const paragraphs = body.split(/\n\s*\n/).filter((p) => p.trim()).length;
      return `${file}：文字数 ${chars}（空白・改行を除くと ${noSpace}）、行数 ${lines.length}（空行を除くと ${lines.filter((l) => l.trim()).length}）、段落 ${paragraphs}`;
    }

    case "request_permission": {
      if (!caller.taskId) throw new ToolError("申請する作業がありません");
      const task = one<{ id: string; status: string; step_id: string; grants: string }>(
        ctx.db,
        "SELECT id, status, step_id, grants FROM tasks WHERE id = ?",
        caller.taskId,
      );
      if (task?.status !== "running") throw new ToolError("この作業はすでに報告済みか、取り消されています");
      requireAll([
        [input.capability, "capability（申請する権限）"],
        [input.reason, "reason（理由）"],
      ]);
      const c = parseCapability(input.capability);
      if (!c)
        throw new ToolError(`「${String(input.capability)}」は申請できる権限ではありません（${CAPABILITY_HELP}）`);
      const have = capabilitiesOf(ctx.db, {
        employeeId: caller.employeeId,
        runId: r.id,
        extra: capabilityList(task.grants),
      });
      if (have.includes(c)) throw new ToolError(`「${capabilityLabel(c)}」はすでに使えます`);
      notOnTrial(ctx, r.id, c);
      const reason = text(input.reason, "reason（理由）");
      const j = judge(ctx.db, r.id, c);
      const permId = newId("perm");
      run(
        ctx.db,
        "INSERT INTO permission_requests (id, run_id, task_id, requester_id, capability, reason) VALUES (?, ?, ?, ?, ?, ?)",
        permId,
        r.id,
        task.id,
        caller.employeeId,
        c,
        reason,
      );
      const label = capabilityLabel(c);
      run(
        ctx.db,
        "UPDATE tasks SET status = 'queued', hold = ?, updated_at = ? WHERE id = ?",
        `申請：${label}（部長の確認待ち）`,
        now(),
        task.id,
      );
      const step = one<{ seq: number; title: string }>(
        ctx.db,
        "SELECT seq, title FROM plan_steps WHERE id = ?",
        task.step_id,
      );
      const managerId = one<{ manager_id: string }>(
        ctx.db,
        "SELECT manager_id FROM departments WHERE id = ?",
        r.department_id,
      )?.manager_id;
      const managerHandle = managerId ? employeeById(ctx.db, managerId)?.handle : undefined;
      say(
        "request",
        `@${managerHandle} 申請：ステップ${step?.seq}の作業で「${label}」を使わせてください。\n理由：${reason}`,
        {
          taskId: task.id,
          mentions: managerId ? [managerId] : [],
        },
      );
      addManagerEvent(
        ctx,
        r.id,
        "permission_requested",
        `@${me?.handle} からステップ${step?.seq}「${step?.title}」の作業で「${label}」（${c}）を使う申請が届きました。\n理由：${reason}\n${
          j.ok
            ? `要るなら request_decision（step: ${step?.seq}）でCEOに権限の追加を依頼し、このプロジェクトの間だけ・この社員に常に・いまの部署の全員に常に、のどれを勧めるかを recommendation に書いてください。要らなければ decide_permission で却下し、いまの権限で進める方法を指示してください。`
            : `${judgeText(j.reason)}。decide_permission で却下し、使わずに進める方法を指示してください。どうしても要るなら message_ceo でCEOに相談してください。`
        }`,
      );
      ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
      return "部長に申請しました。決裁が出たら、続きから再開します。作業はここで止めてください。";
    }

    case "decide_permission": {
      const { step } = approvedStep(input.step);
      const last = latestTask(step.id);
      const perm = last
        ? one<{ id: string; capability: string; status: string }>(
            ctx.db,
            "SELECT id, capability, status FROM permission_requests WHERE task_id = ? AND status IN ('open', 'escalated') ORDER BY created_at DESC LIMIT 1",
            last.id,
          )
        : undefined;
      if (!perm || !last) throw new ToolError(`ステップ${step.seq}に決裁待ちの申請はありません`);
      if (perm.status === "escalated") throw new ToolError("この申請はCEOの決裁待ちです");
      if (input.decision === "approve")
        throw new ToolError(
          `部長は権限を渡せません。要るなら request_decision（step: ${step.seq}）でCEOに権限の追加を依頼してください`,
        );
      if (input.decision !== "deny") throw new ToolError("decision は deny です");
      const comment = text(input.comment, "comment（却下の理由）");
      const c = perm.capability as Capability;
      settlePermission(ctx, perm.id, false, caller.employeeId, comment);
      const member = employeeById(ctx.db, last.assignee_id);
      say("decision", `@${member?.handle} 申請の「${capabilityLabel(c)}」を却下します。${comment}`, {
        taskId: last.id,
        mentions: [last.assignee_id],
      });
      return `申請を却下しました。@${member?.handle} が作業を再開します。今回の作業はここで終えてください。`;
    }

    case "request_decision": {
      requireAll([
        [input.title, "title（決裁してほしいこと）"],
        [input.situation, "situation（状況と理由）"],
        [input.recommendation, "recommendation（推奨と理由）"],
      ]);
      const title = text(input.title, "title（決裁してほしいこと）");
      const situation = text(input.situation, "situation（状況と理由）");
      const recommendation = text(input.recommendation, "recommendation（推奨と理由）");
      let options: { label: string; impact: string }[] = [];
      let stepId: string | undefined;
      let permId: string | undefined;
      let permission: PermissionAsk | undefined;
      /** 権限の追加の選択肢（Q111）。順番は permissionScopeOf と合わせる */
      const scopeOptions = (who: string, label: string, self: boolean) => [
        {
          label: "このプロジェクトの間だけ持たせる",
          impact: `このプロジェクトが終わるまで、${who}が「${label}」を使えます`,
        },
        {
          label: `${self ? "部長" : "この社員"}に常に持たせる`,
          impact: `${who}が、ほかのプロジェクトでも「${label}」を使えます（異動してもついていきます）`,
        },
        {
          label: "現在の部署の全員に常に持たせる",
          impact: `現在部署にいる部長とメンバーの全員が、ほかのプロジェクトでも「${label}」を使えます（後から入る社員には持たせません）`,
        },
        { label: "許可しない", impact: "現在使える権限で進めます。進められなければ部長が計画を見直します" },
      ];
      if (input.step !== undefined && input.step !== null) {
        const { step } = approvedStep(input.step);
        const last = latestTask(step.id);
        const perm = last
          ? one<{ id: string; capability: string }>(
              ctx.db,
              "SELECT id, capability FROM permission_requests WHERE task_id = ? AND status = 'open' ORDER BY created_at DESC LIMIT 1",
              last.id,
            )
          : undefined;
        if (!perm || !last) throw new ToolError(`ステップ${step.seq}にCEOに上げられる申請はありません`);
        const j = judge(ctx.db, r.id, perm.capability as Capability);
        if (!j.ok)
          throw new ToolError(`「${capabilityLabel(perm.capability)}」は依頼できません：${judgeText(j.reason)}`);
        const label = capabilityLabel(perm.capability);
        const member = employeeById(ctx.db, last.assignee_id);
        options = scopeOptions(`@${member?.handle}`, label, false);
        stepId = step.id;
        permId = perm.id;
        permission = { employeeId: last.assignee_id, capability: perm.capability as Capability, permissionId: perm.id };
        run(
          ctx.db,
          "UPDATE tasks SET hold = ?, updated_at = ? WHERE id = ?",
          `申請：${label}（CEOの決裁待ち）`,
          now(),
          last.id,
        );
      } else if (input.capability !== undefined && input.capability !== null && input.capability !== "") {
        const c = parseCapability(input.capability);
        if (!c)
          throw new ToolError(`「${String(input.capability)}」は依頼できる権限ではありません（${CAPABILITY_HELP}）`);
        const have = capabilitiesOf(ctx.db, {
          employeeId: caller.employeeId,
          runId: r.id,
        });
        if (have.includes(c)) throw new ToolError(`「${capabilityLabel(c)}」はすでに使えます`);
        notOnTrial(ctx, r.id, c);
        const j = judge(ctx.db, r.id, c);
        if (!j.ok) throw new ToolError(`「${capabilityLabel(c)}」は依頼できません：${judgeText(j.reason)}`);
        options = scopeOptions(`部長（@${me?.handle}）`, capabilityLabel(c), true);
        permission = { employeeId: caller.employeeId, capability: c };
      } else {
        options = Array.isArray(input.options)
          ? (input.options as Record<string, unknown>[])
              .filter((o) => typeof o?.label === "string" && o.label.trim())
              .map((o) => ({
                label: String(o.label).trim(),
                impact: typeof o.impact === "string" ? o.impact.trim() : "",
              }))
          : [];
        if (options.length < 2) throw new MissingFields(["options（選択肢を2つ以上）"]);
      }
      const reqId = createCeoRequest(ctx, {
        runId: r.id,
        departmentId: r.department_id,
        fromId: caller.employeeId,
        kind: "decision",
        title: `決裁：${title}`,
        body: `${situation}\n\n【部長の推奨】${recommendation}`,
        stepId,
        options,
        ...(permission ? { data: { permission } } : {}),
      });
      if (permId)
        run(
          ctx.db,
          "UPDATE permission_requests SET status = 'escalated', ceo_request_id = ? WHERE id = ?",
          reqId,
          permId,
        );
      say(
        "ceo_request",
        `@${ceoHandle} 決裁をお願いします：${title}\n${situation}\n${options.map((o, i) => `${i + 1}. ${o.label}：${o.impact}`).join("\n")}\n推奨：${recommendation}`,
        { requestId: reqId },
      );
      ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
      return "CEOに決裁を依頼しました。回答が届いたらお知らせします。今回の作業はここで終えてください。";
    }

    case "request_staff": {
      requireAll([
        [input.role, "role（必要な役割）"],
        [input.duties, "duties（担当業務と人材像）"],
        [input.reason, "reason（足りない理由）"],
      ]);
      if (!["planning", "plan_review", "running"].includes(r.phase))
        throw new ToolError("いまは人員の追加を依頼できません（計画中か実行中に依頼します）");
      const open = one<{ id: string }>(
        ctx.db,
        "SELECT id FROM ceo_requests WHERE run_id = ? AND kind = 'staffing' AND status = 'open'",
        r.id,
      );
      if (open) throw new ToolError("対応待ちの人員の追加依頼があります。CEOの対応を待ってください");
      const role = text(input.role, "role（必要な役割）");
      const duties = text(input.duties, "duties（担当業務と人材像）");
      const reason = text(input.reason, "reason（足りない理由）");
      const steps = Array.isArray(input.steps)
        ? [...new Set(input.steps.map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b)
        : [];
      const roleRow = one<{ id: string }>(
        ctx.db,
        "SELECT id FROM roles WHERE name = ? AND position = 'member' AND deleted_at IS NULL",
        role,
      );
      const data: StaffingData = { role, roleId: roleRow?.id ?? null, duties, reason, steps };
      const where = steps.length ? `（ステップ${steps.join("・")}）` : "";
      const reqId = createCeoRequest(ctx, {
        runId: r.id,
        departmentId: r.department_id,
        fromId: caller.employeeId,
        kind: "staffing",
        title: `人員の追加：${role}${where}`,
        body: `${duties}

【足りない理由】${reason}`,
        data,
      });
      say(
        "ceo_request",
        `@${ceoHandle} 人員の追加をお願いします：役割「${role}」${where}
担当業務：${duties}
理由：${reason}`,
        { requestId: reqId },
      );
      ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" }, { topic: "inbox" });
      return `CEOに人員の追加を依頼しました${roleRow ? "" : `（役割「${role}」は「人事 › 役割」にないため、CEOが役割を選びます）`}。CEOが雇用・配属するか、雇用せずに進めるよう指示すると、出来事として届きます。それまで${where || "該当のステップ"}は人員待ちです。`;
    }

    case "submit_application": {
      // この Mac への導入の依頼だけ（Q118）。外部サービスの閲覧と置き場の追加は v0.108 で除いた
      const type = input.type ?? "install";
      if (type !== "install" && type !== "prepare")
        throw new ToolError(
          type === "registry"
            ? "置き場の追加の申請は無くなりました。サンドボックス「強化」で通信が要るときは、メンバーが Bash の allowed_domains を付けてCEOの確認を受けます"
            : "外部サービスの閲覧の申請は無くなりました。Web で読むものは権限「WebSearch・WebFetch」で読みます（無ければ権限の依頼で足します）",
        );
      const data = type === "prepare" ? prepareApplication(input) : installApplication(input);
      const dup = all<{ data: string }>(
        ctx.db,
        "SELECT data FROM ceo_requests WHERE run_id = ? AND kind = 'application' AND status = 'open'",
        r.id,
      )
        .map((x) => JSON.parse(x.data) as ApplicationData)
        .some((x) => applicationType(x) === type && x.service === data.service);
      if (dup) throw new ToolError(`「${data.service}」の依頼はすでに出しています。CEOの対応を待ってください`);
      const label = APPLICATION_TYPE_LABEL[type];
      const reqId = createCeoRequest(ctx, {
        runId: r.id,
        departmentId: r.department_id,
        fromId: caller.employeeId,
        kind: "application",
        title: `${label}：${data.service}`,
        body: data.purpose,
        data,
      });
      say(
        "ceo_request",
        type === "prepare"
          ? `@${ceoHandle} 準備をお願いします：${data.service}\n理由：${data.purpose}\nすること：${data.prepare?.how ?? ""}\n済んだら、依頼の「済ませた」を押してください。`
          : `@${ceoHandle} この Mac への導入をお願いします：${data.service}\n理由：${data.purpose}\n入れ方：${data.install?.how ?? ""}\n入れたら、依頼の「入れた」を押してください。AIDC が「${data.install?.command ?? ""}」を確かめます。`,
        { requestId: reqId },
      );
      ctx.bus.emit({ topic: "projects", projectId: r.project_id });
      return `CEOに${label}を依頼しました。CEOが対応すると出来事として届きます。それまで、これが要る作業は依頼せず、ほかに進められる作業があれば進めてください。`;
    }
    case "report_cancellation": {
      if (!cancelling) throw new ToolError("中止されていないプロジェクトでは使えません");
      const record = text(input.record, "record（中止時点の実績書）");
      const doc = finishCancelled(ctx, r.id, caller.employeeId, record);
      return `中止時点の実績書（第${doc?.version ?? 1}版）を資料室に保存し、プロジェクトを中止しました。今回の作業はここで終えてください。`;
    }

    case "report_blocker": {
      if (!caller.taskId) throw new ToolError("報告する作業がありません");
      const task = one<{ id: string; status: string; step_id: string }>(
        ctx.db,
        "SELECT id, status, step_id FROM tasks WHERE id = ?",
        caller.taskId,
      );
      if (task?.status !== "running") throw new ToolError("この作業はすでに報告済みか、取り消されています");
      const options = Array.isArray(input.options)
        ? input.options.filter((o): o is string => typeof o === "string" && o.trim() !== "")
        : [];
      requireAll([
        [input.reason, "reason（理由）"],
        [input.impact, "impact（影響）"],
        [options.length ? "x" : "", "options（選択肢）"],
      ]);
      const blocker = `理由：${text(input.reason, "reason（理由）")}\n影響：${text(input.impact, "impact（影響）")}\n選択肢：\n${options.map((o, i) => `${i + 1}. ${o.trim()}`).join("\n")}`;
      run(
        ctx.db,
        "UPDATE tasks SET status = 'failed', blocker = ?, report = ?, updated_at = ? WHERE id = ?",
        blocker,
        blocker,
        now(),
        task.id,
      );
      const step = one<{ seq: number; title: string }>(
        ctx.db,
        "SELECT seq, title FROM plan_steps WHERE id = ?",
        task.step_id,
      );
      const managerId = one<{ manager_id: string }>(
        ctx.db,
        "SELECT manager_id FROM departments WHERE id = ?",
        r.department_id,
      )?.manager_id;
      const managerHandle = managerId ? employeeById(ctx.db, managerId)?.handle : undefined;
      say("report", `@${managerHandle} ステップ${step?.seq}「${step?.title}」を進められません。\n${blocker}`, {
        taskId: task.id,
        mentions: managerId ? [managerId] : [],
      });
      addManagerEvent(
        ctx,
        r.id,
        "task_blocked",
        `@${me?.handle} からステップ${step?.seq}「${step?.title}」の手詰まりの報告が届きました。\n${blocker}\n選択肢を判断し、条件や資料を足して request_work で依頼し直す、submit_plan で計画を変える、CEOの判断が要るなら message_ceo（question）で選択肢と影響を添えて相談する、のいずれかで対応してください。`,
      );
      ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
      return "部長に手詰まりを報告しました。作業はここで終えてください。";
    }

    case "submit_report": {
      if (!caller.taskId) throw new ToolError("報告する作業がありません");
      const task = one<{ id: string; status: string; step_id: string }>(
        ctx.db,
        "SELECT id, status, step_id FROM tasks WHERE id = ?",
        caller.taskId,
      );
      if (task?.status !== "running") throw new ToolError("この作業はすでに報告済みか、取り消されています");
      const rawSummary = text(input.summary, "summary（報告の内容）");
      const files = Array.isArray(input.files) ? input.files.filter((f): f is string => typeof f === "string") : [];
      for (const f of files) workspaceFile(ctx, caller, r.id, f);
      const step = one<{ seq: number; title: string }>(
        ctx.db,
        "SELECT seq, title FROM plan_steps WHERE id = ?",
        task.step_id,
      );
      // 提出したファイルを資料室に版としてコピーする。作業フォルダを書き換えても提出済みの版は変わらない（Q020）
      // 同じ回でほかのステップが提出済みのファイルを直して出したときは、その資料の新しい版にする（レビューでの修正など）
      const submitted = files.map((f) => {
        const prior = one<{ title: string }>(
          ctx.db,
          `SELECT d.title FROM task_submissions s JOIN tasks t ON t.id = s.task_id JOIN documents d ON d.id = s.document_id
            WHERE t.run_id = ? AND s.file = ? AND d.trashed_at IS NULL
            ORDER BY s.created_at DESC LIMIT 1`,
          r.id,
          f,
        );
        const doc = saveDocument(ctx, {
          departmentId: r.department_id,
          runId: r.id,
          title: prior?.title ?? `${step?.title ?? "成果物"}（${f}）`,
          kind: "deliverable",
          authorId: caller.employeeId,
          file: workspaceFile(ctx, caller, r.id, f),
          path: f,
        });
        run(
          ctx.db,
          "INSERT OR REPLACE INTO task_submissions (task_id, document_id, version, file, created_at) VALUES (?, ?, ?, ?, ?)",
          task.id,
          doc.id,
          doc.version,
          f,
          now(),
        );
        return `${f}（資料室の第${doc.version}版）`;
      });
      const summary = dropEcho(rawSummary, [
        `ステップ${step?.seq}「${step?.title}」の報告です。`,
        `ステップ${step?.seq}「${step?.title}」の結果です。`,
      ]);
      const report = [summary, submitted.length ? `成果物：${submitted.join("、")}` : ""].filter(Boolean).join("\n");
      run(
        ctx.db,
        "UPDATE tasks SET status = 'reported', report = ?, updated_at = ? WHERE id = ?",
        report,
        now(),
        task.id,
      );
      const manager = one<{ manager_id: string }>(
        ctx.db,
        "SELECT manager_id FROM departments WHERE id = ?",
        r.department_id,
      );
      const managerHandle = manager ? employeeById(ctx.db, manager.manager_id)?.handle : undefined;
      say("report", headed(`@${managerHandle} ステップ${step?.seq}「${step?.title}」の報告です。`, report), {
        taskId: task.id,
      });
      addManagerEvent(
        ctx,
        r.id,
        "task_reported",
        `@${me?.handle} からステップ${step?.seq}「${step?.title}」の報告が届きました。\n${report}\n成果物を読んで確認し、review_work で受理するか差し戻してください。`,
        task.id,
      );
      ctx.bus.emit({ topic: "projects", projectId: r.project_id }, { topic: "org" });
      return "部長に報告しました。作業はここで終えてください。";
    }
  }
  throw new ToolError(`不明な道具：${name}`);
}

export { employeeByHandle };
