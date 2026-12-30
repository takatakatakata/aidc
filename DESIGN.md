---
version: alpha
name: AIDC
description: AIの社員に仕事を任せる会社を、1人のCEOが見て決めるためのアプリ
colors:
  primary: "#1F6F5C"
  primary-hover: "#185A4B"
  on-primary: "#FFFFFF"
  selected: "#E7F0EC"
  background: "#F6F5F2"
  surface: "#FFFFFF"
  surface-sub: "#FAF9F6"
  hover: "#F1EFEA"
  border: "#E4E1DA"
  border-control: "#CFCAC0"
  text: "#23211D"
  text-body: "#5C574F"
  text-sub: "#6F6A61"
  error: "#9C4330"
typography:
  page-title: { fontFamily: "'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Noto Sans JP', system-ui, sans-serif", fontSize: 20px, fontWeight: 600, lineHeight: 1.6 }
  title: { fontFamily: "'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Noto Sans JP', system-ui, sans-serif", fontSize: 16px, fontWeight: 600, lineHeight: 1.6 }
  body: { fontFamily: "'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Noto Sans JP', system-ui, sans-serif", fontSize: 14px, fontWeight: 400, lineHeight: 1.6 }
  control: { fontFamily: "'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Noto Sans JP', system-ui, sans-serif", fontSize: 13px, fontWeight: 400, lineHeight: 1.6 }
  note: { fontFamily: "'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Noto Sans JP', system-ui, sans-serif", fontSize: 12px, fontWeight: 400, lineHeight: 1.6 }
rounded: { small: 4px, control: 6px, surface: 8px, full: 9999px }
spacing: { xs: 4px, sm: 8px, md: 16px, lg: 24px, xl: 32px }
components:
  button-primary: { backgroundColor: "{colors.primary}", textColor: "{colors.on-primary}", rounded: "{rounded.control}", height: 32px }
  button: { backgroundColor: "{colors.surface}", textColor: "{colors.text}", rounded: "{rounded.control}", height: 32px }
  sheet: { backgroundColor: "{colors.surface}", rounded: "{rounded.surface}" }
---

# AIDC のデザイン

要件は [要件定義書](docs/requirements/aidc-requirements.html) の Q132「画面の共通の決まり」、言葉は [用語表](docs/proposals/ui-glossary.md) が元になる。ここには、画面を作るときに使う値と部品をまとめる。食い違ったら、要件定義書に合わせてこの文書を直す。

## Overview

CEO（利用者は1人）が、PCで会社の様子を見て、計画と成果を承認する。外ではスマホとタブレットで確認する。らしさは、斜めから見たオフィスの絵、紙のような明るい地、緑1色の3つ。

## Colors

- 緑（primary）は、主な操作、選択中、CEOが見るもの・待っているものだけに使う。ほかの強調色を足さない。
- `error` は、削除・解雇・中止と、エラー、書き足りない理由に使う。
- 文字は3段階。`text` は中身、`text-body` は節の説明、`text-sub` は補助の文字と入力欄の例。
- `text-sub` の明るさの差：白地5.37:1、灰色の地4.93:1、選択中の地4.62:1。これより薄い文字を作らない。押せない部品は、色を変えず全体を薄くする。
- 地の色が黄色いのは、スマホの「PCに接続できません」の帯だけ。

## Typography

- 大きさは12・13・14・16・20pxだけ。スマホの下のタブと小さな印は11px。
- 例外：受信箱の件数（32px）、使用量の輪の中の数字、オフィスの絵の中。
- 太さは400と600の2つ。数字を縦に並べる所は、幅のそろう数字（`.num`）にする。

## Layout

- 面はオフィスの上に重ねる。幅は800px、表やタブのある画面は1000px。高さは画面の高さ−64pxまで。
- 題名、タブ、下の操作を固定し、内容だけを送る。タブのある画面は高さを一定（最大800px）にする。例外はプロジェクトの詳細で、タブは内容と一緒に送る（Q078）。
- 分類が6個以上の画面（設定、使い方）は、左に目次を置く。幅は240px（タブレットは200px）、1行36px。短い1語とアイコンだけにし、まとまりは線で区切る。件数や説明を並べない。スマホには置かず、一覧の画面から1つずつ開く。
- 部署や役割のように、データの一覧から1件を選ぶ画面も、左に同じ幅の一覧（`SideList`）を固定する。右端に人数だけを添える。
- 左に目次がある画面の下の操作は、右の内容の下だけに置く。
- 線は一番大きい見出し（`title`）の間だけに引く。その中の項目は16pxの字下げで区別する。
- 余白は4と8の倍数。項目の中は8px、項目の間は16px、節の間は24px。
- スマホ（幅744px未満）は、下に5つのタブを置き、ページ全体を送る。一覧は表にせず行にする。タブレットはPCと同じ構成。
- スマホの表示サイズは「標準」と「大きめ」（`html.large`）。標準の文字はPCと同じ段階を使い、行は最低48px、下のタブは49px、入力欄は40px、一覧の検索欄と絞り込みの選択欄は36px。大きめはひと回り大きくする。新しい部品は標準で作り、大きめで崩れないかを見る。
- スマホとタブレットで押せる範囲は44px以上（入力欄と絞り込みの選択欄は上の値）。ボタンの見た目の高さはPCと同じ32px（下に固定した主な操作は36px）にし、押せる範囲だけを `::after` で広げる。

