-- Lets the expired-link cleanup find old rows without scanning the whole table. Links that never expire are left out.
CREATE INDEX urls_expires_at_idx ON urls (expires_at) WHERE expires_at IS NOT NULL
