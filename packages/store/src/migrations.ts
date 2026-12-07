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
];

export const LATEST_SCHEMA_VERSION = migrations.at(-1)?.version ?? 0;
