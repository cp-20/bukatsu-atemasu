-- 集計が済んだあとで正解が届いた回だけ、届いた順に読む。
ALTER TABLE plays ADD COLUMN correction_id INTEGER;
CREATE UNIQUE INDEX plays_corrections ON plays(correction_id) WHERE correction_id IS NOT NULL;
ALTER TABLE snapshot ADD COLUMN last_correction_id INTEGER NOT NULL DEFAULT 0;
