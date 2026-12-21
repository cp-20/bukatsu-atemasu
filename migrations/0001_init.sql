-- 1回の遊びの記録。名前・校名・IP アドレス・端末の情報は持たない。
CREATE TABLE plays (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pid TEXT NOT NULL UNIQUE,                -- ブラウザが遊びごとに作る乱数。外れたあとに正解を足すときの照合に使う
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  v TEXT NOT NULL,                         -- 質問データの版 (public/data.js の DATA_VERSION)
  answers TEXT NOT NULL,                   -- JSON [[質問id, 1 | 0 | -1], ...] 聞いた順
  n INTEGER NOT NULL,                      -- 質問数
  g1 TEXT NOT NULL,                        -- 1回目に告げた部活
  g2 TEXT,                                 -- 追試で告げた部活
  truth TEXT,                              -- 正解。部活の id、'other' (収録外)、NULL (教えてもらえなかった)
  truth_other TEXT,                        -- 収録外のときの入力 (public/data.js の OTHER_MAX 字まで。画面には出さない)
  hit INTEGER NOT NULL                     -- 1: 1回目で的中、2: 追試で的中、0: 外れ
);

-- plays を数え上げた結果。10分ごとに更新し、/api/model がそのまま返す。
CREATE TABLE snapshot (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_play_id INTEGER NOT NULL,           -- ここまでの plays を数え済み
  updated_at TEXT NOT NULL,
  body TEXT NOT NULL                       -- JSON。形は src/worker.js の emptyTally を参照
);

INSERT INTO snapshot (id, last_play_id, updated_at, body)
VALUES (1, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '');
