-- Running total of clicks per short link. A constant default is stored in the catalog, so this does not rewrite the table.
ALTER TABLE urls ADD COLUMN click_count BIGINT NOT NULL DEFAULT 0
