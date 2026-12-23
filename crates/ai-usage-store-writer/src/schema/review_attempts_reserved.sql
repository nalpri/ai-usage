CREATE UNIQUE INDEX idx_review_attempts_reserved_identity ON review_attempts(idempotency_key) WHERE (state IN ('requested', 'starting', 'running') OR (state = 'lost' AND released_at IS NULL));
