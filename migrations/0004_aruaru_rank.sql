-- 一覧を開くたびに全投稿の票を数えず、票が動いた投稿だけ順位を更新する。
ALTER TABLE aruaru ADD COLUMN likes INTEGER NOT NULL DEFAULT 0 CHECK (likes >= 0);
UPDATE aruaru SET likes = (SELECT count(*) FROM reactions WHERE post_id = aruaru.id AND kind = 'like');
CREATE INDEX aruaru_rank ON aruaru(club, likes DESC, id DESC) WHERE hidden = 0;
DROP INDEX aruaru_club;

-- INSERT OR IGNORE で既存票を残したときや、存在しない票を消したときは発火しない。
CREATE TRIGGER reactions_add AFTER INSERT ON reactions WHEN NEW.kind = 'like'
BEGIN
  UPDATE aruaru SET likes = likes + 1 WHERE id = NEW.post_id;
END;
CREATE TRIGGER reactions_remove AFTER DELETE ON reactions WHEN OLD.kind = 'like'
BEGIN
  UPDATE aruaru SET likes = likes - 1 WHERE id = OLD.post_id;
END;
CREATE TRIGGER reactions_change AFTER UPDATE OF post_id, kind ON reactions
BEGIN
  UPDATE aruaru SET likes = likes - 1 WHERE id = OLD.post_id AND OLD.kind = 'like';
  UPDATE aruaru SET likes = likes + 1 WHERE id = NEW.post_id AND NEW.kind = 'like';
END;
