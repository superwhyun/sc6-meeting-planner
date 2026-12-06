import { mkdirSync } from "node:fs"
import path from "node:path"
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite"

/**
 * SQLite 저장소. Node 22 내장 node:sqlite(DatabaseSync)를 사용한다(별도 네이티브 모듈 없음).
 * 번들러가 내장 모듈을 해석하지 않도록 process.getBuiltinModule로 런타임 로드한다.
 * 데이터 위치: MEETING_WORKFLOW_DATA_DIR 또는 <repo>/data/meeting-workflow (public/ 밖, .gitignore 대상).
 */

export type Db = DatabaseSyncType

export function dataDir(): string {
  const dir = process.env.MEETING_WORKFLOW_DATA_DIR ?? path.join(process.cwd(), "data", "meeting-workflow")
  const resolved = path.resolve(dir)
  if (resolved.split(path.sep).includes("public")) throw new Error("회의 데이터는 public/ 아래에 둘 수 없습니다")
  return resolved
}

const MIGRATIONS: string[] = [
  `
  CREATE TABLE meetings (
    id TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  `,
  // 2: 얇은 Hermes 경로 — 회의 입력 파일, Hermes 작업(job), 반환 산출물, worker 상태
  `
  CREATE TABLE meeting_inputs (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id),
    original_name TEXT NOT NULL,
    ext TEXT NOT NULL,
    stored_rel_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    note TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE agent_jobs (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id),
    task TEXT NOT NULL,
    instruction TEXT NOT NULL,
    input_ids TEXT NOT NULL,
    parent_job_id TEXT REFERENCES agent_jobs(id),
    status TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','needs_clarification','failed','cancelled','interrupted','unknown_execution')),
    request_hash TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    hermes_session_id TEXT NOT NULL,
    hermes_run_id TEXT,
    hermes_base_url TEXT,
    attempts INTEGER NOT NULL DEFAULT 0,
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    timeout_seconds INTEGER NOT NULL,
    lease_owner TEXT,
    lease_expires_at TEXT,
    result_raw TEXT,
    result TEXT,
    error TEXT,
    unknown_reviewed_at TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX idx_agent_jobs_meeting ON agent_jobs(meeting_id, created_at);
  CREATE INDEX idx_agent_jobs_status ON agent_jobs(status, created_at);
  CREATE TABLE agent_job_events (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES agent_jobs(id),
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    detail TEXT NOT NULL
  );
  CREATE INDEX idx_agent_job_events ON agent_job_events(job_id, at);
  CREATE TABLE agent_artifacts (
    id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES agent_jobs(id),
    meeting_id TEXT NOT NULL REFERENCES meetings(id),
    task TEXT NOT NULL,
    file_name TEXT NOT NULL,
    stored_rel_path TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    template_id TEXT,
    checks TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_agent_artifacts_meeting ON agent_artifacts(meeting_id, created_at);
  CREATE TABLE worker_heartbeats (
    worker_id TEXT PRIMARY KEY,
    pid INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    heartbeat_at TEXT NOT NULL
  );
  `,
  // Migration slots stay compatible with existing installations; old tables and columns are retained there.
  `CREATE TRIGGER agent_jobs_prompt_immutable BEFORE UPDATE OF instruction, input_ids ON agent_jobs
   BEGIN SELECT RAISE(ABORT, 'job prompt snapshot is immutable'); END;`,
  `ALTER TABLE agent_jobs ADD COLUMN artifact_ids TEXT NOT NULL DEFAULT '[]';
   DROP TRIGGER agent_jobs_prompt_immutable;
   CREATE TRIGGER agent_jobs_prompt_immutable BEFORE UPDATE OF instruction, input_ids, artifact_ids ON agent_jobs
   BEGIN SELECT RAISE(ABORT, 'job prompt snapshot is immutable'); END;`,
  `ALTER TABLE agent_jobs ADD COLUMN meeting_snapshot TEXT;`,
  `ALTER TABLE agent_jobs ADD COLUMN reasoning_effort TEXT NOT NULL DEFAULT '';`,
  `
  CREATE TABLE work_item_sources (
    group_key TEXT PRIMARY KEY,
    spreadsheet_url TEXT NOT NULL,
    spreadsheet_id TEXT NOT NULL,
    sheet_name TEXT NOT NULL,
    synced_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE work_items (
    id TEXT PRIMARY KEY,
    group_key TEXT NOT NULL,
    row_order INTEGER NOT NULL,
    project_id TEXT NOT NULL,
    reference TEXT NOT NULL,
    short_id TEXT NOT NULL,
    acronym TEXT NOT NULL,
    title TEXT NOT NULL,
    short_title TEXT NOT NULL,
    developing_committee TEXT NOT NULL,
    stage TEXT NOT NULL,
    stage_date TEXT NOT NULL,
    timeframe TEXT NOT NULL,
    target_date TEXT NOT NULL,
    limit_date TEXT NOT NULL,
    cancellation_date TEXT NOT NULL,
    registration_date TEXT NOT NULL,
    two_year_deadline TEXT NOT NULL,
    three_year_deadline TEXT NOT NULL,
    due_date TEXT NOT NULL,
    next_plan TEXT NOT NULL,
    deliverable TEXT NOT NULL,
    latest_doc TEXT NOT NULL,
    project_link TEXT NOT NULL,
    osd_link TEXT NOT NULL,
    project_editor TEXT NOT NULL,
    project_leader TEXT NOT NULL,
    leaders_json TEXT NOT NULL,
    raw_json TEXT NOT NULL,
    synced_at TEXT NOT NULL
  );
  CREATE INDEX idx_work_items_group ON work_items(group_key, row_order);
  CREATE TABLE meeting_work_items (
    meeting_id TEXT NOT NULL REFERENCES meetings(id),
    work_item_id TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'auto',
    status TEXT NOT NULL DEFAULT '',
    decision_note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (meeting_id, work_item_id)
  );
  `,
  // Input Contribution 탭: Work Item별 제출 파일과 Work Item 외 문서(제목·제출자)
  `
  CREATE TABLE meeting_contributions (
    id TEXT PRIMARY KEY,
    meeting_id TEXT NOT NULL REFERENCES meetings(id),
    work_item_id TEXT,
    title TEXT NOT NULL DEFAULT '',
    submitter_name TEXT NOT NULL DEFAULT '',
    submitter_email TEXT NOT NULL DEFAULT '',
    input_id TEXT NOT NULL REFERENCES meeting_inputs(id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_meeting_contributions_meeting ON meeting_contributions(meeting_id, created_at);
  `,
  // 기고서 번호 고정: 고정된 번호(시작 번호 기준 정수). NULL이면 화면 순서대로 매긴다.
  `
  ALTER TABLE meeting_contributions ADD COLUMN fixed_no INTEGER;
  `,
  // 기고서 구분: 'input' (Input Contribution 탭) 또는 'output' (Meeting Minutes 탭 결과문서)
  `
  ALTER TABLE meeting_contributions ADD COLUMN kind TEXT NOT NULL DEFAULT 'input';
  `,
  // 그 밖의 기고서(또는 개별 기고서)별 회의 논의·결정 메모
  `
  ALTER TABLE meeting_contributions ADD COLUMN decision_note TEXT NOT NULL DEFAULT '';
  `,
  // 리에종 대표 명단: Work Items와 같은 구글 시트의 별도 탭(기본 "Liaison Reps")에서 읽는다.
  `
  ALTER TABLE work_item_sources ADD COLUMN liaison_sheet_name TEXT NOT NULL DEFAULT 'Liaison Reps';
  ALTER TABLE work_item_sources ADD COLUMN liaison_synced_at TEXT;
  ALTER TABLE work_item_sources ADD COLUMN liaison_error TEXT NOT NULL DEFAULT '';
  CREATE TABLE liaison_reps (
    group_key TEXT NOT NULL,
    row_order INTEGER NOT NULL,
    name TEXT NOT NULL,
    liaison_to TEXT NOT NULL,
    topic TEXT NOT NULL,
    raw_json TEXT NOT NULL,
    PRIMARY KEY (group_key, row_order)
  );
  `,
  // 프로젝트 에디터 명단: 그룹이 맡은 전체 표준(발간된 것 포함)의 현재 에디터. 같은 시트의 별도 탭(기본 "Project Editors").
  `
  ALTER TABLE work_item_sources ADD COLUMN editors_sheet_name TEXT NOT NULL DEFAULT 'Project Editors';
  ALTER TABLE work_item_sources ADD COLUMN editors_synced_at TEXT;
  ALTER TABLE work_item_sources ADD COLUMN editors_error TEXT NOT NULL DEFAULT '';
  CREATE TABLE project_editors (
    group_key TEXT NOT NULL,
    row_order INTEGER NOT NULL,
    designation TEXT NOT NULL,
    name TEXT NOT NULL,
    title TEXT NOT NULL,
    PRIMARY KEY (group_key, row_order)
  );
  `,
  // 기고서 수동 번호: 이미 다른 경로로 번호를 받은 기고서. 자동 번호는 이 번호를 건너뛴다.
  `
  ALTER TABLE meeting_contributions ADD COLUMN manual_no INTEGER;
  `,
  `
  ALTER TABLE agent_jobs ADD COLUMN generation_mode TEXT CHECK (generation_mode IN ('draft', 'final'));
  ALTER TABLE agent_jobs ADD COLUMN draft_retry INTEGER NOT NULL DEFAULT 0;
  `,
  `ALTER TABLE meeting_work_items ADD COLUMN output_number_excluded INTEGER NOT NULL DEFAULT 0;`,
]

