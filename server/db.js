'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS countries (
  code TEXT PRIMARY KEY,            -- ISO 3166-1 alpha-2
  name TEXT NOT NULL,
  numeric_id TEXT,                  -- id used by the globe's map data
  status TEXT NOT NULL DEFAULT 'alive' CHECK (status IN ('alive','eliminated')),
  eliminated_day INTEGER,
  starting_tiles INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tiles (
  id INTEGER PRIMARY KEY,
  home_code TEXT NOT NULL REFERENCES countries(code),
  owner_code TEXT REFERENCES countries(code),   -- NULL = neutral
  defence REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS tiles_owner ON tiles(owner_code);

CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  country_code TEXT NOT NULL REFERENCES countries(code),
  created_at INTEGER NOT NULL,
  last_action_at INTEGER NOT NULL DEFAULT 0
);

-- Every player action. Participation, active attackers/defenders come from here.
CREATE TABLE IF NOT EXISTS actions (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  player_id TEXT NOT NULL,
  country_code TEXT NOT NULL,       -- the acting player's country
  kind TEXT NOT NULL CHECK (kind IN ('attack','reinforce')),
  target_code TEXT                  -- attacked country (NULL = neutral) or reinforced country
);
CREATE INDEX IF NOT EXISTS actions_ts ON actions(ts);

-- Every resolved battle.
CREATE TABLE IF NOT EXISTS battles (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  player_id TEXT NOT NULL,
  attacker_code TEXT NOT NULL,
  defender_code TEXT,               -- NULL = neutral tile
  tile_id INTEGER NOT NULL,
  attacker_won INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS battles_ts ON battles(ts);
CREATE INDEX IF NOT EXISTS battles_def ON battles(defender_code, attacker_won);

-- Permanent history. day is the PRIMARY KEY: a second elimination for the same day cannot be written.
CREATE TABLE IF NOT EXISTS eliminations (
  day INTEGER PRIMARY KEY,
  outcome TEXT NOT NULL CHECK (outcome IN ('eliminated','no_contest')),
  country_code TEXT UNIQUE,
  cycle_start INTEGER NOT NULL,
  cycle_end INTEGER NOT NULL,
  processed_at INTEGER NOT NULL,
  final_score INTEGER,              -- hundredths of a point
  final_rank INTEGER,
  countries_in_cycle INTEGER NOT NULL,
  territory_pct REAL,
  defenders_total INTEGER,
  top_attackers TEXT,               -- JSON [{code,name,wins}]
  stats TEXT NOT NULL               -- JSON: full standings used for the decision
);

CREATE TABLE IF NOT EXISTS score_snapshots (
  ts INTEGER NOT NULL,
  code TEXT NOT NULL,
  score INTEGER NOT NULL,
  PRIMARY KEY (ts, code)
);
`;

function open(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}

// BEGIN IMMEDIATE takes the write lock up front, so two processes can never
// both decide the same elimination.
function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* already rolled back */ }
    throw err;
  }
}

function getMeta(db, key) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? row.value : null;
}
function setMeta(db, key, value) {
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));
}

module.exports = { open, tx, getMeta, setMeta };
