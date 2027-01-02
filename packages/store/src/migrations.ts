// 保存データの移行。版は SQLite の PRAGMA user_version で管理する。
// 一度リリースした移行は書き換えず、変更は新しい版として末尾に追加する（要件定義書「更新時の互換性」）。

export interface Migration {
  version: number;
  description: string;
  sql: string;
  /**
   * 表を作り直す移行（CHECK の変更など）。SQLite の手順に従い、外部キーの確認を止めて適用し、
   * コミットの前に外部キーの整合を確かめる
   */
  rebuild?: boolean;
}

export const migrations: readonly Migration[] = [
  {
    version: 1,
    description: "設定の保存場所",
    sql: `
      CREATE TABLE settings (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;
    `,
  },
  {
    version: 2,
    description: "会社・組織・プロジェクト・計画書・作業・実行記録・メッセージ・CEOへの依頼・資料",
    // 社員・部署は変わらない内部の識別子（id）でひも付ける。@ID（handle）や名前は表示用で、変更できる。
    // 依頼や承認など、PCとスマホから同時に操作されうるものは version を持ち、古い状態への操作を断る。
    sql: `
      CREATE TABLE company (
        id      INTEGER PRIMARY KEY CHECK (id = 1),
        name    TEXT NOT NULL,
        ceo_id  TEXT NOT NULL
      ) STRICT;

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

      -- 役割の共通スキル（版ごと）。実行記録には使った版を残す
      CREATE TABLE role_skills (
        role_id    TEXT NOT NULL REFERENCES roles(id),
        version    INTEGER NOT NULL,
        body       TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (role_id, version)
      ) STRICT;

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
      -- @ID は在籍中の社員どうしで重複させない
      CREATE UNIQUE INDEX employees_active_handle ON employees(handle) WHERE status = 'active';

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

      -- プロジェクトの回。定期プロジェクト（M5）では回ごとに1行。通常のプロジェクトは1回だけ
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

      -- 部長からメンバーへの依頼（作業）。差し戻しは同じステップの次の依頼として attempt を増やす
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

      -- 部長に届ける出来事（依頼の受領、メンバーの報告、CEOの判断など）。部長は出来事ごとに短く動く
      CREATE TABLE manager_events (
        id          TEXT PRIMARY KEY,
        run_id      TEXT NOT NULL REFERENCES project_runs(id),
        kind        TEXT NOT NULL,
        body        TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        handled_at  TEXT
      ) STRICT;

      -- AIの実行の記録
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

      -- CEOへの依頼（受信箱）。計画の確認、承認段階、完了承認、質問、報告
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
      CREATE INDEX messages_room ON messages(department_id, created_at);

      -- 資料室の資料。本文のファイルはデータ領域の libraries/ に版ごとに置く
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

      -- 業務履歴（指示・報告・実行・承認・雇用）。検索の画面は M3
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
    `,
  },
  {
    version: 3,
    description: "停止と復旧：実行のプロセス、終わり方、再試行と確認待ち",
    sql: `
      -- AIの実行のプロセス（AIDCが落ちても残ったものを、再起動時に探して止める）と終わり方
      ALTER TABLE agent_runs ADD COLUMN pid INTEGER;
      ALTER TABLE agent_runs ADD COLUMN reason TEXT NOT NULL DEFAULT '';

      -- 部長の出来事とメンバーの作業：失敗した回数、次に試してよい時刻、前回が途中で止まった印（確認待ち）
      ALTER TABLE manager_events ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE manager_events ADD COLUMN not_before TEXT;
      ALTER TABLE manager_events ADD COLUMN interrupted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE manager_events ADD COLUMN failed_at TEXT;
      ALTER TABLE manager_events ADD COLUMN error TEXT NOT NULL DEFAULT '';
      ALTER TABLE tasks ADD COLUMN tries INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE tasks ADD COLUMN not_before TEXT;
      ALTER TABLE tasks ADD COLUMN interrupted INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 4,
    description: "中断・中止、手詰まりの報告、必須項目の訂正",
    sql: `
      -- 中断（新しい作業を始めない）と中止の受付（部長が中止時点の実績書を作るまで）
      ALTER TABLE project_runs ADD COLUMN paused_at TEXT;
      ALTER TABLE project_runs ADD COLUMN cancel_requested_at TEXT;

      -- メンバーが報告した手詰まり（理由・影響・選択肢）
      ALTER TABLE tasks ADD COLUMN blocker TEXT NOT NULL DEFAULT '';

      -- 必須項目が足りずに訂正を求めた回数（実行ごと・道具ごと）
      CREATE TABLE tool_corrections (
        agent_run_id TEXT NOT NULL REFERENCES agent_runs(id),
        tool         TEXT NOT NULL,
        count        INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (agent_run_id, tool)
      );
    `,
  },
  {
    version: 5,
    description: "権限と決裁・利用申請：決裁依頼と利用申請、権限の申請、部署の許可範囲と部長の決裁範囲",
    rebuild: true,
    sql: `
      -- CEOへの依頼に、決裁依頼（選択肢から選ぶ）と利用申請（承認範囲を決める）を足す
      CREATE TABLE ceo_requests_new (
        id            TEXT PRIMARY KEY,
        run_id        TEXT REFERENCES project_runs(id),
        department_id TEXT REFERENCES departments(id),
        from_id       TEXT NOT NULL REFERENCES employees(id),
        kind          TEXT NOT NULL CHECK (kind IN ('plan_review', 'stage_approval', 'completion_approval', 'question', 'report', 'decision', 'application')),
        title         TEXT NOT NULL,
        body          TEXT NOT NULL DEFAULT '',
        plan_id       TEXT REFERENCES plans(id),
        step_id       TEXT REFERENCES plan_steps(id),
        status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'returned', 'answered', 'acknowledged', 'withdrawn', 'decided')),
        comment       TEXT NOT NULL DEFAULT '',
        -- 決裁依頼の選択肢（[{label, impact}]）と、CEOが選んだ番号
        options       TEXT NOT NULL DEFAULT '[]',
        choice        INTEGER,
        -- 利用申請の内容（ツール・サービス、用途、利用量、期間、有料か、代案、使う場所）
        data          TEXT NOT NULL DEFAULT '{}',
        version       INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        decided_at    TEXT
      ) STRICT;
      INSERT INTO ceo_requests_new (id, run_id, department_id, from_id, kind, title, body, plan_id, step_id, status, comment, version, created_at, decided_at)
        SELECT id, run_id, department_id, from_id, kind, title, body, plan_id, step_id, status, comment, version, created_at, decided_at FROM ceo_requests;
      DROP TABLE ceo_requests;
      ALTER TABLE ceo_requests_new RENAME TO ceo_requests;

      -- 部署の許可範囲と部長の決裁範囲（JSON の配列。NULL は AIDC の既定）。編集の画面は部署の管理（M4）で作る
      ALTER TABLE departments ADD COLUMN allowed TEXT;
      ALTER TABLE employees ADD COLUMN decision_range TEXT;

      -- 作業ごとに部長が委任した権限、申請の決裁待ちの印、再開のときに伝えること
      ALTER TABLE tasks ADD COLUMN grants TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE tasks ADD COLUMN hold TEXT NOT NULL DEFAULT '';
      ALTER TABLE tasks ADD COLUMN resume_note TEXT NOT NULL DEFAULT '';

      -- AIの実行ごとに使わせた権限（利用を申請書にひも付けて記録する）
      ALTER TABLE agent_runs ADD COLUMN permissions TEXT NOT NULL DEFAULT '[]';

      -- メンバーから部長への権限の申請
      CREATE TABLE permission_requests (
        id             TEXT PRIMARY KEY,
        run_id         TEXT NOT NULL REFERENCES project_runs(id),
        task_id        TEXT NOT NULL REFERENCES tasks(id),
        requester_id   TEXT NOT NULL REFERENCES employees(id),
        capability     TEXT NOT NULL,
        reason         TEXT NOT NULL,
        status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'escalated', 'approved', 'denied', 'withdrawn')),
        decided_by     TEXT REFERENCES employees(id),
        comment        TEXT NOT NULL DEFAULT '',
        ceo_request_id TEXT REFERENCES ceo_requests(id),
        created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        decided_at     TEXT
      ) STRICT;
    `,
  },
  {
    version: 6,
    description: "利用枠と設定：利用枠の状態、待つ理由、設定の版、実行の接続先と設定版、操作した端末",
    sql: `
      -- 最後に取得した利用枠（Claude Code が実行ごとに出す、枠ごとの使用率・リセット予定・状態）
      CREATE TABLE usage_state (
        id         INTEGER PRIMARY KEY CHECK (id = 1),
        status     TEXT NOT NULL DEFAULT '',
        windows    TEXT NOT NULL DEFAULT '[]',
        fetched_at TEXT,
        -- 上限に達して待っているときの、再開してよい時刻
        limited_until TEXT
      ) STRICT;
      INSERT INTO usage_state (id) VALUES (1);

      -- 待っている理由（limit = 利用枠待ち、login = ログイン待ち、retry = やり直し待ち）
      ALTER TABLE manager_events ADD COLUMN wait_reason TEXT NOT NULL DEFAULT '';
      ALTER TABLE tasks ADD COLUMN wait_reason TEXT NOT NULL DEFAULT '';

      -- 設定の変更の記録。保存のたびに版を1つ上げ、その版で変えた項目を1行ずつ残す
      CREATE TABLE settings_history (
        version    INTEGER NOT NULL,
        key        TEXT NOT NULL,
        value      TEXT NOT NULL,
        previous   TEXT,
        changed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        actor_id   TEXT,
        device     TEXT,
        PRIMARY KEY (version, key)
      ) STRICT;

      -- 実行に使った接続先と設定版
      ALTER TABLE agent_runs ADD COLUMN connector TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_runs ADD COLUMN settings_version INTEGER NOT NULL DEFAULT 0;

      -- 操作した端末（PC、スマホ。M8 で端末の登録と合わせて使う）
      ALTER TABLE history ADD COLUMN device TEXT;
      CREATE INDEX history_at ON history(at);
    `,
  },
  {
    version: 7,
    description:
      "組織と人事：雇用・解雇とIDの付け替え、個別スキルの版、配置履歴、部署の解体、役割の削除、人員の追加依頼、相談役の部屋と操作の案、メンションの内部識別子",
    rebuild: true,
    sql: `
      -- 会社情報（会社名、CEOの名前とID）の版
      ALTER TABLE company ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

      -- 社員：状態の版、個別スキルの版、解雇日と解雇時のID、担当業務と人材像、部長の権限を書いた文章
      ALTER TABLE employees ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE employees ADD COLUMN skill_version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE employees ADD COLUMN dismissed_at TEXT;
      ALTER TABLE employees ADD COLUMN original_handle TEXT;
      ALTER TABLE employees ADD COLUMN profile TEXT NOT NULL DEFAULT '';
      ALTER TABLE employees ADD COLUMN authority_note TEXT NOT NULL DEFAULT '';

      -- 個別スキル（版ごと）。実行記録には共通スキルと個別スキルの両方の版を残す
      CREATE TABLE employee_skills (
        employee_id TEXT NOT NULL REFERENCES employees(id),
        version     INTEGER NOT NULL,
        body        TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (employee_id, version)
      ) STRICT;
      INSERT INTO employee_skills (employee_id, version, body) SELECT id, 1, skill FROM employees;

      -- 配置履歴（部署への配置・外す。department_id が NULL なら未配属・CEO直下）
      CREATE TABLE assignments (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        employee_id   TEXT NOT NULL REFERENCES employees(id),
        department_id TEXT REFERENCES departments(id),
        position      TEXT NOT NULL,
        started_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        ended_at      TEXT,
        reason        TEXT NOT NULL DEFAULT ''
      ) STRICT;
      INSERT INTO assignments (employee_id, department_id, position, started_at, reason)
        SELECT id, department_id, position, created_at, '初期データ' FROM employees WHERE department_id IS NOT NULL;
      CREATE INDEX assignments_employee ON assignments(employee_id, started_at);

      -- 部署：状態の版と解体日
      ALTER TABLE departments ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE departments ADD COLUMN dissolved_at TEXT;

      -- 役割：状態の版と削除日（使った記録が残るため行は消さない）。共通スキルの版を作った人（NULL は AIDC）
      ALTER TABLE roles ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE roles ADD COLUMN deleted_at TEXT;
      ALTER TABLE role_skills ADD COLUMN author_id TEXT;

      -- 実行記録：個別スキルの版、何のための実行か（相談役・雇用の案など）、相談役のスレッド
      ALTER TABLE agent_runs ADD COLUMN personal_skill_version INTEGER;
      ALTER TABLE agent_runs ADD COLUMN purpose TEXT NOT NULL DEFAULT '';
      ALTER TABLE agent_runs ADD COLUMN thread_id TEXT;

      -- 本文のメンション（@ID）を内部の識別子（<@社員のid>）で持っているか。表示のたびにいまのIDに直す
      ALTER TABLE messages ADD COLUMN tokens INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE history ADD COLUMN tokens INTEGER NOT NULL DEFAULT 0;

      -- 資料室の置き場所（解体した部署の資料を会社の資料室の「旧〇〇部」に移すときなど）
      ALTER TABLE documents ADD COLUMN folder TEXT NOT NULL DEFAULT '';

      -- 完了・中止したプロジェクトの削除（一覧と詳細から除き、記録は残す）
      ALTER TABLE projects ADD COLUMN deleted_at TEXT;

      -- CEOへの依頼に、人員の追加依頼と、部署の解体による失効を足す
      CREATE TABLE ceo_requests_new (
        id            TEXT PRIMARY KEY,
        run_id        TEXT REFERENCES project_runs(id),
        department_id TEXT REFERENCES departments(id),
        from_id       TEXT NOT NULL REFERENCES employees(id),
        kind          TEXT NOT NULL CHECK (kind IN ('plan_review', 'stage_approval', 'completion_approval', 'question', 'report', 'decision', 'application', 'staffing')),
        title         TEXT NOT NULL,
        body          TEXT NOT NULL DEFAULT '',
        plan_id       TEXT REFERENCES plans(id),
        step_id       TEXT REFERENCES plan_steps(id),
        status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'returned', 'answered', 'acknowledged', 'withdrawn', 'decided', 'expired')),
        comment       TEXT NOT NULL DEFAULT '',
        options       TEXT NOT NULL DEFAULT '[]',
        choice        INTEGER,
        data          TEXT NOT NULL DEFAULT '{}',
        version       INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        decided_at    TEXT,
        tokens        INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      INSERT INTO ceo_requests_new (id, run_id, department_id, from_id, kind, title, body, plan_id, step_id, status, comment, options, choice, data, version, created_at, decided_at)
        SELECT id, run_id, department_id, from_id, kind, title, body, plan_id, step_id, status, comment, options, choice, data, version, created_at, decided_at FROM ceo_requests;
      DROP TABLE ceo_requests;
      ALTER TABLE ceo_requests_new RENAME TO ceo_requests;

      -- 相談役の部屋のスレッド。相談役の会話（セッション）はスレッドごとに続ける
      CREATE TABLE advisor_threads (
        id         TEXT PRIMARY KEY,
        title      TEXT NOT NULL DEFAULT '',
        session_id TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;

      -- 相談役の部屋のメッセージ。CEOの投稿は相談役が答えるまで handled_at が空（実行管理が拾う）
      CREATE TABLE advisor_messages (
        id          TEXT PRIMARY KEY,
        thread_id   TEXT NOT NULL REFERENCES advisor_threads(id) ON DELETE CASCADE,
        sender_id   TEXT NOT NULL REFERENCES employees(id),
        kind        TEXT NOT NULL CHECK (kind IN ('text', 'proposal', 'system')),
        body        TEXT NOT NULL,
        proposal_id TEXT,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        handled_at  TEXT,
        tries       INTEGER NOT NULL DEFAULT 0,
        not_before  TEXT,
        interrupted INTEGER NOT NULL DEFAULT 0,
        failed_at   TEXT,
        wait_reason TEXT NOT NULL DEFAULT ''
      ) STRICT;
      CREATE INDEX advisor_messages_thread ON advisor_messages(thread_id, created_at);

      -- 相談役が用意した操作の案。CEOが確認して実行する。スレッドを消しても実行の記録は業務履歴に残る
      CREATE TABLE proposals (
        id         TEXT PRIMARY KEY,
        thread_id  TEXT,
        title      TEXT NOT NULL,
        -- 操作の並び（[{kind: hire | create_department | project_draft | create_role, ...}]）。上から順に実行する
        ops        TEXT NOT NULL DEFAULT '[]',
        status     TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'executed', 'withdrawn')),
        result     TEXT NOT NULL DEFAULT '',
        version    INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        decided_at TEXT
      ) STRICT;
    `,
  },
  {
    version: 8,
    description: "相談役の部屋：実行の記録にスレッドを持たせる",
    sql: `
      -- 相談役の実行がどのスレッドへの回答か（スレッドの状態の表示と、再起動のときの復旧に使う）
      ALTER TABLE agent_runs ADD COLUMN advisor_thread_id TEXT;
      CREATE INDEX agent_runs_advisor_thread ON agent_runs(advisor_thread_id);
    `,
  },
  {
    version: 9,
    description: "資料室：プロジェクトへのひも付け、ファイルの大きさ、ゴミ箱、参考資料の指定、資料の利用の記録",
    sql: `
      -- 資料のプロジェクト（回の資料は回のプロジェクト。資料室をプロジェクトと回ごとに整理する）
      ALTER TABLE documents ADD COLUMN project_id TEXT REFERENCES projects(id);
      UPDATE documents SET project_id = (SELECT r.project_id FROM project_runs r WHERE r.id = documents.run_id)
        WHERE run_id IS NOT NULL;
      -- ゴミ箱に移した日時と、移す前の置き場所（部署の id と区切り。元に戻すときに使う）
      ALTER TABLE documents ADD COLUMN trashed_at TEXT;
      ALTER TABLE documents ADD COLUMN trashed_from TEXT NOT NULL DEFAULT '';
      CREATE INDEX documents_place ON documents(department_id, project_id);

      -- 版のファイルの大きさ（バイト）。既存の版は 0 のまま（表示のときにファイルから読む）
      ALTER TABLE document_versions ADD COLUMN size INTEGER NOT NULL DEFAULT 0;

      -- プロジェクトの参考資料。指定した時点の版を読ませる（他部署の資料は読み取りだけ）
      CREATE TABLE project_refs (
        project_id  TEXT NOT NULL REFERENCES projects(id),
        document_id TEXT NOT NULL REFERENCES documents(id),
        version     INTEGER NOT NULL,
        added_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (project_id, document_id)
      ) STRICT;

      -- 資料の利用の記録（誰が、どの回の作業で、どの版を読んだか）。資料室の「利用状況」に出す
      CREATE TABLE document_uses (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        document_id TEXT NOT NULL REFERENCES documents(id),
        version     INTEGER NOT NULL,
        employee_id TEXT REFERENCES employees(id),
        run_id      TEXT REFERENCES project_runs(id),
        at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;
      CREATE INDEX document_uses_doc ON document_uses(document_id, at);
    `,
  },
  {
    version: 10,
    description: "提出した成果物の版：報告で提出したファイルを資料室の版にひも付け、レビューを確認した版に関連付ける",
    sql: `
      -- メンバーが報告（submit_report）で提出したファイル。提出時に資料室へコピーした版を持つ。
      -- 作業（tasks）は依頼の回ごとに1行なので、作業のレビュー（受理・差し戻し）がその版の確認結果になる
      CREATE TABLE task_submissions (
        task_id     TEXT NOT NULL REFERENCES tasks(id),
        document_id TEXT NOT NULL REFERENCES documents(id),
        version     INTEGER NOT NULL,
        file        TEXT NOT NULL,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (task_id, document_id)
      ) STRICT;
      CREATE INDEX task_submissions_doc ON task_submissions(document_id, version);
    `,
  },
  {
    version: 11,
    description: "定期プロジェクト：予定の設定、予定回の記録、待機中の回、承認段階の変更、専用フォルダ",
    sql: `
      -- 定期実行の設定（JSON。空なら通常のプロジェクト）。予定は Cron 式とタイムゾーンで管理する
      ALTER TABLE projects ADD COLUMN schedule TEXT NOT NULL DEFAULT '';
      -- 次に確かめる予定回（実際の時刻）。依頼したときと予定回を処理するたびに進める。止まったら空
      ALTER TABLE projects ADD COLUMN next_slot_at TEXT;
      -- 回の合間に中断したとき（回の途中の中断は project_runs.paused_at）。中断中に来た予定回はスキップにする
      ALTER TABLE projects ADD COLUMN paused_at TEXT;
      -- 次の回から使う承認段階（計画書のステップ番号の JSON 配列）。空なら前回の計画書のまま
      ALTER TABLE projects ADD COLUMN approval_steps TEXT NOT NULL DEFAULT '';
      -- 専用フォルダ（CEOがPCで選んだフォルダの絶対パス）。空なら回ごとの作業フォルダ
      ALTER TABLE projects ADD COLUMN folder TEXT NOT NULL DEFAULT '';

      -- 予定回の記録。同じ予定回を二度処理しない（主キー）。スキップした回も理由と一緒に残す
      CREATE TABLE schedule_slots (
        project_id TEXT NOT NULL REFERENCES projects(id),
        slot_at    TEXT NOT NULL,
        outcome    TEXT NOT NULL CHECK (outcome IN ('started', 'waiting', 'skipped')),
        reason     TEXT NOT NULL DEFAULT '',
        run_id     TEXT REFERENCES project_runs(id),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (project_id, slot_at)
      ) STRICT;

      -- 待機中の回。部署で別のプロジェクトが進行中、または前の回が終わっていないときに並ぶ（依頼した順に始める）。
      -- 定期プロジェクトごとに待機できる回は一つまで。slot_at が空なのは、進行中の部署に依頼した初回
      CREATE TABLE waiting_rounds (
        id            TEXT PRIMARY KEY,
        project_id    TEXT NOT NULL UNIQUE REFERENCES projects(id),
        department_id TEXT NOT NULL REFERENCES departments(id),
        slot_at       TEXT,
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;
      CREATE INDEX waiting_rounds_dept ON waiting_rounds(department_id, created_at);
    `,
  },
  {
    version: 12,
    description: "機密値：登録した機密値の照合用の値と、文章を保存する時点で伏せるトリガー",
    sql: `
      -- 登録した機密値。値そのものは残さず、照合用の要約値（HMAC-SHA256）・長さ・前後2文字だけを残す
      CREATE TABLE secrets (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL,
        hash       TEXT NOT NULL,
        length     INTEGER NOT NULL,
        head       TEXT NOT NULL,
        tail       TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;

      -- 文章が保存・変更されたら、機密値を伏せる。aidc_mask は保存データを開くときに登録する関数
      -- （packages/store の openStore。実行管理が伏せ方を決める。決まるまでは何も変えない）
      CREATE TRIGGER mask_role_skills_insert AFTER INSERT ON role_skills WHEN aidc_mask(NEW.body) IS NOT NEW.body
      BEGIN UPDATE role_skills SET body = aidc_mask(body) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_role_skills_update AFTER UPDATE OF body ON role_skills WHEN aidc_mask(NEW.body) IS NOT NEW.body
      BEGIN UPDATE role_skills SET body = aidc_mask(body) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_employees_insert AFTER INSERT ON employees WHEN aidc_mask(NEW.skill) IS NOT NEW.skill OR aidc_mask(NEW.profile) IS NOT NEW.profile
      BEGIN UPDATE employees SET skill = aidc_mask(skill), profile = aidc_mask(profile) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_employees_update AFTER UPDATE OF skill, profile ON employees WHEN aidc_mask(NEW.skill) IS NOT NEW.skill OR aidc_mask(NEW.profile) IS NOT NEW.profile
      BEGIN UPDATE employees SET skill = aidc_mask(skill), profile = aidc_mask(profile) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_employee_skills_insert AFTER INSERT ON employee_skills WHEN aidc_mask(NEW.body) IS NOT NEW.body
      BEGIN UPDATE employee_skills SET body = aidc_mask(body) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_employee_skills_update AFTER UPDATE OF body ON employee_skills WHEN aidc_mask(NEW.body) IS NOT NEW.body
      BEGIN UPDATE employee_skills SET body = aidc_mask(body) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_departments_insert AFTER INSERT ON departments WHEN aidc_mask(NEW.domain) IS NOT NEW.domain OR aidc_mask(NEW.policy) IS NOT NEW.policy
      BEGIN UPDATE departments SET domain = aidc_mask(domain), policy = aidc_mask(policy) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_departments_update AFTER UPDATE OF domain, policy ON departments WHEN aidc_mask(NEW.domain) IS NOT NEW.domain OR aidc_mask(NEW.policy) IS NOT NEW.policy
      BEGIN UPDATE departments SET domain = aidc_mask(domain), policy = aidc_mask(policy) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_projects_insert AFTER INSERT ON projects WHEN aidc_mask(NEW.title) IS NOT NEW.title OR aidc_mask(NEW.body) IS NOT NEW.body OR aidc_mask(NEW.goal) IS NOT NEW.goal OR aidc_mask(NEW.refs) IS NOT NEW.refs OR aidc_mask(NEW.notes) IS NOT NEW.notes
      BEGIN UPDATE projects SET title = aidc_mask(title), body = aidc_mask(body), goal = aidc_mask(goal), refs = aidc_mask(refs), notes = aidc_mask(notes) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_projects_update AFTER UPDATE OF title, body, goal, refs, notes ON projects WHEN aidc_mask(NEW.title) IS NOT NEW.title OR aidc_mask(NEW.body) IS NOT NEW.body OR aidc_mask(NEW.goal) IS NOT NEW.goal OR aidc_mask(NEW.refs) IS NOT NEW.refs OR aidc_mask(NEW.notes) IS NOT NEW.notes
      BEGIN UPDATE projects SET title = aidc_mask(title), body = aidc_mask(body), goal = aidc_mask(goal), refs = aidc_mask(refs), notes = aidc_mask(notes) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_plans_insert AFTER INSERT ON plans WHEN aidc_mask(NEW.summary) IS NOT NEW.summary OR aidc_mask(NEW.comment) IS NOT NEW.comment
      BEGIN UPDATE plans SET summary = aidc_mask(summary), comment = aidc_mask(comment) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_plans_update AFTER UPDATE OF summary, comment ON plans WHEN aidc_mask(NEW.summary) IS NOT NEW.summary OR aidc_mask(NEW.comment) IS NOT NEW.comment
      BEGIN UPDATE plans SET summary = aidc_mask(summary), comment = aidc_mask(comment) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_plan_steps_insert AFTER INSERT ON plan_steps WHEN aidc_mask(NEW.title) IS NOT NEW.title OR aidc_mask(NEW.detail) IS NOT NEW.detail OR aidc_mask(NEW.deliverable) IS NOT NEW.deliverable OR aidc_mask(NEW.check_method) IS NOT NEW.check_method OR aidc_mask(NEW.refs) IS NOT NEW.refs
      BEGIN UPDATE plan_steps SET title = aidc_mask(title), detail = aidc_mask(detail), deliverable = aidc_mask(deliverable), check_method = aidc_mask(check_method), refs = aidc_mask(refs) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_plan_steps_update AFTER UPDATE OF title, detail, deliverable, check_method, refs ON plan_steps WHEN aidc_mask(NEW.title) IS NOT NEW.title OR aidc_mask(NEW.detail) IS NOT NEW.detail OR aidc_mask(NEW.deliverable) IS NOT NEW.deliverable OR aidc_mask(NEW.check_method) IS NOT NEW.check_method OR aidc_mask(NEW.refs) IS NOT NEW.refs
      BEGIN UPDATE plan_steps SET title = aidc_mask(title), detail = aidc_mask(detail), deliverable = aidc_mask(deliverable), check_method = aidc_mask(check_method), refs = aidc_mask(refs) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_tasks_insert AFTER INSERT ON tasks WHEN aidc_mask(NEW.instruction) IS NOT NEW.instruction OR aidc_mask(NEW.report) IS NOT NEW.report OR aidc_mask(NEW.review) IS NOT NEW.review OR aidc_mask(NEW.blocker) IS NOT NEW.blocker OR aidc_mask(NEW.resume_note) IS NOT NEW.resume_note
      BEGIN UPDATE tasks SET instruction = aidc_mask(instruction), report = aidc_mask(report), review = aidc_mask(review), blocker = aidc_mask(blocker), resume_note = aidc_mask(resume_note) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_tasks_update AFTER UPDATE OF instruction, report, review, blocker, resume_note ON tasks WHEN aidc_mask(NEW.instruction) IS NOT NEW.instruction OR aidc_mask(NEW.report) IS NOT NEW.report OR aidc_mask(NEW.review) IS NOT NEW.review OR aidc_mask(NEW.blocker) IS NOT NEW.blocker OR aidc_mask(NEW.resume_note) IS NOT NEW.resume_note
      BEGIN UPDATE tasks SET instruction = aidc_mask(instruction), report = aidc_mask(report), review = aidc_mask(review), blocker = aidc_mask(blocker), resume_note = aidc_mask(resume_note) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_manager_events_insert AFTER INSERT ON manager_events WHEN aidc_mask(NEW.body) IS NOT NEW.body OR aidc_mask(NEW.error) IS NOT NEW.error
      BEGIN UPDATE manager_events SET body = aidc_mask(body), error = aidc_mask(error) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_manager_events_update AFTER UPDATE OF body, error ON manager_events WHEN aidc_mask(NEW.body) IS NOT NEW.body OR aidc_mask(NEW.error) IS NOT NEW.error
      BEGIN UPDATE manager_events SET body = aidc_mask(body), error = aidc_mask(error) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_agent_runs_insert AFTER INSERT ON agent_runs WHEN aidc_mask(NEW.result) IS NOT NEW.result OR aidc_mask(NEW.error) IS NOT NEW.error
      BEGIN UPDATE agent_runs SET result = aidc_mask(result), error = aidc_mask(error) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_agent_runs_update AFTER UPDATE OF result, error ON agent_runs WHEN aidc_mask(NEW.result) IS NOT NEW.result OR aidc_mask(NEW.error) IS NOT NEW.error
      BEGIN UPDATE agent_runs SET result = aidc_mask(result), error = aidc_mask(error) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_messages_insert AFTER INSERT ON messages WHEN aidc_mask(NEW.body) IS NOT NEW.body
      BEGIN UPDATE messages SET body = aidc_mask(body) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_messages_update AFTER UPDATE OF body ON messages WHEN aidc_mask(NEW.body) IS NOT NEW.body
      BEGIN UPDATE messages SET body = aidc_mask(body) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_history_insert AFTER INSERT ON history WHEN aidc_mask(NEW.summary) IS NOT NEW.summary OR aidc_mask(NEW.data) IS NOT NEW.data
      BEGIN UPDATE history SET summary = aidc_mask(summary), data = aidc_mask(data) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_history_update AFTER UPDATE OF summary, data ON history WHEN aidc_mask(NEW.summary) IS NOT NEW.summary OR aidc_mask(NEW.data) IS NOT NEW.data
      BEGIN UPDATE history SET summary = aidc_mask(summary), data = aidc_mask(data) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_permission_requests_insert AFTER INSERT ON permission_requests WHEN aidc_mask(NEW.reason) IS NOT NEW.reason OR aidc_mask(NEW.comment) IS NOT NEW.comment
      BEGIN UPDATE permission_requests SET reason = aidc_mask(reason), comment = aidc_mask(comment) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_permission_requests_update AFTER UPDATE OF reason, comment ON permission_requests WHEN aidc_mask(NEW.reason) IS NOT NEW.reason OR aidc_mask(NEW.comment) IS NOT NEW.comment
      BEGIN UPDATE permission_requests SET reason = aidc_mask(reason), comment = aidc_mask(comment) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_ceo_requests_insert AFTER INSERT ON ceo_requests WHEN aidc_mask(NEW.title) IS NOT NEW.title OR aidc_mask(NEW.body) IS NOT NEW.body OR aidc_mask(NEW.comment) IS NOT NEW.comment OR aidc_mask(NEW.options) IS NOT NEW.options OR aidc_mask(NEW.data) IS NOT NEW.data
      BEGIN UPDATE ceo_requests SET title = aidc_mask(title), body = aidc_mask(body), comment = aidc_mask(comment), options = aidc_mask(options), data = aidc_mask(data) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_ceo_requests_update AFTER UPDATE OF title, body, comment, options, data ON ceo_requests WHEN aidc_mask(NEW.title) IS NOT NEW.title OR aidc_mask(NEW.body) IS NOT NEW.body OR aidc_mask(NEW.comment) IS NOT NEW.comment OR aidc_mask(NEW.options) IS NOT NEW.options OR aidc_mask(NEW.data) IS NOT NEW.data
      BEGIN UPDATE ceo_requests SET title = aidc_mask(title), body = aidc_mask(body), comment = aidc_mask(comment), options = aidc_mask(options), data = aidc_mask(data) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_advisor_threads_insert AFTER INSERT ON advisor_threads WHEN aidc_mask(NEW.title) IS NOT NEW.title
      BEGIN UPDATE advisor_threads SET title = aidc_mask(title) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_advisor_threads_update AFTER UPDATE OF title ON advisor_threads WHEN aidc_mask(NEW.title) IS NOT NEW.title
      BEGIN UPDATE advisor_threads SET title = aidc_mask(title) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_advisor_messages_insert AFTER INSERT ON advisor_messages WHEN aidc_mask(NEW.body) IS NOT NEW.body
      BEGIN UPDATE advisor_messages SET body = aidc_mask(body) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_advisor_messages_update AFTER UPDATE OF body ON advisor_messages WHEN aidc_mask(NEW.body) IS NOT NEW.body
      BEGIN UPDATE advisor_messages SET body = aidc_mask(body) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_proposals_insert AFTER INSERT ON proposals WHEN aidc_mask(NEW.ops) IS NOT NEW.ops OR aidc_mask(NEW.result) IS NOT NEW.result
      BEGIN UPDATE proposals SET ops = aidc_mask(ops), result = aidc_mask(result) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_proposals_update AFTER UPDATE OF ops, result ON proposals WHEN aidc_mask(NEW.ops) IS NOT NEW.ops OR aidc_mask(NEW.result) IS NOT NEW.result
      BEGIN UPDATE proposals SET ops = aidc_mask(ops), result = aidc_mask(result) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_schedule_slots_insert AFTER INSERT ON schedule_slots WHEN aidc_mask(NEW.reason) IS NOT NEW.reason
      BEGIN UPDATE schedule_slots SET reason = aidc_mask(reason) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_schedule_slots_update AFTER UPDATE OF reason ON schedule_slots WHEN aidc_mask(NEW.reason) IS NOT NEW.reason
      BEGIN UPDATE schedule_slots SET reason = aidc_mask(reason) WHERE rowid = NEW.rowid; END;
    `,
  },
  {
    version: 13,
    description: "作成の下書き：プロジェクト・部署・新規雇用の入力の途中",
    sql: `
      -- 作成画面の入力の途中（Q106）。data は画面の入力欄の値（JSON）。作成を終えたら消す
      CREATE TABLE form_drafts (
        id         TEXT PRIMARY KEY,
        kind       TEXT NOT NULL CHECK (kind IN ('project', 'department', 'hire')),
        title      TEXT NOT NULL DEFAULT '',
        data       TEXT NOT NULL,
        version    INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;
      CREATE INDEX form_drafts_kind ON form_drafts(kind, updated_at);

      CREATE TRIGGER mask_form_drafts_insert AFTER INSERT ON form_drafts WHEN aidc_mask(NEW.title) IS NOT NEW.title OR aidc_mask(NEW.data) IS NOT NEW.data
      BEGIN UPDATE form_drafts SET title = aidc_mask(title), data = aidc_mask(data) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_form_drafts_update AFTER UPDATE OF title, data ON form_drafts WHEN aidc_mask(NEW.title) IS NOT NEW.title OR aidc_mask(NEW.data) IS NOT NEW.data
      BEGIN UPDATE form_drafts SET title = aidc_mask(title), data = aidc_mask(data) WHERE rowid = NEW.rowid; END;
    `,
  },
  {
    version: 14,
    description: "Message の目印：プロジェクトの完了の労いなど、オフィスで特別な動きにする投稿",
    sql: `
      -- 'celebrate'：プロジェクトの完了の直後に部長がメンバー全員へ送る労いの言葉（オフィスでメンバーが万歳する）
      ALTER TABLE messages ADD COLUMN tag TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 15,
    description: "スマホからの操作：登録した端末",
    sql: `
      -- スマホの端末（要件「スマホからの操作」）。PCに出した使い捨てのQRコードで始め、
      -- waiting（QRコードを表示中）→ pending（スマホが読み取り、PCの許可待ち）→ active（登録済み）→ revoked（解除）。
      -- 合言葉とQRコードの値はハッシュだけを残す。credential_id・public_key は本人確認（パスキー）の鍵
      CREATE TABLE devices (
        id              TEXT PRIMARY KEY,
        name            TEXT NOT NULL DEFAULT '',
        status          TEXT NOT NULL CHECK (status IN ('waiting', 'pending', 'active', 'revoked')),
        pair_code_hash  TEXT,
        pair_expires_at TEXT,
        token_hash      TEXT UNIQUE,
        user_agent      TEXT NOT NULL DEFAULT '',
        credential_id   TEXT,
        public_key      TEXT,
        version         INTEGER NOT NULL DEFAULT 1,
        created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        approved_at     TEXT,
        last_seen_at    TEXT,
        revoked_at      TEXT
      ) STRICT;
      CREATE INDEX devices_pair ON devices(pair_code_hash);
    `,
  },
  {
    version: 16,
    description: "スマホの通知：端末ごとの通知の受け先",
    sql: `
      -- Web Push の受け先（ブラウザが作る送り先の URL と暗号化の鍵）。端末ごとに1つ。登録の解除で消す
      ALTER TABLE devices ADD COLUMN push_endpoint TEXT;
      ALTER TABLE devices ADD COLUMN push_p256dh TEXT;
      ALTER TABLE devices ADD COLUMN push_auth TEXT;
    `,
  },
  {
    version: 17,
    description: "CEOへの依頼：対応した端末",
    sql: `
      -- PCとスマホで同じ依頼を操作したとき、後から操作した側に「すでに対応済み（どこで）」と示すために残す。
      -- AIの道具や中止で閉じた依頼は空
      ALTER TABLE ceo_requests ADD COLUMN decided_device TEXT;
    `,
  },
  {
    version: 18,
    description: "スマホ・タブレットからの操作：端末の種類",
    sql: `
      -- phone（スマホ）・tablet（タブレット）。登録を申し込んだときの画面の短い辺で決める（744pt以上ならタブレット）。
      -- それまでに登録した端末はスマホ
      ALTER TABLE devices ADD COLUMN kind TEXT NOT NULL DEFAULT 'phone';
    `,
  },
  {
    version: 19,
    description: "権限：ブラウザでの確認",
    sql: `
      -- 新しい権限 browser（作業フォルダの HTML を AIDC が Chrome で開いて確かめる）。
      -- コマンド実行を許している所には、ブラウザでの確認も許す（コマンドより狭く、通信もしないため）。
      -- 部署の許可範囲・部長の決裁範囲は、値がなければ既定（どちらも browser を含む）を使うので触らない
      UPDATE departments SET allowed = json_insert(allowed, '$[#]', 'browser')
        WHERE allowed IS NOT NULL AND json_valid(allowed)
          AND EXISTS (SELECT 1 FROM json_each(departments.allowed) WHERE value = 'command')
          AND NOT EXISTS (SELECT 1 FROM json_each(departments.allowed) WHERE value = 'browser');
      UPDATE employees SET decision_range = json_insert(decision_range, '$[#]', 'browser')
        WHERE decision_range IS NOT NULL AND json_valid(decision_range)
          AND EXISTS (SELECT 1 FROM json_each(employees.decision_range) WHERE value = 'command')
          AND NOT EXISTS (SELECT 1 FROM json_each(employees.decision_range) WHERE value = 'browser');
      UPDATE settings SET value = value || ',browser'
        WHERE key = 'access.capabilities' AND (',' || value || ',') LIKE '%,command,%'
          AND (',' || value || ',') NOT LIKE '%,browser,%';
    `,
  },
  {
    version: 20,
    description: "権限の持ち方：部署・社員・プロジェクトの権限",
    sql: `
      -- 社員の権限（その社員だけが常に持つ。要件 Q110）。部長の決裁範囲（decision_range）は使わなくなる。
      -- 部署の権限は departments.allowed をそのまま使う（部員全員が常に持つ。値がなければ既定）
      ALTER TABLE employees ADD COLUMN capabilities TEXT NOT NULL DEFAULT '[]';

      -- プロジェクトの権限（申請で足した、その回の間だけ担当の社員が持つ権限）
      CREATE TABLE run_grants (
        id            TEXT PRIMARY KEY,
        run_id        TEXT NOT NULL REFERENCES project_runs(id),
        employee_id   TEXT NOT NULL REFERENCES employees(id),
        capability    TEXT NOT NULL,
        permission_id TEXT REFERENCES permission_requests(id),
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;
      CREATE INDEX run_grants_run ON run_grants (run_id, employee_id);

      -- 権限の申請をCEOが承認したときの持たせる先（run・employee・department）
      ALTER TABLE permission_requests ADD COLUMN scope TEXT NOT NULL DEFAULT '';

      -- 外部への送信の3段（all 権限のとおり・read 読むだけにする・none すべて止める）。
      -- いまの「利用申請で承認したものだけ」は「権限のとおり」にあたる
      UPDATE settings SET value = 'all' WHERE key = 'access.external' AND value = 'approved';
    `,
  },
  {
    version: 21,
    description: "接続：GitHub の接続と操作の記録",
    sql: `
      -- 外部ツールの接続（要件 Q112）。認証情報はここに置かず、Mac のキーチェーンで暗号化して保存庫に置く。
      -- config：対象（リポジトリ）ごとの段階の上限・リリースの扱い、回数の上限。status：確かめた結果
      CREATE TABLE connections (
        id         TEXT PRIMARY KEY,
        kind       TEXT NOT NULL CHECK (kind IN ('github')),
        config     TEXT NOT NULL DEFAULT '{}',
        status     TEXT NOT NULL DEFAULT '{}',
        token_hint TEXT NOT NULL DEFAULT '',
        version    INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;

      -- 接続の操作の記録（回数の上限と、安全装置で断った操作の記録。Q113）。接続を消しても残す
      CREATE TABLE connection_ops (
        id          TEXT PRIMARY KEY,
        kind        TEXT NOT NULL,
        op          TEXT NOT NULL,
        target      TEXT NOT NULL DEFAULT '',
        employee_id TEXT REFERENCES employees(id),
        run_id      TEXT REFERENCES project_runs(id),
        result      TEXT NOT NULL CHECK (result IN ('ok', 'refused', 'error')),
        device      TEXT NOT NULL DEFAULT '',
        detail      TEXT NOT NULL DEFAULT '',
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;
      CREATE INDEX connection_ops_time ON connection_ops (kind, created_at);
    `,
  },
  {
    version: 22,
    description: "接続をアクセス権限にまとめる：GitHub をアプリ全体で使える操作に加える",
    sql: `
      -- GitHub は設定 › アクセス権限の「アプリ全体で使える操作」（access.capabilities の github）で使わせるかを決める（要件 Q112）。
      -- すでに接続を登録していれば、これまでどおり使えるよう github を足す
      INSERT INTO settings (key, value)
        SELECT 'access.capabilities', 'web,command,browser,github'
        WHERE EXISTS (SELECT 1 FROM connections WHERE kind = 'github')
          AND NOT EXISTS (SELECT 1 FROM settings WHERE key = 'access.capabilities');
      UPDATE settings
        SET value = CASE WHEN value = '' THEN 'github' ELSE value || ',github' END
        WHERE key = 'access.capabilities'
          AND EXISTS (SELECT 1 FROM connections WHERE kind = 'github')
          AND ',' || value || ',' NOT LIKE '%,github,%';
    `,
  },
  {
    version: 23,
    description: "部署の中での並列作業：ステップの依存関係と書いてよい場所",
    sql: `
      -- 先に終える必要があるステップの番号の一覧（JSON の配列。自分より小さい番号だけ。要件 Q045・Q115）。
      -- 同じ計画書の中の番号で持つ（計画書の流用で、行を写すだけで依存も引き継げるようにする）。
      -- これまでの計画書は「1つ前のステップのあと」とし、順のまま進む
      ALTER TABLE plan_steps ADD COLUMN depends_on TEXT NOT NULL DEFAULT '[]';
      UPDATE plan_steps SET depends_on = json_array(seq - 1) WHERE seq > 1;

      -- 書いてよい場所（作業フォルダの中の場所。空は指定なし）
      ALTER TABLE plan_steps ADD COLUMN area TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 24,
    description: "部署の中での並列作業：コードの仕事のステップごとの作業場所",
    sql: `
      -- 専用フォルダが git のリポジトリで、同時に進みうるステップの作業場所（M13 段階C）。
      -- branch は作業用ブランチの名前（専用フォルダに取り込む。空は分けていない）、
      -- workdir は作業場所（専用フォルダからの相対。片付けたあとは空）
      ALTER TABLE plan_steps ADD COLUMN branch TEXT NOT NULL DEFAULT '';
      ALTER TABLE plan_steps ADD COLUMN workdir TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 25,
    description: "実行の料金を、続けた会話の通算から1回ごとの料金に直す",
    sql: `
      -- Claude Code が知らせる料金は、続けた会話（--resume）では会話の通算だった（M13 段階D で記録から見つけた）。
      -- 同じ会話の前の回までの通算（料金は増える一方なので、前の回までの最大）を引いて、1回ごとの料金にする
      WITH c AS (
        SELECT id, cost_usd - coalesce(max(cost_usd) OVER (
                 PARTITION BY session_id ORDER BY started_at, rowid
                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS own
          FROM agent_runs WHERE session_id IS NOT NULL AND cost_usd IS NOT NULL
      )
      UPDATE agent_runs SET cost_usd = max(0, (SELECT own FROM c WHERE c.id = agent_runs.id))
        WHERE id IN (SELECT id FROM c);
    `,
  },
  {
    version: 26,
    description: "権限を1人ずつ持つ：部署の権限を、部長とメンバーの社員の権限に写す",
    sql: `
      -- 部署の権限（departments.allowed。値がなければ既定の3つ）をなくし、社員の権限だけにする（要件 v0.98 の Q110）。
      -- 配属中の部長とメンバーに、これまで実際に使えていたものだけを写す。部長は、これまで使えなかったコマンド実行・
      -- ライブラリの取得・iOS での確認を写さない（移行で知らないうちに増やさないため。CEOが後から持たせられる）。
      -- 未配属の社員は変えない。GitHub は、同じリポジトリの高いほうの段階だけを残す。departments.allowed は使わなくなる
      CREATE TEMP TABLE m26_caps AS
        WITH src AS (
          SELECT e.id AS eid, e.position, j.value AS cap, 0 AS src, j.key AS k
            FROM employees e JOIN departments d ON d.id = e.department_id AND d.status = 'active',
                 json_each(CASE WHEN json_valid(e.capabilities) THEN e.capabilities ELSE '[]' END) j
            WHERE e.status = 'active' AND e.position IN ('manager', 'member')
          UNION ALL
          SELECT e.id, e.position, j.value, 1, j.key
            FROM employees e JOIN departments d ON d.id = e.department_id AND d.status = 'active',
                 json_each(CASE WHEN d.allowed IS NOT NULL AND json_valid(d.allowed) THEN d.allowed
                                ELSE '["web","command","browser"]' END) j
            WHERE e.status = 'active' AND e.position IN ('manager', 'member')
        ), leveled AS (
          SELECT eid, cap, src, k,
                 CASE WHEN cap LIKE 'github:%:read' THEN 1 WHEN cap LIKE 'github:%:branch' THEN 2
                      WHEN cap LIKE 'github:%:main' THEN 3 WHEN cap LIKE 'github:%:release' THEN 4 ELSE 0 END AS level
            FROM src
            WHERE NOT (position = 'manager' AND cap IN ('command', 'packages', 'ios'))
        ), ranked AS (
          SELECT eid, cap, src, k,
                 row_number() OVER (
                   PARTITION BY eid, CASE level WHEN 1 THEN substr(cap, 1, length(cap) - 5)
                                                WHEN 2 THEN substr(cap, 1, length(cap) - 7)
                                                WHEN 3 THEN substr(cap, 1, length(cap) - 5)
                                                WHEN 4 THEN substr(cap, 1, length(cap) - 8) ELSE cap END
                   ORDER BY level DESC, src, k) AS n,
                 CASE cap WHEN 'web' THEN 0 WHEN 'command' THEN 1 WHEN 'browser' THEN 2
                          WHEN 'packages' THEN 3 WHEN 'ios' THEN 4 ELSE 5 END AS ord
            FROM leveled
        )
        SELECT e.id AS eid,
               (SELECT json_group_array(cap) FROM
                 (SELECT cap FROM ranked WHERE ranked.eid = e.id AND n = 1 ORDER BY ord, src, k)) AS caps
          FROM employees e JOIN departments d ON d.id = e.department_id AND d.status = 'active'
          WHERE e.status = 'active' AND e.position IN ('manager', 'member');
      -- 版を上げて、前の権限をもとに用意した編集の案が、写した権限を上書きしないようにする
      UPDATE employees
        SET capabilities = (SELECT caps FROM m26_caps WHERE eid = employees.id), version = version + 1
        WHERE id IN (SELECT eid FROM m26_caps WHERE caps IS NOT employees.capabilities);
      DROP TABLE m26_caps;

      -- CEOの答えを待っている権限の依頼：「部署に持たせる」を「いまの部署の全員に常に」と読み替える（Q111）
      UPDATE ceo_requests
        SET options = replace(replace(options,
              '部署に持たせる（部員全員）', 'いまの部署の全員に常に持たせる'),
              '部署の全員が、ほかのプロジェクトでも', 'いま部署にいる部長とメンバーの全員が、ほかのプロジェクトでも')
        WHERE status = 'open' AND kind = 'decision' AND options LIKE '%部署に持たせる（部員全員）%';

      -- まだ実行していない操作の案：雇用の案は部署の権限を前提に「足りない分だけ」を書いていたため、既定の3つを足す
      UPDATE proposals
        SET ops = (
          SELECT json_group_array(json(
                   CASE json_extract(o.value, '$.kind')
                     WHEN 'create_department' THEN json_remove(o.value, '$.allowed')
                     WHEN 'hire' THEN json_set(o.value, '$.capabilities', json((
                       SELECT json_group_array(c) FROM (
                         SELECT 'web' AS c UNION SELECT 'command' UNION SELECT 'browser'
                         UNION SELECT value FROM json_each(o.value, '$.capabilities')))))
                     ELSE o.value END))
            FROM json_each(proposals.ops) o)
        WHERE status = 'open' AND json_valid(ops)
          AND EXISTS (SELECT 1 FROM json_each(proposals.ops) x
                        WHERE json_extract(x.value, '$.kind') IN ('create_department', 'hire'));

      -- 雇用の下書きも同じ（何も選んでいない下書きだけ）
      UPDATE form_drafts
        SET data = json_set(data, '$.form.capabilities', json('["web","command","browser"]'))
        WHERE kind = 'hire' AND json_valid(data) AND json_array_length(data, '$.form.capabilities') = 0;
    `,
  },
  {
    version: 27,
    description: "部長への出来事に、報告の届いた作業をひも付ける（確かめている最中の表示。Q078）",
    sql: `
      ALTER TABLE manager_events ADD COLUMN task_id TEXT;
    `,
  },
  {
    version: 28,
    description: "動かしてみる：部長が添えた動かし方と、プロジェクトごとの住所の番号（Q122）",
    sql: `
      ALTER TABLE project_runs ADD COLUMN launches TEXT NOT NULL DEFAULT '';
      ALTER TABLE projects ADD COLUMN try_port INTEGER;
    `,
  },
  {
    version: 29,
    description:
      "Expo Go に届ける：Expo の接続（トークンはキーチェーン）と、プロジェクトごとに届けたもの（Q122・Q112）",
    sql: `
      CREATE TABLE expo_account (
        id         INTEGER PRIMARY KEY CHECK (id = 1),
        account    TEXT NOT NULL DEFAULT '',
        token_hint TEXT NOT NULL DEFAULT '',
        status     TEXT NOT NULL DEFAULT '{}',
        version    INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ) STRICT;
      -- Expo の側のプロジェクト（作ったら残す）と、いま届けているもの（JSON。やめたら空）
      ALTER TABLE projects ADD COLUMN expo_project TEXT NOT NULL DEFAULT '';
      ALTER TABLE projects ADD COLUMN expo_published TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 30,
    description:
      "操作の確認と許可のモード：プロジェクトごとの許可のモード、社員の範囲外の操作の確認、今後も許可の決まり（Q123）",
    sql: `
      -- 許可のモード（'' は会社全体の既定、ask 毎回CEOに聞く、auto 自動の審査）
      ALTER TABLE projects ADD COLUMN permission_mode TEXT NOT NULL DEFAULT '';
      -- 社員の範囲外の操作の確認。open は社員が待っている、paused は30分を過ぎて作業を区切った（CEOの返事待ち）
      CREATE TABLE op_confirms (
        id             TEXT PRIMARY KEY,
        run_id         TEXT NOT NULL REFERENCES project_runs(id),
        agent_run_id   TEXT NOT NULL,
        employee_id    TEXT NOT NULL REFERENCES employees(id),
        task_id        TEXT REFERENCES tasks(id),
        role           TEXT NOT NULL CHECK (role IN ('manager', 'member')),
        tool           TEXT NOT NULL,
        op_key         TEXT NOT NULL,
        label          TEXT NOT NULL,
        detail         TEXT NOT NULL DEFAULT '',
        reason         TEXT NOT NULL DEFAULT '',
        unsandboxed    INTEGER NOT NULL DEFAULT 0,
        status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'paused', 'allowed', 'denied', 'withdrawn')),
        scope          TEXT NOT NULL DEFAULT '' CHECK (scope IN ('', 'once', 'task', 'project')),
        comment        TEXT NOT NULL DEFAULT '',
        version        INTEGER NOT NULL DEFAULT 1,
        created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        decided_at     TEXT,
        decided_device TEXT
      ) STRICT;
      CREATE INDEX op_confirms_status ON op_confirms (status, created_at);
      CREATE INDEX op_confirms_run ON op_confirms (run_id);
      CREATE TRIGGER mask_op_confirms_insert AFTER INSERT ON op_confirms WHEN aidc_mask(NEW.label) IS NOT NEW.label OR aidc_mask(NEW.detail) IS NOT NEW.detail OR aidc_mask(NEW.reason) IS NOT NEW.reason OR aidc_mask(NEW.comment) IS NOT NEW.comment
      BEGIN UPDATE op_confirms SET label = aidc_mask(label), detail = aidc_mask(detail), reason = aidc_mask(reason), comment = aidc_mask(comment) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_op_confirms_update AFTER UPDATE OF label, detail, reason, comment ON op_confirms WHEN aidc_mask(NEW.label) IS NOT NEW.label OR aidc_mask(NEW.detail) IS NOT NEW.detail OR aidc_mask(NEW.reason) IS NOT NEW.reason OR aidc_mask(NEW.comment) IS NOT NEW.comment
      BEGIN UPDATE op_confirms SET label = aidc_mask(label), detail = aidc_mask(detail), reason = aidc_mask(reason), comment = aidc_mask(comment) WHERE rowid = NEW.rowid; END;
      -- CEOが許した操作の決まり。once はその社員の次の1回、task はその作業（部長は回）の間、project はそのプロジェクトの間。
      -- 操作は op_key（道具と対象から作る印）で照らし合わせ、中身の文字は持たない
      CREATE TABLE op_rules (
        id          TEXT PRIMARY KEY,
        project_id  TEXT NOT NULL REFERENCES projects(id),
        run_id      TEXT NOT NULL REFERENCES project_runs(id),
        employee_id TEXT REFERENCES employees(id),
        task_id     TEXT REFERENCES tasks(id),
        scope       TEXT NOT NULL CHECK (scope IN ('once', 'task', 'project')),
        tool        TEXT NOT NULL,
        op_key      TEXT NOT NULL,
        label       TEXT NOT NULL,
        confirm_id  TEXT REFERENCES op_confirms(id),
        uses        INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        revoked_at  TEXT
      ) STRICT;
      CREATE INDEX op_rules_key ON op_rules (project_id, op_key);
      CREATE TRIGGER mask_op_rules_insert AFTER INSERT ON op_rules WHEN aidc_mask(NEW.label) IS NOT NEW.label
      BEGIN UPDATE op_rules SET label = aidc_mask(label) WHERE rowid = NEW.rowid; END;
    `,
  },
  {
    version: 31,
    description: "操作の確認：コマンドだけに足す通信先（Bash の allowed_domains）を示す（Q123）",
    sql: `
      -- そのコマンドだけに足す通信先（カンマ区切り）。外部への送信を広げる操作として、柵の外と同じく確認に回す
      ALTER TABLE op_confirms ADD COLUMN domains TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 32,
    description: "柵の選択：プロジェクトごとの柵の上書き（Q124）",
    sql: `
      -- standard（いまの柵）・wide（広い柵）・none（柵なし）。空なら会社全体の既定（access.fence）
      ALTER TABLE projects ADD COLUMN fence TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 33,
    description: "Claude Code の道具：見つけた道具の一覧、役割の道具、社員ごとに外した道具（Q125）",
    sql: `
      -- CEOが Claude Code に入れた道具（名前だけ）。kind は skill・plugin・mcp。url は claude.ai のコネクタだけ
      -- （許すものの一覧に名前では載らないため。問い合わせの部分は持たない）。present は最後に探したときにあったか、
      -- reviewed はCEOが会社全体の設定で見たか（見ていないものを「新しく見つかったもの」と示す）
      CREATE TABLE claude_tools (
        kind        TEXT NOT NULL CHECK (kind IN ('skill', 'plugin', 'mcp')),
        name        TEXT NOT NULL,
        source      TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        url         TEXT NOT NULL DEFAULT '',
        present     INTEGER NOT NULL DEFAULT 1,
        reviewed    INTEGER NOT NULL DEFAULT 0,
        first_seen  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        last_seen   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (kind, name)
      ) STRICT;
      -- 種類ごとに最後に探した時刻（MCP は CEO が探し直すときだけ探す）
      CREATE TABLE claude_tools_scans (
        kind       TEXT PRIMARY KEY,
        scanned_at TEXT NOT NULL
      ) STRICT;
      -- 役割に付く道具（skill:<名前>・plugin:<id>・mcp:<名前>。<種類>:* はその種類のすべて）
      ALTER TABLE roles ADD COLUMN tools TEXT NOT NULL DEFAULT '[]';
      -- 社員ごとに外した道具（役割から付いたものも外せる）。足した道具は社員の権限（capabilities）に入れる
      ALTER TABLE employees ADD COLUMN tools_off TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    version: 34,
    description:
      "ライブラリの取得と外部サービスの閲覧を除く（Claude Code の柵と Web検索・閲覧で足りるため。要件 v0.108、M18 段階D）",
    sql: `
      -- アプリ全体の実行できる操作から packages を外し、通す言語と足した置き場の設定を除く（設定の版の記録は残す）
      UPDATE settings
        SET value = trim(replace(',' || value || ',', ',packages,', ','), ','),
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE key = 'access.capabilities' AND (',' || value || ',') LIKE '%,packages,%';
      DELETE FROM settings WHERE key IN ('access.packages', 'access.packageHosts');

      -- 社員の権限から外す（版を上げ、開いていた画面の古い操作を受け付けない）
      UPDATE employees
        SET capabilities = (
              SELECT json_group_array(value) FROM json_each(employees.capabilities)
                WHERE value <> 'packages' AND value NOT LIKE 'service:%'),
            version = version + 1
        WHERE json_valid(capabilities)
          AND EXISTS (SELECT 1 FROM json_each(employees.capabilities)
                        WHERE value = 'packages' OR value LIKE 'service:%');

      -- プロジェクトで足した権限（承認の記録は申請の側に残る）
      DELETE FROM run_grants WHERE capability = 'packages' OR capability LIKE 'service:%';

      -- 開いている権限の申請と、CEOへの依頼を取り下げにする
      UPDATE ceo_requests
        SET status = 'withdrawn', version = version + 1,
            comment = 'AIDC の更新で、この権限を除いたため取り下げました（いまの柵では、通信先を足す指定を操作の確認で許します。Web は Web検索・閲覧の権限で読みます）',
            decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE status = 'open' AND id IN (
          SELECT ceo_request_id FROM permission_requests
            WHERE status IN ('open', 'escalated') AND ceo_request_id IS NOT NULL
              AND (capability = 'packages' OR capability LIKE 'service:%'));
      UPDATE permission_requests
        SET status = 'withdrawn',
            comment = 'AIDC の更新で、この権限を除いたため取り下げました',
            decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE status IN ('open', 'escalated') AND (capability = 'packages' OR capability LIKE 'service:%');

      -- 開いている外部サービスの閲覧と置き場の追加の申請を取り下げにする（承認済みの申請書は資料室に残す）
      UPDATE ceo_requests
        SET status = 'withdrawn', version = version + 1,
            comment = 'AIDC の更新で、この申請の種類を除いたため取り下げました（Web は Web検索・閲覧の権限で読み、いまの柵での通信は操作の確認で許します）',
            decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE kind = 'application' AND status = 'open' AND json_valid(data)
          AND coalesce(json_extract(data, '$.type'), 'service') IN ('service', 'registry');

      -- まだ実行していない操作の案と、雇用の下書きからも外す
      UPDATE proposals
        SET ops = (
          SELECT json_group_array(json(
                   CASE WHEN json_type(o.value, '$.capabilities') = 'array'
                     THEN json_set(o.value, '$.capabilities', json((
                       SELECT json_group_array(c.value) FROM json_each(o.value, '$.capabilities') c
                         WHERE c.value <> 'packages' AND c.value NOT LIKE 'service:%')))
                     ELSE o.value END))
            FROM json_each(proposals.ops) o)
        WHERE status = 'open' AND json_valid(ops) AND (ops LIKE '%"packages"%' OR ops LIKE '%"service:%');
      UPDATE form_drafts
        SET data = json_set(data, '$.form.capabilities', json((
              SELECT json_group_array(c.value) FROM json_each(form_drafts.data, '$.form.capabilities') c
                WHERE c.value <> 'packages' AND c.value NOT LIKE 'service:%')))
        WHERE kind = 'hire' AND json_valid(data) AND json_type(data, '$.form.capabilities') = 'array'
          AND (data LIKE '%"packages"%' OR data LIKE '%"service:%');
    `,
  },
  {
    version: 35,
    description:
      "AIの実行ごとに、実行の中で届いた利用枠の状態を残す（プロジェクトの利用枠の使い方を示すため。M20 段階C）",
    sql: `
      ALTER TABLE agent_runs ADD COLUMN usage TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 36,
    description: "素材棚：会社に登録した素材と、プロジェクトで使う素材（Q126、M21）",
    sql: `
      -- 素材。kind は unitypackage（.unitypackage のファイル）か folder（フォルダ）。path は元の場所（読むだけ）。
      -- size・mtime は登録したとき（か、CEOが「確かめた」とき）の控え。元が変わったかを示すのに使う
      CREATE TABLE assets (
        id         TEXT PRIMARY KEY,
        name       TEXT NOT NULL UNIQUE,
        kind       TEXT NOT NULL CHECK (kind IN ('unitypackage', 'folder')),
        path       TEXT NOT NULL UNIQUE,
        source     TEXT NOT NULL DEFAULT '',
        license    TEXT NOT NULL DEFAULT '',
        memo       TEXT NOT NULL DEFAULT '',
        size       INTEGER NOT NULL DEFAULT 0,
        mtime      TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        version    INTEGER NOT NULL DEFAULT 1
      ) STRICT;

      -- プロジェクトで使う素材（依頼したあとも変えられる）
      CREATE TABLE project_assets (
        project_id TEXT NOT NULL REFERENCES projects(id),
        asset_id   TEXT NOT NULL REFERENCES assets(id),
        added_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (project_id, asset_id)
      ) STRICT;
    `,
  },
  {
    version: 37,
    description:
      "AIの実行ごとに、サブエージェント（UltraCode のワークフロー）が使ったトークン数を残す（料金に入らないため。Q127、M22）",
    sql: `
      -- 記録のない実行（ワークフローを使わなかった実行と、前の版の実行）は NULL
      ALTER TABLE agent_runs ADD COLUMN subagent_tokens INTEGER;
    `,
  },
  {
    version: 38,
    description: "実機での確かめ：プロジェクトで使ってよい端末（Q128、M23）",
    sql: `
      -- 端末の印（UDID から作った sha256 の先頭12文字）の JSON の並び。空の並びなら部署は実機を使わない。
      -- UDID と端末の名前は保存しない
      ALTER TABLE projects ADD COLUMN devices TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    version: 39,
    description:
      "大きなプロジェクトの見やすさ：部長が勧める承認、資料の場所とCEO向けの印、依頼に添える資料、素材の分類（Q129、M24）",
    sql: `
      -- 部長が計画書で「CEOの承認を勧める」としたステップ。needs_approval はCEOが承認で選んだ結果のまま
      ALTER TABLE plan_steps ADD COLUMN approval_hint INTEGER NOT NULL DEFAULT 0;
      -- 作業フォルダの中の場所（docs/test/R5/結果.md など）。資料室のフォルダの表示に使う。場所のない資料は ''
      ALTER TABLE documents ADD COLUMN path TEXT NOT NULL DEFAULT '';
      -- CEOが判断や確認に使う資料（部長・CEOが付け外しし、CEOへの依頼に添えた資料には AIDC が付ける）
      ALTER TABLE documents ADD COLUMN for_ceo INTEGER NOT NULL DEFAULT 0;
      -- 今ある成果物は、提出したときの作業フォルダの中の場所から埋める
      UPDATE documents SET path = (
        SELECT s.file FROM task_submissions s WHERE s.document_id = documents.id ORDER BY s.created_at DESC LIMIT 1
      ) WHERE EXISTS (SELECT 1 FROM task_submissions s WHERE s.document_id = documents.id);
      -- CEOへの依頼に添えた資料（依頼のカードの「見る資料」）
      CREATE TABLE ceo_request_documents (
        request_id  TEXT NOT NULL REFERENCES ceo_requests(id) ON DELETE CASCADE,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        version     INTEGER NOT NULL,
        seq         INTEGER NOT NULL,
        PRIMARY KEY (request_id, document_id)
      ) STRICT;
      CREATE INDEX ceo_request_documents_doc ON ceo_request_documents(document_id);
      -- 素材の分類（キャラクター・背景・効果・音・UI など。自由に書ける）
      ALTER TABLE assets ADD COLUMN category TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 40,
    description: "オフィスのレイアウト：部署の部屋と、メンバーの席を保存する（Q133）",
    sql: `
      -- 部屋の番号（左から0）。解体した部署は NULL
      ALTER TABLE departments ADD COLUMN room INTEGER;
      -- 席の番号（列×3＋行）。部署に配属されたメンバーだけが持つ
      ALTER TABLE employees ADD COLUMN seat INTEGER;
      -- レイアウトの版（別の端末で先に変えられたことを見分ける）
      ALTER TABLE company ADD COLUMN office_version INTEGER NOT NULL DEFAULT 1;

      -- 今までの並びを引き継ぐ：部署は作った順に左から
      UPDATE departments SET room = (
        SELECT t.n FROM (
          SELECT id, row_number() OVER (ORDER BY sort, created_at, rowid) - 1 AS n FROM departments WHERE status = 'active'
        ) t WHERE t.id = departments.id
      ) WHERE status = 'active';
      -- メンバーは名前の読みの順に、前の行の左から（列の数は人数で決まる。16人目からは席がない）
      UPDATE employees SET seat = (
        SELECT (t.i % t.cols) * 3 + t.i / t.cols FROM (
          SELECT id,
                 row_number() OVER (PARTITION BY department_id ORDER BY kana, rowid) - 1 AS i,
                 max(3, min(5, (count(*) OVER (PARTITION BY department_id) + 2) / 3)) AS cols
            FROM employees WHERE status = 'active' AND position = 'member' AND department_id IS NOT NULL
        ) t WHERE t.id = employees.id AND t.i < 15
      ) WHERE status = 'active' AND position = 'member' AND department_id IS NOT NULL;

      CREATE UNIQUE INDEX departments_room ON departments(room) WHERE room IS NOT NULL;
      CREATE UNIQUE INDEX employees_seat ON employees(department_id, seat) WHERE seat IS NOT NULL;
    `,
  },
  {
    version: 41,
    description: "許可ルールと、サンドボックスの外で動かすコマンド、標準で試す（Q135〜Q137、M27）",
    sql: `
      -- 社員の操作を先に分けておく決まり。target_id は社員かプロジェクトの識別子（会社全体は ''）。
      -- kind は command（Bash のコマンドの書き方）と mcp（MCP の名前か「名前/操作」）
      CREATE TABLE permission_rules (
        id         TEXT PRIMARY KEY,
        scope      TEXT NOT NULL CHECK (scope IN ('company', 'employee', 'project')),
        target_id  TEXT NOT NULL DEFAULT '',
        kind       TEXT NOT NULL CHECK (kind IN ('command', 'mcp')),
        pattern    TEXT NOT NULL,
        -- mode は権限モードに従う（サンドボックスの外で動かすだけのときに使う）
        action     TEXT NOT NULL CHECK (action IN ('mode', 'allow', 'ask', 'deny')),
        -- サンドボックスの外で動かす（Claude Code の sandbox.excludedCommands）
        outside    INTEGER NOT NULL DEFAULT 0,
        sort       INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        UNIQUE (scope, target_id, kind, pattern)
      ) STRICT;
      -- 標準で試す道具（カンマ区切り。空ならすべて AIDC の道具）
      ALTER TABLE projects ADD COLUMN standard_trials TEXT NOT NULL DEFAULT '';
      -- 許可ルールの「確認」で届いた確認（毎回聞く）
      ALTER TABLE op_confirms ADD COLUMN by_rule INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    version: 42,
    description:
      "スキルとプラグインは初めから全員が使え、使わせないものを外す。MCP の操作の名前を覚える（Q125・Q135、M27 段階C）",
    sql: `
      -- MCP の操作の名前（社員が使ったときに Claude Code が返す一覧から覚える。設定や合言葉は持たない）。
      -- server は Claude Code での MCP の名前（プラグインの中のものは plugin:<プラグイン>:<名前>）
      CREATE TABLE mcp_tools (
        server    TEXT NOT NULL,
        tool      TEXT NOT NULL,
        last_seen TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        PRIMARY KEY (server, tool)
      ) STRICT;
      -- プラグインの中の MCP の名前（JSON の配列）
      ALTER TABLE claude_tools ADD COLUMN servers TEXT NOT NULL DEFAULT '[]';
      -- 役割で外したスキルとプラグイン（skill:<名前>・plugin:<id>）。tools には MCP だけを入れる
      ALTER TABLE roles ADD COLUMN tools_off TEXT NOT NULL DEFAULT '[]';
      -- CEOへの1回だけのお知らせ（閉じたら出さない）
      CREATE TABLE notices (
        id         TEXT PRIMARY KEY,
        kind       TEXT NOT NULL,
        body       TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        closed_at  TEXT
      ) STRICT;

      -- 使い始めている会社だけに、切り替えたことを知らせる
      INSERT INTO notices (id, kind, body)
        SELECT 'tools-default', 'tools-default',
               'Claude Code に入れたスキルとプラグインは、社員の全員が使える形に変わりました。社員ごとに外していたものは、外したままです。使わせないものは、設定 › ツールで外せます。'
         WHERE EXISTS (SELECT 1 FROM employees WHERE position IN ('manager', 'member'));
      -- スキルとプラグインは「許可」を持たない（社員ごとに外したもの＝tools_off はそのまま残す）
      UPDATE settings SET value = (SELECT coalesce(json_group_array(j.value), '[]') FROM json_each(settings.value) j WHERE j.value LIKE 'mcp:%')
       WHERE key = 'access.claudeTools' AND json_valid(value);
      UPDATE roles SET tools = (SELECT coalesce(json_group_array(j.value), '[]') FROM json_each(roles.tools) j WHERE j.value LIKE 'mcp:%')
       WHERE json_valid(tools);
      UPDATE employees SET capabilities = (
          SELECT coalesce(json_group_array(j.value), '[]') FROM json_each(employees.capabilities) j
           WHERE j.value NOT LIKE 'skill:%' AND j.value NOT LIKE 'plugin:%')
       WHERE json_valid(capabilities) AND (capabilities LIKE '%"skill:%' OR capabilities LIKE '%"plugin:%');
    `,
  },
  {
    version: 43,
    description: "権限プロンプトに答えるときに、一緒に変えた許可ルールを残す（Q135、M28 段階B）",
    sql: `
      -- 画面に示す文（「git push * を許可ルールに追加」など）。ルールそのものは permission_rules に入る
      ALTER TABLE op_confirms ADD COLUMN rule_text TEXT NOT NULL DEFAULT '';
    `,
  },
  {
    version: 44,
    description: "計画書のステップに、担当が使う権限を残す（Q138、M28 段階D）",
    sql: `
      -- JSON の配列。空は、書かれていない（前の版の計画書）
      ALTER TABLE plan_steps ADD COLUMN needs TEXT NOT NULL DEFAULT '';
      CREATE TRIGGER mask_plan_steps_needs_insert AFTER INSERT ON plan_steps WHEN aidc_mask(NEW.needs) IS NOT NEW.needs
      BEGIN UPDATE plan_steps SET needs = aidc_mask(needs) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_plan_steps_needs_update AFTER UPDATE OF needs ON plan_steps WHEN aidc_mask(NEW.needs) IS NOT NEW.needs
      BEGIN UPDATE plan_steps SET needs = aidc_mask(needs) WHERE rowid = NEW.rowid; END;
    `,
  },
  {
    version: 45,
    description: "社員が足したスキル・プラグイン・MCP と、依頼で渡すスキルの下書き（Q139、M28 段階E）",
    rebuild: true,
    sql: `
      -- CEOへの依頼に、導入の確認と、使う人の決定を足す
      CREATE TABLE ceo_requests_new (
        id            TEXT PRIMARY KEY,
        run_id        TEXT REFERENCES project_runs(id),
        department_id TEXT REFERENCES departments(id),
        from_id       TEXT NOT NULL REFERENCES employees(id),
        kind          TEXT NOT NULL CHECK (kind IN ('plan_review', 'stage_approval', 'completion_approval', 'question', 'report', 'decision', 'application', 'staffing', 'tool_install', 'tool_use')),
        title         TEXT NOT NULL,
        body          TEXT NOT NULL DEFAULT '',
        plan_id       TEXT REFERENCES plans(id),
        step_id       TEXT REFERENCES plan_steps(id),
        status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'returned', 'answered', 'acknowledged', 'withdrawn', 'decided', 'expired')),
        comment       TEXT NOT NULL DEFAULT '',
        options       TEXT NOT NULL DEFAULT '[]',
        choice        INTEGER,
        data          TEXT NOT NULL DEFAULT '{}',
        version       INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        decided_at    TEXT,
        tokens        INTEGER NOT NULL DEFAULT 0,
        decided_device TEXT
      ) STRICT;
      INSERT INTO ceo_requests_new (id, run_id, department_id, from_id, kind, title, body, plan_id, step_id, status, comment, options, choice, data, version, created_at, decided_at, tokens, decided_device)
        SELECT id, run_id, department_id, from_id, kind, title, body, plan_id, step_id, status, comment, options, choice, data, version, created_at, decided_at, tokens, decided_device FROM ceo_requests ORDER BY rowid;
      DROP TABLE ceo_requests;
      ALTER TABLE ceo_requests_new RENAME TO ceo_requests;
      -- 表を作り直すと、伏せるトリガーも消えるので作り直す（版12 と同じもの）
      CREATE TRIGGER mask_ceo_requests_insert AFTER INSERT ON ceo_requests WHEN aidc_mask(NEW.title) IS NOT NEW.title OR aidc_mask(NEW.body) IS NOT NEW.body OR aidc_mask(NEW.comment) IS NOT NEW.comment OR aidc_mask(NEW.options) IS NOT NEW.options OR aidc_mask(NEW.data) IS NOT NEW.data
      BEGIN UPDATE ceo_requests SET title = aidc_mask(title), body = aidc_mask(body), comment = aidc_mask(comment), options = aidc_mask(options), data = aidc_mask(data) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_ceo_requests_update AFTER UPDATE OF title, body, comment, options, data ON ceo_requests WHEN aidc_mask(NEW.title) IS NOT NEW.title OR aidc_mask(NEW.body) IS NOT NEW.body OR aidc_mask(NEW.comment) IS NOT NEW.comment OR aidc_mask(NEW.options) IS NOT NEW.options OR aidc_mask(NEW.data) IS NOT NEW.data
      BEGIN UPDATE ceo_requests SET title = aidc_mask(title), body = aidc_mask(body), comment = aidc_mask(comment), options = aidc_mask(options), data = aidc_mask(data) WHERE rowid = NEW.rowid; END;

      CREATE TABLE tool_installs (
        id            TEXT PRIMARY KEY,
        kind          TEXT NOT NULL CHECK (kind IN ('skill', 'plugin', 'mcp')),
        -- 入れたあとの権限の名前（plugin:<名前>@<置き場>・mcp:<名前>）
        capability    TEXT NOT NULL,
        name          TEXT NOT NULL,
        version       TEXT NOT NULL DEFAULT '',
        source        TEXT NOT NULL DEFAULT '',
        -- MCP のつなぎ方（JSON。合言葉は入れない）
        spec          TEXT NOT NULL DEFAULT '{}',
        -- CEO が許可した中身のしるしと、ファイルごとのしるし（JSON）
        digest        TEXT NOT NULL DEFAULT '',
        files         TEXT NOT NULL DEFAULT '{}',
        parts         TEXT NOT NULL DEFAULT '{}',
        -- 入っている場所（プラグイン。替わったことに気づくため）
        dir           TEXT NOT NULL DEFAULT '',
        research      TEXT,
        report        TEXT,
        status        TEXT NOT NULL,
        audience      TEXT NOT NULL DEFAULT '{}',
        run_id        TEXT REFERENCES project_runs (id),
        requested_by  TEXT NOT NULL,
        tester_id     TEXT,
        -- 版を替えるときの、前の記録
        previous_id   TEXT,
        note          TEXT NOT NULL DEFAULT '',
        revision      INTEGER NOT NULL DEFAULT 1,
        created_at    TEXT NOT NULL,
        installed_at  TEXT,
        removed_at    TEXT
      ) STRICT;
      CREATE INDEX tool_installs_capability ON tool_installs (capability, status);
      CREATE TRIGGER mask_tool_installs_insert AFTER INSERT ON tool_installs WHEN aidc_mask(NEW.research) IS NOT NEW.research OR aidc_mask(NEW.report) IS NOT NEW.report OR aidc_mask(NEW.note) IS NOT NEW.note
      BEGIN UPDATE tool_installs SET research = aidc_mask(research), report = aidc_mask(report), note = aidc_mask(note) WHERE rowid = NEW.rowid; END;
      CREATE TRIGGER mask_tool_installs_update AFTER UPDATE OF research, report, note ON tool_installs WHEN aidc_mask(NEW.research) IS NOT NEW.research OR aidc_mask(NEW.report) IS NOT NEW.report OR aidc_mask(NEW.note) IS NOT NEW.note
      BEGIN UPDATE tool_installs SET research = aidc_mask(research), report = aidc_mask(report), note = aidc_mask(note) WHERE rowid = NEW.rowid; END;
      -- 依頼で渡すスキルの下書き（作業フォルダの中のフォルダ。JSON の配列）
      ALTER TABLE tasks ADD COLUMN try_skills TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    version: 46,
    description: "CEO が自分で入れたスキル・プラグイン・MCP の使う人（Q125、M28 段階G）",
    sql: `
      -- 決めていないものは行がない（スキルとプラグインは全員、MCP は役割か社員に付けた人）
      CREATE TABLE tool_audiences (
        capability TEXT PRIMARY KEY,
        audience   TEXT NOT NULL,
        revision   INTEGER NOT NULL DEFAULT 1
      ) STRICT;
    `,
  },
];

export const LATEST_SCHEMA_VERSION = migrations.at(-1)?.version ?? 0;