const cache = globalThis as unknown as { __meetingWorkflowDb?: Map<string, Db> }

export function getDb(): Db {
  const dir = dataDir()
  cache.__meetingWorkflowDb ??= new Map()
  const existing = cache.__meetingWorkflowDb.get(dir)
  if (existing) return existing

  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const { DatabaseSync } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite")
  const db = new DatabaseSync(path.join(dir, "meeting-workflow.sqlite"))
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;")
  db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)")
  const applied = new Set((db.prepare("SELECT version FROM schema_migrations").all() as Array<{ version: number }>).map((r) => r.version))
  MIGRATIONS.forEach((sql, i) => {
    const version = i + 1
    if (applied.has(version)) return
    transaction(db, () => {
      db.exec(sql)
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(version, new Date().toISOString())
    })
  })
  cache.__meetingWorkflowDb.set(dir, db)
  return db
}

/** 테스트에서 "서버 재시작"을 흉내내기 위해 연결을 닫고 캐시를 비운다. */
export function closeDb(): void {
  for (const db of cache.__meetingWorkflowDb?.values() ?? []) db.close()
  cache.__meetingWorkflowDb?.clear()
}

export function transaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE")
  try {
    const result = fn()
    db.exec("COMMIT")
    return result
  } catch (e) {
    db.exec("ROLLBACK")
    throw e
  }
}