## Elevation & Depth

面は線（`border-control`）で分ける。影は、重なる面の `0 2px 8px rgba(0,0,0,.08)` だけ。グラデーション、半透明、ガラス風は使わない。

## Shapes

4pxは小さな印と札、6pxは操作部品、8pxは面。丸はアバター、件数、スイッチ。スマホの下から出る面の上の角だけ16px。

## Icons

線のアイコンだけを使う。同じ一覧に並べるものは大きさをそろえ、線は大きさを変えても1.5pxのままにする（`vector-effect: non-scaling-stroke`）。画像の縮小表示のほかは、後ろに地の色を付けない。

## Motion & Micro-interaction

動くのはオフィスの社員だけ。画面の面や部品は動かさない。OSで動きを減らしているときは、社員も止める。

## Voice & Content Strategy

- 項目の説明は1文、40字まで。節の説明は2行まで。続きは補足（「i」の印）に入れる。
- 危険、費用と使用制限、元に戻せないこと、入力できる範囲、操作できない理由は、補足だけに置かず、いつも見せる。
- ボタンの語尾の「する」は省く。元に戻せない操作の最後のボタンだけ「削除する」のように書く。

## Components

コードは `apps/web/src/ui.tsx`、見た目は `apps/web/src/styles.css`（1か所）。

| 部品 | 使う所 |
|---|---|
| `Sheet` | すべての画面。`tabs` にタブ、`footer` に操作を渡すと固定される |
| `TabBar`・`TabPanel` | 内容を入れ替えるとき（資料室、スマホの人事）。5個まで |
| `SideNav` | 左の目次。`groups` のまとまりの間に線が入る |
| `SideList`・`SideItem`（`People.tsx`） | 左に固定するデータの一覧（部署、役割） |
| `MoreMenu` | ときどきしか使わない操作と、元に戻せない操作。今できないものは `block` に理由を渡す |
| `usePlainGuard`（`context.tsx`） | 下書きに残せない編集。保存しないまま離れるときに確かめる |
| `RadioList` | 設定で1つの値を選ぶとき。ふつうのラジオボタンを縦に並べ、説明は選択肢の下に1行。枠で囲まない |
| `OpenRow` | 長い一覧と、ときどきしか使わない操作。右の「開く」で、同じ場所に次の画面を出す。戻ると元の行に戻る |
| `.seg` | 一覧の絞り込み、表示の形 |
| `Field`（`Projects.tsx`） | 入力の1項目。`help` はいつも見せる説明、`more` は補足 |
| `SectionHead` | 節の見出し、説明、補足 |
| `WithMore` | 文の横に補足（16pxの「i」の印）を付けるとき |
| `Clamp` | 受信箱と部屋の長い依頼文。画面の中身（計画書など）は折りたたまず、タブで分ける |
| `Composer`（`Chat.tsx`） | Messageの入力欄。文に合わせて伸び、上の縁を引ける |
| `useNeedText` | 書き足りないだけのボタン。押すと足りない欄へ移し、理由を示す |
| `PhoneRow` | スマホの一覧の1行。左に絵、中に名前と補足、右に状態 |
| `Notice` | 失敗の知らせ |

主な操作（緑のボタン）は1つの画面に1つ。右端に置く。

## Iconography

`ui.tsx` の `Icon`（線、16px、太さ1.75）だけを使う。絵文字は使わない。

## Do's and Don'ts

- 画面に新しい色・大きさ・角を直接書かない。この文書と `styles.css` を先に変える。
- 承認や保存を、送らないと見えない所に置かない。
- スマホで、状態を横に送らないと見えない形にしない。
- 書き足りないだけのボタンを、押せなくしない。
- 同じ文を、すぐ近くや別の部品に書き写さない。
- 値のない項目に「—」や「なし」を並べない（スマホの一覧）。
- 補足に、読まないと困ることだけを書かない。
