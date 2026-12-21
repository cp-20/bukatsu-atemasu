-- 集計の最後に、読み取った範囲で未回答のままの件数を照合する。
-- 記録済みの回答本文を含む全行を読み直さずに済むよう、未回答の行に絞る。
CREATE INDEX plays_unanswered ON plays(id, created_at) WHERE truth IS NULL;
