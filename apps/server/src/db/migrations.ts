import type { AppDb } from './database.js';

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial_14_tables',
    sql: `
      CREATE TABLE IF NOT EXISTS banks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL DEFAULT 'local',
        name TEXT NOT NULL,
        source_file_name TEXT,
        question_count INTEGER NOT NULL DEFAULT 0,
        pinned INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        group_id INTEGER REFERENCES banks(id) ON DELETE SET NULL,
        is_group INTEGER NOT NULL DEFAULT 0,
        accent_color TEXT,
        note TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_banks_owner ON banks(owner_id, archived, pinned DESC, sort_order ASC);
      CREATE INDEX IF NOT EXISTS idx_banks_group ON banks(owner_id, group_id);

      CREATE TABLE IF NOT EXISTS questions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL DEFAULT 'local',
        bank_id INTEGER NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
        order_in_bank INTEGER NOT NULL DEFAULT 0,
        chapter TEXT,
        type TEXT NOT NULL DEFAULT 'SINGLE',
        subtype TEXT,
        case_group_id TEXT,
        stem TEXT NOT NULL,
        shared_stem TEXT,
        shared_options_json TEXT NOT NULL DEFAULT '[]',
        options_json TEXT NOT NULL DEFAULT '[]',
        source_page INTEGER,
        answer TEXT,
        original_answer TEXT,
        ai_answer TEXT,
        answer_verified INTEGER NOT NULL DEFAULT 0,
        deep_solved INTEGER NOT NULL DEFAULT 0,
        minimal_solved INTEGER NOT NULL DEFAULT 0,
        analysis TEXT,
        ai_generated INTEGER NOT NULL DEFAULT 0,
        confidence INTEGER,
        agreement TEXT,
        dissent_json TEXT NOT NULL DEFAULT '[]',
        ask_chat_json TEXT NOT NULL DEFAULT '[]',
        notes_json TEXT NOT NULL DEFAULT '[]',
        images_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_questions_bank ON questions(owner_id, bank_id, order_in_bank ASC);
      CREATE INDEX IF NOT EXISTS idx_questions_case ON questions(owner_id, bank_id, case_group_id);

      CREATE TABLE IF NOT EXISTS study_progress (
        owner_id TEXT NOT NULL DEFAULT 'local',
        bank_id INTEGER NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
        mode TEXT NOT NULL,
        filter_hash TEXT NOT NULL DEFAULT '',
        filter_json TEXT NOT NULL DEFAULT '{}',
        current_index INTEGER NOT NULL DEFAULT 0,
        round_id TEXT NOT NULL,
        locked_question_ids_json TEXT NOT NULL DEFAULT '[]',
        random_order_json TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, bank_id, mode, filter_hash)
      );

      CREATE TABLE IF NOT EXISTS exam_runs (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL DEFAULT 'local',
        bank_id INTEGER NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
        bank_name TEXT NOT NULL,
        filter_json TEXT NOT NULL DEFAULT '{}',
        question_ids_json TEXT NOT NULL DEFAULT '[]',
        answers_json TEXT NOT NULL DEFAULT '{}',
        status TEXT NOT NULL DEFAULT 'IN_PROGRESS',
        total_count INTEGER NOT NULL DEFAULT 0,
        graded_count INTEGER NOT NULL DEFAULT 0,
        correct_count INTEGER NOT NULL DEFAULT 0,
        score REAL NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        submitted_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_exam_runs_owner ON exam_runs(owner_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS attempt_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL DEFAULT 'local',
        bank_id INTEGER NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
        question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
        mode TEXT NOT NULL,
        user_answer TEXT NOT NULL DEFAULT '',
        correct INTEGER NOT NULL DEFAULT 0,
        correct_known INTEGER NOT NULL DEFAULT 1,
        self_rated INTEGER NOT NULL DEFAULT 0,
        run_id TEXT,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        answered_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_attempts_owner_time ON attempt_records(owner_id, answered_at DESC);
      CREATE INDEX IF NOT EXISTS idx_attempts_run ON attempt_records(owner_id, run_id, question_id);
      CREATE INDEX IF NOT EXISTS idx_attempts_question ON attempt_records(owner_id, question_id, answered_at DESC);

      CREATE TABLE IF NOT EXISTS wrong_records (
        owner_id TEXT NOT NULL DEFAULT 'local',
        question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
        bank_id INTEGER NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
        wrong_count INTEGER NOT NULL DEFAULT 1,
        last_wrong_at INTEGER NOT NULL,
        mastered INTEGER NOT NULL DEFAULT 0,
        flagged INTEGER NOT NULL DEFAULT 0,
        rebrush_failed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (owner_id, question_id)
      );
      CREATE INDEX IF NOT EXISTS idx_wrong_owner_bank ON wrong_records(owner_id, bank_id, mastered, flagged);

      CREATE TABLE IF NOT EXISTS favorites (
        owner_id TEXT NOT NULL DEFAULT 'local',
        question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
        bank_id INTEGER NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, question_id)
      );

      CREATE TABLE IF NOT EXISTS kill_records (
        owner_id TEXT NOT NULL DEFAULT 'local',
        question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
        bank_id INTEGER NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
        killed_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, question_id)
      );

      CREATE TABLE IF NOT EXISTS llm_providers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL DEFAULT 'local',
        name TEXT NOT NULL,
        base_url TEXT NOT NULL,
        api_key TEXT NOT NULL,
        model TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        is_primary INTEGER NOT NULL DEFAULT 0,
        supports_vision INTEGER NOT NULL DEFAULT 0,
        temperature REAL,
        request_params_json TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_providers_owner ON llm_providers(owner_id, is_primary DESC, created_at ASC);

      CREATE TABLE IF NOT EXISTS import_jobs (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL DEFAULT 'local',
        bank_name TEXT NOT NULL,
        source_name TEXT,
        target_bank_id INTEGER REFERENCES banks(id) ON DELETE SET NULL,
        stage TEXT NOT NULL DEFAULT 'PENDING',
        source_mode TEXT NOT NULL DEFAULT 'AI',
        extract_images INTEGER NOT NULL DEFAULT 0,
        ocr_total INTEGER NOT NULL DEFAULT 0,
        ocr_done INTEGER NOT NULL DEFAULT 0,
        total_units INTEGER NOT NULL DEFAULT 0,
        done_units INTEGER NOT NULL DEFAULT 0,
        parsed_count INTEGER NOT NULL DEFAULT 0,
        raw_text_path TEXT,
        ocr_pages_path TEXT,
        parsed_path TEXT,
        images_stage_dir TEXT,
        parse_report_json TEXT,
        stream_tail TEXT,
        cache_hit_tokens INTEGER NOT NULL DEFAULT 0,
        cache_miss_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        message TEXT,
        error_message TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_import_jobs_owner ON import_jobs(owner_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS generate_jobs (
        owner_id TEXT NOT NULL DEFAULT 'local',
        bank_id INTEGER NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
        stage TEXT NOT NULL DEFAULT 'IDLE',
        scope TEXT NOT NULL DEFAULT 'MISSING',
        chapters_json TEXT NOT NULL DEFAULT '[]',
        concurrency INTEGER NOT NULL DEFAULT 3,
        reasoning_effort TEXT NOT NULL DEFAULT 'low',
        use_three_ministries INTEGER NOT NULL DEFAULT 0,
        total INTEGER NOT NULL DEFAULT 0,
        done INTEGER NOT NULL DEFAULT 0,
        ok INTEGER NOT NULL DEFAULT 0,
        fail INTEGER NOT NULL DEFAULT 0,
        cache_hit_tokens INTEGER NOT NULL DEFAULT 0,
        cache_miss_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        message TEXT,
        error_message TEXT,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, bank_id)
      );

      CREATE TABLE IF NOT EXISTS ai_usage_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id TEXT NOT NULL DEFAULT 'local',
        call_id TEXT NOT NULL,
        task_id TEXT,
        provider_id INTEGER,
        provider_name TEXT NOT NULL,
        model TEXT NOT NULL,
        category TEXT NOT NULL,
        cache_hit_tokens INTEGER NOT NULL DEFAULT 0,
        cache_miss_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_ai_usage_owner_time ON ai_usage_records(owner_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS study_daily_durations (
        owner_id TEXT NOT NULL DEFAULT 'local',
        day_key TEXT NOT NULL,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, day_key)
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        owner_id TEXT NOT NULL DEFAULT 'local',
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, key)
      );
    `,
  },
  {
    version: 2,
    name: '002_generate_jobs_completed_ids',
    sql: `
      ALTER TABLE generate_jobs ADD COLUMN completed_ids_json TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    version: 3,
    name: '003_providers_wire_api',
    sql: `
      ALTER TABLE llm_providers ADD COLUMN wire_api TEXT NOT NULL DEFAULT 'chat_completions';
    `,
  },
  {
    version: 4,
    name: '004_generate_jobs_conflict_count',
    sql: `
      ALTER TABLE generate_jobs ADD COLUMN conflict_count INTEGER NOT NULL DEFAULT 0;
      UPDATE generate_jobs
      SET conflict_count = (
        SELECT COUNT(*)
        FROM questions
        WHERE questions.owner_id = generate_jobs.owner_id
          AND questions.bank_id = generate_jobs.bank_id
          AND questions.ai_generated = 1
          AND questions.answer_verified = 0
          AND questions.original_answer IS NOT NULL
      );
    `,
  },
  {
    version: 5,
    name: '005_llm_providers_custom_pricing',
    sql: `
      ALTER TABLE llm_providers ADD COLUMN price_hit_per_m REAL;
      ALTER TABLE llm_providers ADD COLUMN price_miss_per_m REAL;
      ALTER TABLE llm_providers ADD COLUMN price_out_per_m REAL;
    `,
  },
  {
    version: 6,
    name: '006_p0_reliability_columns',
    sql: `
      ALTER TABLE attempt_records ADD COLUMN assisted INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE exam_runs ADD COLUMN current_index INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE questions ADD COLUMN analysis_prev TEXT;
      ALTER TABLE generate_jobs ADD COLUMN failed_ids_json TEXT NOT NULL DEFAULT '[]';
    `,
  },
];

export function runMigrations(db: AppDb): number {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);

  const appliedRows = db.prepare('SELECT version FROM schema_migrations').all() as {
    version: number;
  }[];
  const applied = new Set(appliedRows.map((r) => r.version));

  let count = 0;
  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.prepare(
        'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
      ).run(m.version, m.name, Date.now());
    });
    count++;
  }
  return count;
}
