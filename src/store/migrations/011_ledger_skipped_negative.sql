-- PRD C-DIR-1 v0.7.33: a ledger line whose status is `skipped` may have a negative amount. Goten exports every bank
-- line, a bank charge included (status `skipped`, e.g. -45.00); every other status stays non-negative. Skipped lines
-- never count towards "received in full" (C-DRF-6 counts `auto` and `confirmed` only).

ALTER TABLE ledger_line DROP CONSTRAINT ledger_line_amount_minor_check;
ALTER TABLE ledger_line ADD CONSTRAINT ledger_line_amount_minor_check CHECK (amount_minor >= 0 OR status = 'skipped');
