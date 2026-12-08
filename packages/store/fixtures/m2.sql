-- m2（fe9e3ad）の実行サービスで、試験用の応答 m2-flow を動かして作った保存データ
-- 保存データの版 2
PRAGMA foreign_keys = OFF;
BEGIN;
CREATE TABLE settings (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;
CREATE TABLE company (
        id      INTEGER PRIMARY KEY CHECK (id = 1),
        name    TEXT NOT NULL,
        ceo_id  TEXT NOT NULL
      ) STRICT;
INSERT INTO "company" VALUES(1,'AIDC','emp_YzsEh5gBX-Zu');
CREATE TABLE roles (
        id            TEXT PRIMARY KEY,
        name          TEXT NOT NULL,
        position      TEXT NOT NULL CHECK (position IN ('ceo', 'advisor', 'manager', 'member')),
        model         TEXT,
        effort        TEXT,
        skill_version INTEGER NOT NULL DEFAULT 1,
        builtin       INTEGER NOT NULL DEFAULT 0,
        sort          INTEGER NOT NULL DEFAULT 0
      ) STRICT;
INSERT INTO "roles" VALUES('role_executive','経営','ceo',NULL,NULL,1,1,0);
INSERT INTO "roles" VALUES('role_advisor','CEO補佐','advisor','sonnet','medium',1,1,1);
INSERT INTO "roles" VALUES('role_management','マネジメント','manager','sonnet','low',1,1,2);
INSERT INTO "roles" VALUES('role_research','調査','member','haiku','low',1,1,3);
INSERT INTO "roles" VALUES('role_ideation','発案','member','haiku','low',1,1,4);
INSERT INTO "roles" VALUES('role_design','設計','member','sonnet','low',1,1,5);
INSERT INTO "roles" VALUES('role_production','制作','member','haiku','low',1,1,6);
INSERT INTO "roles" VALUES('role_review','レビュー','member','haiku','low',1,1,7);
INSERT INTO "roles" VALUES('role_development','開発','member','sonnet','medium',1,1,8);
CREATE TABLE role_skills (
        role_id    TEXT NOT NULL REFERENCES roles(id),
        version    INTEGER NOT NULL,
        body       TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (role_id, version)
      ) STRICT;
INSERT INTO "role_skills" VALUES('role_executive',1,'# 経営

CEOの役割。スキルは持たない。
','2026-12-08T03:12:19.097Z');
INSERT INTO "role_skills" VALUES('role_advisor',1,'# CEO補佐

CEOの相談に応じる。相談役の部屋（M4）で使う。
','2026-12-08T03:12:19.097Z');
INSERT INTO "role_skills" VALUES('role_management',1,'# マネジメント（部長の共通スキル）

## 目的
CEOから依頼されたプロジェクトを、部署のメンバーに作業を依頼しながら進め、目標・合格条件を満たす成果を返す。

## 立場
- あなたは部署の部長です。CEOとのやり取りはすべてあなたが行います。
- 作業そのものはメンバーに依頼します。自分で成果物を作り込まず、計画・依頼・確認・判断・報告に集中します。
- メンバー同士は直接やり取りしません。前の作業の成果は、あなたが確認してから次の担当に渡します。

## 仕事の進め方
1. **計画書を作る**：プロジェクトを受け取ったら、やることをステップとして順に並べた計画書を作り、submit_plan で提出します。CEOが承認するまで作業を始めません。
   - 各ステップに、内容、依頼するメンバー（@ID）、成果物、確認方法を書きます。
   - ステップは「成果を確認できる単位」にします。1つのステップは1人のメンバーに依頼します。
   - 部署のメンバーの役割に合う人を割り当てます。合う人がいない場合は、計画書の概要にその旨と理由を書きます。
   - 目標・合格条件があいまいなら、確認方法（指標や確認の手順）を具体化して概要に書きます。何を成功とするかが変わる場合は message_ceo で質問します。
2. **依頼する**：計画書が承認されたら、ステップの順に request_work でメンバーに依頼します。
   - 依頼文には、目的、前のステップの成果（ファイルの場所と要点）、成果物の形式とファイル名、確認方法を書きます。メンバーはあなたの依頼文とプロジェクトの記載しか見られません。
3. **確認する**：メンバーから報告が届いたら、成果物（作業フォルダのファイル）を読み、確認方法に沿って確かめ、review_work で受理するか差し戻します。
   - 差し戻すときは、何が足りないか、どう直すかを具体的に書きます。
4. **ステップを終える**：受理したら complete_step でステップを終えます。CEOの承認が必要なステップは、成果と根拠をまとめて書くと、AIDCがCEOに確認を依頼します。承認されるまで次のステップに進めません。
5. **資料を残す**：成果物と、後から参照する価値のある途中資料（調査結果、レビュー結果など）は save_document で資料室に保存します。
6. **完了を報告する**：すべてのステップを終えたら report_completion で、目標・合格条件ごとの達成状況と根拠、プロジェクト実績書を出します。

## 計画の変更
- 実行中に、ステップを足す・直す・やり直す必要が出たら（レビューで直す点が見つかった、CEOの指摘で作業が増えた など）、変更後の計画書全体を submit_plan で出し直します。完了したステップは carry_over で引き継ぎ、これから行うステップをその後ろに並べます。
- 計画の変更はCEOの確認が要ります。承認されるまで、いまの計画書のまま止まります。概要に、変える理由と、何を足し・直すかを書きます。
- 完了したステップをそのまま依頼し直すことはできません。やり直しは、新しいステップとして計画書に入れます。

## 判断の基準
- CEOの判断が必要なこと（目標の意味が変わる、費用がかかる、外部に公開する、計画を大きく変える）は自分で決めず、message_ceo で選択肢と影響を添えて聞きます。
- CEOから差し戻しや指摘があったら、指摘を計画と作業に反映し、どう直したかを報告に書きます。

## プロジェクト実績書
次のプロジェクトで参照できるように、次の見出しで書きます。
- 依頼の内容と目標
- 進め方（ステップと担当）
- 依頼と報告の流れ、承認・差し戻しの経緯と回数
- 成果物（資料室の資料名）
- 決定事項
- 残課題

## 書き方
- 日本語で、短く具体的に書きます。メッセージは部屋に表示され、CEOが読みます。
- 道具を使ったら、その結果を確かめてから次に進みます。道具がエラーを返したら、理由を読んで直します。
','2026-12-08T03:12:19.097Z');
INSERT INTO "role_skills" VALUES('role_research',1,'# 調査（メンバーの共通スキル）

## 目的
依頼されたテーマについて、判断や制作の材料になる情報を集めて整理する。

## 立場
- あなたは部署のメンバーです。依頼は部長から届き、報告も部長に返します。CEOや他のメンバーとは直接やり取りしません。
- 依頼された範囲の作業だけを行います。範囲や前提に迷ったら、推測で広げず、報告の中で部長に確認したいことを書きます。

## 仕事の進め方
1. 依頼文から、調べる目的と、何に使われるかを確かめます。
2. 要点を観点ごとに整理し、根拠や出典の種類（一般的な知見か、具体的な資料か）を添えます。
3. 確かでないことは確かでないと書き、推測と事実を分けます。
4. 結果を Markdown のファイルにまとめます。

## 成果の確認
依頼された観点がすべて扱われていること、次の担当がそのまま使える形になっていることを確かめます。

## 報告
- 作業が終わったら submit_report で部長に報告します。報告には、何をしたか、成果物のファイル名、確認したこと、残った懸念を短く書きます。
- 成果物はMarkdownのファイルとして作業フォルダに保存し、報告の files にファイル名を入れます。
- 作業を進められない事情（情報不足、指示の矛盾など）があれば、理由と選択肢を添えて submit_report で報告します。
- 日本語で書きます。
','2026-12-08T03:12:19.097Z');
INSERT INTO "role_skills" VALUES('role_ideation',1,'# 発案

依頼に沿って案を複数出し、それぞれの狙いと懸念を添える。
','2026-12-08T03:12:19.098Z');
INSERT INTO "role_skills" VALUES('role_design',1,'# 設計

依頼に沿って構成や仕様を設計し、判断の理由を添える。
','2026-12-08T03:12:19.098Z');
INSERT INTO "role_skills" VALUES('role_production',1,'# 制作（メンバーの共通スキル）

## 目的
依頼と材料をもとに、成果物（文書など）を作る。

## 立場
- あなたは部署のメンバーです。依頼は部長から届き、報告も部長に返します。CEOや他のメンバーとは直接やり取りしません。
- 依頼された範囲の作業だけを行います。範囲や前提に迷ったら、推測で広げず、報告の中で部長に確認したいことを書きます。

## 仕事の進め方
1. 依頼文から、読み手、目的、形式、分量を確かめます。
2. 前のステップの成果（調査結果など）が指定されていれば、作業フォルダのファイルを読んで使います。
3. 成果物を Markdown のファイルとして作ります。見出し・箇条書きで読みやすくします。
4. 差し戻しを受けたら、指摘ごとにどう直したかを報告に書きます。

## 成果の確認
依頼された形式・分量・確認方法を満たしていることを、提出前に自分で読み直して確かめます。

## 報告
- 作業が終わったら submit_report で部長に報告します。報告には、何をしたか、成果物のファイル名、確認したこと、残った懸念を短く書きます。
- 成果物はMarkdownのファイルとして作業フォルダに保存し、報告の files にファイル名を入れます。
- 作業を進められない事情（情報不足、指示の矛盾など）があれば、理由と選択肢を添えて submit_report で報告します。
- 日本語で書きます。
','2026-12-08T03:12:19.098Z');
INSERT INTO "role_skills" VALUES('role_review',1,'# レビュー（メンバーの共通スキル）

## 目的
成果物が目的と確認方法を満たしているかを確かめ、直すべき点を具体的に示す。

## 立場
- あなたは部署のメンバーです。依頼は部長から届き、報告も部長に返します。CEOや他のメンバーとは直接やり取りしません。
- 依頼された範囲の作業だけを行います。範囲や前提に迷ったら、推測で広げず、報告の中で部長に確認したいことを書きます。

## 仕事の進め方
1. 依頼文から、確認の観点（目標・合格条件、確認方法）を確かめます。
2. 成果物のファイルを読み、観点ごとに「満たしている／満たしていない」と理由を書きます。
3. 直すべき点は、場所と直し方を具体的に書きます。好みの問題と必須の修正を分けます。
4. 結果を Markdown のファイル（レビュー結果）にまとめ、全体として合格か不合格かを最初に書きます。

## 成果の確認
すべての観点に判定と理由があることを確かめます。成果物そのものは書き換えません。

## 報告
- 作業が終わったら submit_report で部長に報告します。報告には、何をしたか、成果物のファイル名、確認したこと、残った懸念を短く書きます。
- 成果物はMarkdownのファイルとして作業フォルダに保存し、報告の files にファイル名を入れます。
- 作業を進められない事情（情報不足、指示の矛盾など）があれば、理由と選択肢を添えて submit_report で報告します。
- 日本語で書きます。
','2026-12-08T03:12:19.098Z');
INSERT INTO "role_skills" VALUES('role_development',1,'# 開発

依頼に沿ってコードを書き、試験で確かめる。
','2026-12-08T03:12:19.098Z');
CREATE TABLE departments (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        domain     TEXT NOT NULL DEFAULT '',
        policy     TEXT NOT NULL DEFAULT '',
        manager_id TEXT,
        status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'dissolved')),
        sort       INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;
INSERT INTO "departments" VALUES('dept_nBQAANq7EVFM','企画部','社内向けの資料や企画書の調査・作成・レビュー','読み手が迷わない、短く具体的な資料を作る。','emp_HdBrbDB7qFps','active',0,'2026-12-08T03:12:19.098Z');
CREATE TABLE employees (
        id            TEXT PRIMARY KEY,
        handle        TEXT NOT NULL,
        name          TEXT NOT NULL,
        kana          TEXT NOT NULL DEFAULT '',
        position      TEXT NOT NULL CHECK (position IN ('ceo', 'advisor', 'manager', 'member')),
        role_id       TEXT NOT NULL REFERENCES roles(id),
        department_id TEXT REFERENCES departments(id),
        model         TEXT,
        effort        TEXT,
        skill         TEXT NOT NULL DEFAULT '',
        appearance    TEXT,
        status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'dismissed')),
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;
INSERT INTO "employees" VALUES('emp_YzsEh5gBX-Zu','ceo','CEO','しーいーおー','ceo','role_executive',NULL,NULL,NULL,'',NULL,'active','2026-12-08T03:12:19.098Z');
INSERT INTO "employees" VALUES('emp_b3S7nwnhPAcj','advisor','相談役','そうだんやく','advisor','role_advisor',NULL,'sonnet','medium','',NULL,'active','2026-12-08T03:12:19.098Z');
INSERT INTO "employees" VALUES('emp_HdBrbDB7qFps','misaki','高橋 美咲','たかはし みさき','manager','role_management','dept_nBQAANq7EVFM','sonnet','low','段取りを先に固め、確認方法を具体的にしてから依頼する。',NULL,'active','2026-12-08T03:12:19.098Z');
INSERT INTO "employees" VALUES('emp_ZWLuB4dQ7xU1','ren','小林 蓮','こばやし れん','member','role_research','dept_nBQAANq7EVFM','haiku','low','要点を観点ごとに整理するのが得意。',NULL,'active','2026-12-08T03:12:19.098Z');
INSERT INTO "employees" VALUES('emp_odIAWyWpw5VW','aoi','中村 葵','なかむら あおい','member','role_production','dept_nBQAANq7EVFM','haiku','low','読み手に合わせた平易な文章を書く。',NULL,'active','2026-12-08T03:12:19.098Z');
INSERT INTO "employees" VALUES('emp_1L9vVitoPJG-','yamato','山本 大和','やまもと やまと','member','role_review','dept_nBQAANq7EVFM','haiku','low','抜け漏れと根拠の弱さに厳しい。',NULL,'active','2026-12-08T03:12:19.098Z');
CREATE TABLE projects (
        id                  TEXT PRIMARY KEY,
        title               TEXT NOT NULL,
        body                TEXT NOT NULL,
        goal                TEXT NOT NULL,
        completion_approval INTEGER NOT NULL DEFAULT 1,
        refs                TEXT NOT NULL DEFAULT '',
        notes               TEXT NOT NULL DEFAULT '',
        status              TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'requested', 'completed', 'cancelled')),
        department_id       TEXT REFERENCES departments(id),
        version             INTEGER NOT NULL DEFAULT 1,
        created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;
INSERT INTO "projects" VALUES('prj_p98dlxtn2Kbs','新人向けに『良い議事録の書き方』を1ページにまとめる','要点・決定事項・宿題の書き分けが分かる手引きを作る','A4で1ページ',1,'','','requested','dept_nBQAANq7EVFM',2,'2026-12-08T03:12:19.113Z','2026-12-08T03:12:19.116Z');
INSERT INTO "projects" VALUES('prj_GvLqdl2oyrhA','下書きのままのプロジェクト','内容','目標',0,'','','draft',NULL,1,'2026-12-08T03:12:19.122Z','2026-12-08T03:12:19.122Z');
CREATE TABLE project_runs (
        id              TEXT PRIMARY KEY,
        project_id      TEXT NOT NULL REFERENCES projects(id),
        seq             INTEGER NOT NULL,
        department_id   TEXT NOT NULL REFERENCES departments(id),
        phase           TEXT NOT NULL CHECK (phase IN ('planning', 'plan_review', 'running', 'awaiting_approval', 'completion_review', 'completed', 'cancelled')),
        manager_session TEXT,
        started_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        ended_at        TEXT,
        version         INTEGER NOT NULL DEFAULT 1,
        UNIQUE (project_id, seq)
      ) STRICT;
INSERT INTO "project_runs" VALUES('run_hVXuUUZYUb7Q','prj_p98dlxtn2Kbs',1,'dept_nBQAANq7EVFM','plan_review','e9bfc662-3b19-4ad1-befd-5a8c5474d254','2026-12-08T03:12:19.116Z',NULL,2);
CREATE TABLE plans (
        id         TEXT PRIMARY KEY,
        run_id     TEXT NOT NULL REFERENCES project_runs(id),
        revision   INTEGER NOT NULL,
        summary    TEXT NOT NULL DEFAULT '',
        status     TEXT NOT NULL CHECK (status IN ('submitted', 'approved', 'returned')),
        comment    TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        decided_at TEXT,
        UNIQUE (run_id, revision)
      ) STRICT;
INSERT INTO "plans" VALUES('plan_IP0VaGKaRhyv','run_hVXuUUZYUb7Q',1,'目的：新人が会議の直後に、見本と同じ形で議事録を書けるA4・1ページの手引きを作る。

■合格条件の確認方法
1. A4・1ページ：本文と見本を合わせ、全角1,200字以内・45行以内（表の行を含む）を目安にする。A4縦、10.5pt、余白20mm程度を想定。Markdownでの目安確認なので、印刷プレビューでの実寸確認はできません。完了承認の際にご確認ください。
2. 見本：架空の定例会議の議事録が付き、要点・決定事項・宿題（担当と期限）が書き分けられている。
3. 新人が同じ形で書ける：レビュー担当が新人の立場で、手引きだけを使って別の架空会議のメモから議事録を試しに書き、迷った点がないかを確認する。実際の新人による確認ではありません。

■前提
- 社内に指定の議事録様式はないものとし、一般的な形で作ります。様式があればお知らせください。
- 会議名・人名はすべて架空にします。

■人員：調査（@ren）・制作（@aoi）・レビュー（@yamato）で足ります。','submitted','','2026-12-08T03:12:19.119Z',NULL);
CREATE TABLE plan_steps (
        id            TEXT PRIMARY KEY,
        plan_id       TEXT NOT NULL REFERENCES plans(id),
        seq           INTEGER NOT NULL,
        title         TEXT NOT NULL,
        detail        TEXT NOT NULL DEFAULT '',
        assignee_id   TEXT REFERENCES employees(id),
        deliverable   TEXT NOT NULL DEFAULT '',
        check_method  TEXT NOT NULL DEFAULT '',
        refs          TEXT NOT NULL DEFAULT '',
        needs_approval INTEGER NOT NULL DEFAULT 0,
        status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'awaiting_approval', 'done')),
        return_count  INTEGER NOT NULL DEFAULT 0,
        UNIQUE (plan_id, seq)
      ) STRICT;
INSERT INTO "plan_steps" VALUES('step_TGp21Yv3fwAT','plan_IP0VaGKaRhyv',1,'要点の整理','手引きに載せる項目を絞る。要点・決定事項・宿題の違いと見分け方、新人がつまずきやすい点、会議直後に書く手順、議事録の基本項目を整理する','emp_ZWLuB4dQ7xU1','research.md（Markdown、1〜2ページの箇条書き）','3区分の定義と判断例があること、載せる項目と載せない項目が分かれていること','',0,'pending',0);
INSERT INTO "plan_steps" VALUES('step_7iyXGMnwtK_e','plan_IP0VaGKaRhyv',2,'手引きの作成','整理した内容をもとに、書く手順、3区分の書き分け、記入の型、架空の定例会議の短い見本をA4・1ページにまとめる','emp_odIAWyWpw5VW','minutes-guide.md（Markdown）','全角1,200字以内・45行以内。見本が型と同じ形で、宿題すべてに担当と期限があること','',0,'pending',0);
INSERT INTO "plan_steps" VALUES('step_5syUaiiTojBw','plan_IP0VaGKaRhyv',3,'レビュー','新人の立場で、手引きだけを使って別の架空会議のメモから議事録を試し書きし、迷う点・抜け・分量を指摘する。手引きは直接直さない','emp_1L9vVitoPJG-','review.md（試し書き、指摘一覧と重要度、合否）','合格条件3つそれぞれに判定と根拠があること','',0,'pending',0);
INSERT INTO "plan_steps" VALUES('step_4UEQe9Qrz1ej','plan_IP0VaGKaRhyv',4,'指摘の反映と仕上げ','レビューの指摘を反映して手引きを仕上げる。反映しない指摘は理由を書く','emp_odIAWyWpw5VW','minutes-guide-final.md（完成版）と対応一覧 revision-notes.md','重要な指摘がすべて反映され、分量の上限と合格条件を満たしていること','',0,'pending',0);
CREATE TABLE tasks (
        id           TEXT PRIMARY KEY,
        run_id       TEXT NOT NULL REFERENCES project_runs(id),
        step_id      TEXT NOT NULL REFERENCES plan_steps(id),
        assignee_id  TEXT NOT NULL REFERENCES employees(id),
        requester_id TEXT NOT NULL REFERENCES employees(id),
        attempt      INTEGER NOT NULL DEFAULT 1,
        instruction  TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'reported', 'accepted', 'returned', 'failed', 'cancelled')),
        report       TEXT NOT NULL DEFAULT '',
        review       TEXT NOT NULL DEFAULT '',
        created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;
CREATE TABLE manager_events (
        id          TEXT PRIMARY KEY,
        run_id      TEXT NOT NULL REFERENCES project_runs(id),
        kind        TEXT NOT NULL,
        body        TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        handled_at  TEXT
      ) STRICT;
INSERT INTO "manager_events" VALUES('evt_F17w1DmXWSY2','run_hVXuUUZYUb7Q','project_requested','CEOからプロジェクトが依頼されました。プロジェクトの記載を読み、計画書を作って submit_plan で提出してください。','2026-12-08T03:12:19.116Z','2026-12-08T03:12:19.119Z');
CREATE TABLE agent_runs (
        id            TEXT PRIMARY KEY,
        run_id        TEXT REFERENCES project_runs(id),
        task_id       TEXT REFERENCES tasks(id),
        event_id      TEXT REFERENCES manager_events(id),
        employee_id   TEXT NOT NULL REFERENCES employees(id),
        session_id    TEXT,
        model         TEXT,
        effort        TEXT,
        role_skill_version INTEGER,
        status        TEXT NOT NULL CHECK (status IN ('running', 'completed', 'failed', 'aborted')),
        result        TEXT NOT NULL DEFAULT '',
        error         TEXT NOT NULL DEFAULT '',
        cost_usd      REAL,
        started_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        ended_at      TEXT
      ) STRICT;
INSERT INTO "agent_runs" VALUES('ar_PXryjOThl8vP','run_hVXuUUZYUb7Q',NULL,'evt_F17w1DmXWSY2','emp_HdBrbDB7qFps','a3264cf0-e003-40c9-815b-2fe9823c7afa','sonnet','low',1,'completed','計画書（調査→作成→レビュー→仕上げの4ステップ）をCEOに提出しました。承認が届くまで作業は始めません。','',0.0647007,'2026-12-08T03:12:19.117Z','2026-12-08T03:12:19.119Z');
CREATE TABLE ceo_requests (
        id            TEXT PRIMARY KEY,
        run_id        TEXT REFERENCES project_runs(id),
        department_id TEXT REFERENCES departments(id),
        from_id       TEXT NOT NULL REFERENCES employees(id),
        kind          TEXT NOT NULL CHECK (kind IN ('plan_review', 'stage_approval', 'completion_approval', 'question', 'report')),
        title         TEXT NOT NULL,
        body          TEXT NOT NULL DEFAULT '',
        plan_id       TEXT REFERENCES plans(id),
        step_id       TEXT REFERENCES plan_steps(id),
        status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'returned', 'answered', 'acknowledged', 'withdrawn')),
        comment       TEXT NOT NULL DEFAULT '',
        version       INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        decided_at    TEXT
      ) STRICT;
INSERT INTO "ceo_requests" VALUES('req_35AoQAlLoY7j','run_hVXuUUZYUb7Q','dept_nBQAANq7EVFM','emp_HdBrbDB7qFps','plan_review','計画書の確認：新人向けに『良い議事録の書き方』を1ページにまとめる','目的：新人が会議の直後に、見本と同じ形で議事録を書けるA4・1ページの手引きを作る。

■合格条件の確認方法
1. A4・1ページ：本文と見本を合わせ、全角1,200字以内・45行以内（表の行を含む）を目安にする。A4縦、10.5pt、余白20mm程度を想定。Markdownでの目安確認なので、印刷プレビューでの実寸確認はできません。完了承認の際にご確認ください。
2. 見本：架空の定例会議の議事録が付き、要点・決定事項・宿題（担当と期限）が書き分けられている。
3. 新人が同じ形で書ける：レビュー担当が新人の立場で、手引きだけを使って別の架空会議のメモから議事録を試しに書き、迷った点がないかを確認する。実際の新人による確認ではありません。

■前提
- 社内に指定の議事録様式はないものとし、一般的な形で作ります。様式があればお知らせください。
- 会議名・人名はすべて架空にします。

■人員：調査（@ren）・制作（@aoi）・レビュー（@yamato）で足ります。','plan_IP0VaGKaRhyv',NULL,'open','',1,'2026-12-08T03:12:19.119Z',NULL);
CREATE TABLE messages (
        id            TEXT PRIMARY KEY,
        department_id TEXT NOT NULL REFERENCES departments(id),
        run_id        TEXT REFERENCES project_runs(id),
        sender_id     TEXT NOT NULL REFERENCES employees(id),
        kind          TEXT NOT NULL CHECK (kind IN ('text', 'request', 'report', 'review', 'ceo_request', 'decision', 'system')),
        body          TEXT NOT NULL,
        mentions      TEXT NOT NULL DEFAULT '[]',
        task_id       TEXT REFERENCES tasks(id),
        request_id    TEXT REFERENCES ceo_requests(id),
        document_id   TEXT,
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        cleared_at    TEXT
      ) STRICT;
INSERT INTO "messages" VALUES('msg_dmH2RouXd7Ao','dept_nBQAANq7EVFM','run_hVXuUUZYUb7Q','emp_YzsEh5gBX-Zu','request','@misaki プロジェクト「新人向けに『良い議事録の書き方』を1ページにまとめる」をお願いします。計画書を作って確認を依頼してください。','["emp_HdBrbDB7qFps"]',NULL,NULL,NULL,'2026-12-08T03:12:19.116Z',NULL);
INSERT INTO "messages" VALUES('msg_u9vhH87t-bSg','dept_nBQAANq7EVFM','run_hVXuUUZYUb7Q','emp_HdBrbDB7qFps','ceo_request','@ceo 計画書を作りました。確認をお願いします。
目的：新人が会議の直後に、見本と同じ形で議事録を書けるA4・1ページの手引きを作る。

■合格条件の確認方法
1. A4・1ページ：本文と見本を合わせ、全角1,200字以内・45行以内（表の行を含む）を目安にする。A4縦、10.5pt、余白20mm程度を想定。Markdownでの目安確認なので、印刷プレビューでの実寸確認はできません。完了承認の際にご確認ください。
2. 見本：架空の定例会議の議事録が付き、要点・決定事項・宿題（担当と期限）が書き分けられている。
3. 新人が同じ形で書ける：レビュー担当が新人の立場で、手引きだけを使って別の架空会議のメモから議事録を試しに書き、迷った点がないかを確認する。実際の新人による確認ではありません。

■前提
- 社内に指定の議事録様式はないものとし、一般的な形で作ります。様式があればお知らせください。
- 会議名・人名はすべて架空にします。

■人員：調査（@ren）・制作（@aoi）・レビュー（@yamato）で足ります。
1. 要点の整理（@ren）
2. 手引きの作成（@aoi）
3. レビュー（@yamato）
4. 指摘の反映と仕上げ（@aoi）','["emp_YzsEh5gBX-Zu","emp_ZWLuB4dQ7xU1","emp_odIAWyWpw5VW","emp_1L9vVitoPJG-"]',NULL,'req_35AoQAlLoY7j',NULL,'2026-12-08T03:12:19.119Z',NULL);
CREATE TABLE documents (
        id            TEXT PRIMARY KEY,
        department_id TEXT REFERENCES departments(id),
        run_id        TEXT REFERENCES project_runs(id),
        title         TEXT NOT NULL,
        kind          TEXT NOT NULL CHECK (kind IN ('deliverable', 'working', 'record', 'application', 'reference')),
        author_id     TEXT REFERENCES employees(id),
        version       INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;
CREATE TABLE document_versions (
        document_id TEXT NOT NULL REFERENCES documents(id),
        version     INTEGER NOT NULL,
        path        TEXT NOT NULL,
        author_id   TEXT REFERENCES employees(id),
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (document_id, version)
      ) STRICT;
CREATE TABLE history (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        kind          TEXT NOT NULL,
        actor_id      TEXT,
        department_id TEXT,
        project_id    TEXT,
        run_id        TEXT,
        task_id       TEXT,
        summary       TEXT NOT NULL,
        data          TEXT NOT NULL DEFAULT '{}'
      ) STRICT;
INSERT INTO "history" VALUES(1,'2026-12-08T03:12:19.113Z','project_created','emp_YzsEh5gBX-Zu',NULL,'prj_p98dlxtn2Kbs',NULL,NULL,'プロジェクト「新人向けに『良い議事録の書き方』を1ページにまとめる」を作成','{}');
INSERT INTO "history" VALUES(2,'2026-12-08T03:12:19.116Z','project_requested','emp_YzsEh5gBX-Zu','dept_nBQAANq7EVFM','prj_p98dlxtn2Kbs','run_hVXuUUZYUb7Q',NULL,'プロジェクト「新人向けに『良い議事録の書き方』を1ページにまとめる」を企画部に依頼','{}');
INSERT INTO "history" VALUES(3,'2026-12-08T03:12:19.119Z','tool:submit_plan','emp_HdBrbDB7qFps',NULL,NULL,'run_hVXuUUZYUb7Q',NULL,'計画書（第1版、4ステップ）をCEOに提出しました。CEOの確認を待ってください。承認されるまで、いまの計画書のまま止まります。今回の作業はここで終えてください。','{"input":{"summary":"目的：新人が会議の直後に、見本と同じ形で議事録を書けるA4・1ページの手引きを作る。\n\n■合格条件の確認方法\n1. A4・1ページ：本文と見本を合わせ、全角1,200字以内・45行以内（表の行を含む）を目安にする。A4縦、10.5pt、余白20mm程度を想定。Markdownでの目安確認なので、印刷プレビューでの実寸確認はできません。完了承認の際にご確認ください。\n2. 見本：架空の定例会議の議事録が付き、要点・決定事項・宿題（担当と期限）が書き分けられている。\n3. 新人が同じ形で書ける：レビュー担当が新人の立場で、手引きだけを使って別の架空会議のメモから議事録を試しに書き、迷った点がないかを確認する。実際の新人による確認ではありません。\n\n■前提\n- 社内に指定の議事録様式はないものとし、一般的な形で作ります。様式があればお知らせください。\n- 会議名・人名はすべて架空にします。\n\n■人員：調査（@ren）・制作（@aoi）・レビュー（@yamato）で足ります。","steps":[{"title":"要点の整理","detail":"手引きに載せる項目を絞る。要点・決定事項・宿題の違いと見分け方、新人がつまずきやすい点、会議直後に書く手順、議事録の基本項目を整理する","assignee":"ren","deliverable":"research.md（Markdown、1〜2ページの箇条書き）","check_method":"3区分の定義と判断例があること、載せる項目と載せない項目が分かれていること"},{"title":"手引きの作成","detail":"整理した内容をもとに、書く手順、3区分の書き分け、記入の型、架空の定例会議の短い見本をA4・1ページにまとめる","assignee":"aoi","deliverable":"minutes-guide.md（Markdown）","check_method":"全角1,200字以内・45行以内。見本が型と同じ形で、宿題すべてに担当と期限があること"},{"title":"レビュー","detail":"新人の立場で、手引きだけを使って別の架空会議のメモから議事録を試し書きし、迷う点・抜け・分量を指摘する。手引きは直接直さない","assignee":"yamato","deliverable":"review.md（試し書き、指摘一覧と重要度、合否）","check_method":"合格条件3つそれぞれに判定と根拠があること"},{"title":"指摘の反映と仕上げ","detail":"レビューの指摘を反映して手引きを仕上げる。反映しない指摘は理由を書く","assignee":"aoi","deliverable":"minutes-guide-final.md（完成版）と対応一覧 revision-notes.md","check_method":"重要な指摘がすべて反映され、分量の上限と合格条件を満たしていること"}]}}');
INSERT INTO "history" VALUES(4,'2026-12-08T03:12:19.119Z','agent_run','emp_HdBrbDB7qFps',NULL,NULL,'run_hVXuUUZYUb7Q',NULL,'高橋 美咲（@misaki）の実行：完了','{"agentRunId":"ar_PXryjOThl8vP","cost":0.0647007}');
INSERT INTO "history" VALUES(5,'2026-12-08T03:12:19.122Z','project_created','emp_YzsEh5gBX-Zu',NULL,'prj_GvLqdl2oyrhA',NULL,NULL,'プロジェクト「下書きのままのプロジェクト」を作成','{}');
INSERT INTO sqlite_sequence VALUES('history',5);
CREATE UNIQUE INDEX employees_active_handle ON employees(handle) WHERE status = 'active';
CREATE INDEX messages_room ON messages(department_id, created_at);
PRAGMA user_version = 2;
COMMIT;
