-- 同意があったときだけ正規化した部活名を入れる。過去の入力からは埋めない。
ALTER TABLE plays ADD COLUMN suggested_name TEXT;
CREATE INDEX plays_suggestions ON plays(suggested_name, created_at) WHERE suggested_name IS NOT NULL;

CREATE TABLE community_clubs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))
);

-- 的中した1回につき1投稿。投稿・反応の権限を判別するための乱数はハッシュで保存する。
CREATE TABLE aruaru (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  play_id INTEGER NOT NULL UNIQUE REFERENCES plays(id) ON DELETE CASCADE,
  club TEXT NOT NULL,
  author TEXT NOT NULL,
  body TEXT NOT NULL CHECK (length(body) BETWEEN 5 AND 100),
  hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (club, body)
);
CREATE INDEX aruaru_club ON aruaru(club, hidden, id);

CREATE TABLE reactions (
  post_id INTEGER NOT NULL REFERENCES aruaru(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('like', 'report')),
  PRIMARY KEY (post_id, actor)
);
CREATE INDEX reactions_counts ON reactions(post_id, kind);
