-- ContentMate edit service (Cloudflare D1). Apply with:
--   npx wrangler d1 execute contentmate-edit --remote --file=edit-worker/schema.sql
CREATE TABLE IF NOT EXISTS accounts (
  key        TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  credits    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS jobs (
  id             TEXT PRIMARY KEY,
  account_key    TEXT NOT NULL REFERENCES accounts(key),
  reel_id        TEXT,
  title          TEXT,
  script         TEXT,
  brief          TEXT,          -- JSON
  files          TEXT,          -- JSON [{name,type,size}]
  status         TEXT NOT NULL, -- uploading | queued | editing | ready | failed | cancelled
  credits_held   INTEGER NOT NULL DEFAULT 0,
  revision       INTEGER NOT NULL DEFAULT 0,
  revision_notes TEXT,
  output_key     TEXT,
  cost_usd       REAL,          -- what Claude actually cost, summed over runs
  error          TEXT,
  consent_at     TEXT,          -- when the doctor confirmed everyone on camera agreed
  claimed_at     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs (status, updated_at);
CREATE INDEX IF NOT EXISTS jobs_account ON jobs (account_key);

CREATE TABLE IF NOT EXISTS ledger (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  account_key TEXT NOT NULL,
  job_id      TEXT,
  delta       INTEGER NOT NULL,
  reason      TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
