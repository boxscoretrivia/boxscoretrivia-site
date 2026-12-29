-- Box Score Daily friends database (safe to run again: every statement is IF NOT EXISTS)
CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL,
  nickname TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS groups (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  code TEXT NOT NULL,
  player TEXT NOT NULL,
  joined INTEGER NOT NULL,
  PRIMARY KEY (code, player)
);
CREATE INDEX IF NOT EXISTS members_player ON members (player);
CREATE TABLE IF NOT EXISTS results (
  player TEXT NOT NULL,
  day TEXT NOT NULL,
  game TEXT NOT NULL,
  score INTEGER NOT NULL,
  max INTEGER NOT NULL,
  pct INTEGER NOT NULL,
  secs INTEGER,
  line TEXT,
  created INTEGER NOT NULL,
  PRIMARY KEY (player, day, game)
);
CREATE INDEX IF NOT EXISTS results_day ON results (day, player);
