// Tables, created on open. Changes are additive: old columns and rows always stay readable.
import { installApplicationTracking } from '../application-tracking.mjs';
import { installAliasTable } from '../opportunity-aliases.mjs';
import { installResumeRouting } from '../resume-routing.mjs';

function addColumn(db, table, name, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some(column => column.name === name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
}
// Accounts come first: account security builds on these tables.
export function installAccounts(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS file_kinds(file_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('resume','cover')))"
  );
  db.exec(
    'CREATE TABLE IF NOT EXISTS file_trash(file_id TEXT PRIMARY KEY, user_id TEXT NOT NULL, deleted_at INTEGER NOT NULL)'
  );
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, salt TEXT NOT NULL,
      password_hash TEXT NOT NULL, preferences TEXT NOT NULL DEFAULT '{}');
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), csrf TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS auth_attempts (at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), company TEXT NOT NULL,
      title TEXT NOT NULL, location TEXT NOT NULL, url TEXT NOT NULL, notes TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS jobs_owner ON jobs(user_id);
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), name TEXT NOT NULL,
      format TEXT NOT NULL, size INTEGER NOT NULL, sha256 TEXT NOT NULL, created INTEGER NOT NULL, bytes BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS files_owner ON files(user_id);`);
  addColumn(db, 'users', 'role', "TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('member','admin'))");
  db.exec(`CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
    INSERT OR IGNORE INTO settings VALUES ('registration_open', 0);`);
}

export function installTables(db, now) {
  addColumn(db, 'jobs', 'jd', "TEXT NOT NULL DEFAULT ''");
  db.exec(`CREATE TABLE IF NOT EXISTS resume_text (file_id TEXT PRIMARY KEY REFERENCES files(id), user_id TEXT NOT NULL REFERENCES users(id), text TEXT NOT NULL, text_hash TEXT NOT NULL, pages INTEGER, parser TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS active_resume (user_id TEXT PRIMARY KEY REFERENCES users(id), file_id TEXT NOT NULL REFERENCES files(id));
    CREATE TABLE IF NOT EXISTS catalogue (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL);`);
  installResumeRouting(db);
  installApplicationTracking(db);
  db.exec(`CREATE TABLE IF NOT EXISTS application_plans (job_id TEXT PRIMARY KEY REFERENCES jobs(id), user_id TEXT NOT NULL REFERENCES users(id), channel TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pdf_reviews (file_id TEXT PRIMARY KEY REFERENCES files(id), user_id TEXT NOT NULL REFERENCES users(id), pages INTEGER NOT NULL, session_key TEXT NOT NULL, viewed INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS materials (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), job_id TEXT NOT NULL REFERENCES jobs(id), fingerprint TEXT NOT NULL, snapshot TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(user_id,job_id,fingerprint));
    CREATE TABLE IF NOT EXISTS submissions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), job_id TEXT NOT NULL REFERENCES jobs(id), channel TEXT NOT NULL, material_id TEXT NOT NULL REFERENCES materials(id), submitted_date TEXT NOT NULL, receipt TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(user_id,job_id,channel));`);
  // Additive migration: externally completed applications need not have a local material version.
  db.exec(`CREATE TABLE IF NOT EXISTS submission_confirmations (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), job_id TEXT NOT NULL REFERENCES jobs(id),
    channel TEXT NOT NULL, submitted_date TEXT NOT NULL, receipt TEXT NOT NULL, source TEXT NOT NULL,
    school_snapshot TEXT, created INTEGER NOT NULL, request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
    UNIQUE(user_id,job_id,channel), UNIQUE(user_id,request_id));`);
  db.exec(`CREATE TABLE IF NOT EXISTS portal_submission_observations (
    user_id TEXT NOT NULL REFERENCES users(id),school_id TEXT NOT NULL,job_id TEXT NOT NULL REFERENCES jobs(id),
    submission_id TEXT NOT NULL,snapshot TEXT NOT NULL,first_observed INTEGER NOT NULL,last_observed INTEGER NOT NULL,
    evidence TEXT NOT NULL,last_evidence TEXT NOT NULL,PRIMARY KEY(user_id,school_id));`);
  for (const [name, type] of [
    ['withdrawn', 'INTEGER NOT NULL DEFAULT 0'],
    ['revision', 'INTEGER NOT NULL DEFAULT 0'],
    ['timezone_offset', 'INTEGER'],
    // Material version linked by 3.5.2; no longer written, still read for old records.
    ['material_id', 'TEXT'],
    // File names of the resume / cover letter actually sent (prepared outside Career Queue).
    ['resume_name', "TEXT NOT NULL DEFAULT ''"],
    ['cover_name', "TEXT NOT NULL DEFAULT ''"]
  ])
    addColumn(db, 'submission_confirmations', name, type);
  db.exec(`CREATE TABLE IF NOT EXISTS confirmation_changes (
    id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),job_id TEXT NOT NULL REFERENCES jobs(id),
    confirmation_id TEXT NOT NULL REFERENCES submission_confirmations(id),revision INTEGER NOT NULL,
    action TEXT NOT NULL,before_snapshot TEXT NOT NULL,after_snapshot TEXT NOT NULL,reason TEXT NOT NULL,actor TEXT NOT NULL,
    created INTEGER NOT NULL,request_id TEXT NOT NULL,request_hash TEXT NOT NULL,
    UNIQUE(user_id,request_id),UNIQUE(confirmation_id,revision));`);
  addColumn(db, 'submissions', 'request_id', 'TEXT');
  addColumn(db, 'submissions', 'request_hash', 'TEXT');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS submissions_request ON submissions(user_id,request_id);
    CREATE TABLE IF NOT EXISTS submission_corrections (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), job_id TEXT NOT NULL REFERENCES jobs(id),
      submission_id TEXT NOT NULL REFERENCES submissions(id), revision INTEGER NOT NULL, request_id TEXT NOT NULL,
      before_snapshot TEXT NOT NULL, after_snapshot TEXT NOT NULL, reason TEXT NOT NULL, actor TEXT NOT NULL, created INTEGER NOT NULL,
      UNIQUE(user_id,request_id), UNIQUE(submission_id,revision));`);
  db.exec(
    `CREATE TABLE IF NOT EXISTS generated_resumes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), job_id TEXT NOT NULL REFERENCES jobs(id), fingerprint TEXT NOT NULL, pdf_id TEXT NOT NULL REFERENCES files(id), docx_id TEXT NOT NULL REFERENCES files(id), snapshot TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE(user_id,job_id,fingerprint));`
  );
  db.exec(`CREATE TABLE IF NOT EXISTS school_links (user_id TEXT NOT NULL REFERENCES users(id), school_id TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES jobs(id), snapshot TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(user_id,school_id), UNIQUE(user_id,job_id));
    CREATE TABLE IF NOT EXISTS school_imports (user_id TEXT NOT NULL REFERENCES users(id), request_id TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(user_id,request_id));`);
  db.exec(`CREATE TABLE IF NOT EXISTS school_changes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), school_id TEXT NOT NULL,
    action TEXT NOT NULL, before_snapshot TEXT NOT NULL, after_snapshot TEXT NOT NULL, reason TEXT NOT NULL, actor TEXT NOT NULL, created INTEGER NOT NULL,
    request_id TEXT NOT NULL, request_hash TEXT NOT NULL, UNIQUE(user_id,request_id));
    CREATE INDEX IF NOT EXISTS school_changes_owner_school ON school_changes(user_id,school_id);
    CREATE TABLE IF NOT EXISTS school_submission_sources (submission_id TEXT PRIMARY KEY REFERENCES submissions(id), user_id TEXT NOT NULL REFERENCES users(id),
      school_id TEXT NOT NULL, snapshot TEXT NOT NULL, basis TEXT NOT NULL, captured INTEGER NOT NULL);`);
  db.exec(`CREATE TABLE IF NOT EXISTS migration_receipts (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
    source_key TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES jobs(id), fingerprint TEXT NOT NULL, snapshot TEXT NOT NULL,
    created INTEGER NOT NULL, UNIQUE(user_id,source_key));`);
  db.exec(
    'CREATE TABLE IF NOT EXISTS application_preparation (job_id TEXT PRIMARY KEY REFERENCES jobs(id), user_id TEXT NOT NULL REFERENCES users(id), revision INTEGER NOT NULL, notes TEXT NOT NULL, basis TEXT NOT NULL, reviewed INTEGER NOT NULL, updated INTEGER NOT NULL)'
  );
  db.exec(
    'CREATE TABLE IF NOT EXISTS question_drafts (job_id TEXT PRIMARY KEY REFERENCES jobs(id), user_id TEXT NOT NULL REFERENCES users(id), revision INTEGER NOT NULL, basis TEXT NOT NULL, snapshot TEXT NOT NULL, updated INTEGER NOT NULL)'
  );
  addColumn(db, 'jobs', 'hidden', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'jobs', 'returned', 'INTEGER NOT NULL DEFAULT 0');
  db.exec(
    'CREATE TABLE IF NOT EXISTS school_official_cache (user_id TEXT NOT NULL REFERENCES users(id),school_id TEXT NOT NULL,source_hash TEXT NOT NULL,payload TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(user_id,school_id))'
  );
  db.exec(
    'CREATE TABLE IF NOT EXISTS school_opportunities (user_id TEXT NOT NULL REFERENCES users(id),school_id TEXT NOT NULL,snapshot TEXT NOT NULL,updated INTEGER NOT NULL,PRIMARY KEY(user_id,school_id))'
  );
  db.exec(
    'CREATE TABLE IF NOT EXISTS question_history (job_id TEXT NOT NULL REFERENCES jobs(id), user_id TEXT NOT NULL REFERENCES users(id), revision INTEGER NOT NULL, basis TEXT NOT NULL, snapshot TEXT NOT NULL, updated INTEGER NOT NULL, archived INTEGER NOT NULL, PRIMARY KEY(job_id,revision))'
  );
  // Which Notion page holds each application, and the content last pushed there.
  db.exec(
    'CREATE TABLE IF NOT EXISTS notion_sync (user_id TEXT NOT NULL REFERENCES users(id), job_id TEXT NOT NULL REFERENCES jobs(id), page_id TEXT NOT NULL, hash TEXT NOT NULL, synced INTEGER NOT NULL, PRIMARY KEY(user_id,job_id))'
  );
  // History tables of the removed in-app material tools (3.x); kept so old rows stay readable.
  db.exec(`CREATE TABLE IF NOT EXISTS offline_packets(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),created INTEGER NOT NULL,snapshot TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS offline_results(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),packet_id TEXT NOT NULL REFERENCES offline_packets(id),job_id TEXT NOT NULL REFERENCES jobs(id),fingerprint TEXT NOT NULL,created INTEGER NOT NULL,snapshot TEXT NOT NULL,UNIQUE(user_id,packet_id,job_id,fingerprint));`);
  installAliasTable(db);
  // Record the association known at upgrade, never claim it existed at the submission date.
  db.prepare(
    `INSERT OR IGNORE INTO school_submission_sources
    SELECT s.id,s.user_id,l.school_id,l.snapshot,'existing-association',? FROM submissions s
    JOIN school_links l ON l.user_id=s.user_id AND l.job_id=s.job_id WHERE s.channel='school'`
  ).run(now());
}
