      CREATE TABLE IF NOT EXISTS usage_rows (
      origin_machine_id TEXT NOT NULL,
      harness_key TEXT NOT NULL,
      source_session_id TEXT,
      source_fingerprint TEXT NOT NULL,
      source_authority TEXT NOT NULL DEFAULT 'portable-opaque' CHECK (source_authority IN ('local-observed', 'portable-opaque')),
      row_key TEXT PRIMARY KEY,
      content_hash TEXT NOT NULL,
      row_json TEXT NOT NULL,
      machine_label TEXT NOT NULL DEFAULT '',
      fleet_metadata_valid INTEGER NOT NULL DEFAULT 0 CHECK (fleet_metadata_valid IN (0, 1)),
      status TEXT NOT NULL CHECK (status IN ('active', 'superseded', 'deleted')),
      active_date TEXT,
      project TEXT NOT NULL,
      model TEXT NOT NULL,
      token_total INTEGER NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      -- Reserved for future explicit supersession tracking; supersession is currently
      -- carried by the status column (active | superseded | deleted).
      superseded_by TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_usage_rows_origin_status ON usage_rows(origin_machine_id, status);
    CREATE INDEX IF NOT EXISTS idx_usage_rows_active_date ON usage_rows(active_date);
    CREATE INDEX IF NOT EXISTS idx_usage_rows_project ON usage_rows(project);
    CREATE INDEX IF NOT EXISTS idx_usage_rows_model ON usage_rows(model);

    CREATE TABLE IF NOT EXISTS usage_store_metadata (
      key TEXT PRIMARY KEY,
      value INTEGER NOT NULL CHECK (value >= 0)
    );

    CREATE TABLE IF NOT EXISTS usage_machine_fleet_order (
      origin_machine_id TEXT PRIMARY KEY,
      machine_label TEXT NOT NULL,
      sort_rank INTEGER NOT NULL UNIQUE CHECK (sort_rank >= 0)
    );

    CREATE TABLE IF NOT EXISTS usage_local_machine (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      machine_id TEXT NOT NULL CHECK (length(machine_id) > 0),
      machine_label TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    INSERT OR IGNORE INTO usage_store_metadata (key, value) VALUES ('generation', 0);
    INSERT OR IGNORE INTO usage_store_metadata (key, value) VALUES ('machine_fleet_generation', 0);
    INSERT OR IGNORE INTO usage_store_metadata (key, value) VALUES ('migration.machine-fleet-metadata-v1', 0);
    INSERT OR IGNORE INTO usage_store_metadata (key, value) VALUES ('migration.machine-fleet-order-v1', 0);
    INSERT OR IGNORE INTO usage_store_metadata (key, value) VALUES ('migration.rtk-contributions-v1', 0);
    INSERT OR IGNORE INTO usage_store_metadata (key, value) VALUES ('migration.merge-row-v3-vcs', 0);

    CREATE TABLE IF NOT EXISTS usage_row_enrichments (
      row_key TEXT NOT NULL,
      source_id TEXT NOT NULL,
      schema_version INTEGER NOT NULL CHECK (schema_version > 0),
      content_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (row_key, source_id)
    );

    CREATE INDEX IF NOT EXISTS idx_usage_row_enrichments_source
      ON usage_row_enrichments(source_id, row_key);

    -- Retired dataset storage is retained unchanged for compatibility; no current reader uses it.
    CREATE TABLE IF NOT EXISTS collected_dataset_items (
      source_id TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      dataset_key TEXT NOT NULL,
      schema_version INTEGER NOT NULL CHECK (schema_version > 0),
      item_key TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (source_id, machine_id, dataset_key, schema_version, item_key)
    );

    CREATE INDEX IF NOT EXISTS idx_collected_dataset_items_query
      ON collected_dataset_items(dataset_key, machine_id, source_id, item_key);

    CREATE TABLE IF NOT EXISTS provider_quota_observations (
      id INTEGER PRIMARY KEY,
      provider_key TEXT NOT NULL,
      provider_label TEXT NOT NULL,
      account_scope TEXT,
      machine_id TEXT NOT NULL,
      machine_label TEXT,
      source_key TEXT NOT NULL,
      source_mode TEXT NOT NULL CHECK (source_mode IN ('poll', 'push', 'backfill')),
      source_confidence TEXT NOT NULL CHECK (source_confidence IN ('authoritative', 'historical', 'derived')),
      source_event_key TEXT,
      state TEXT NOT NULL,
      plan TEXT,
      provider_generated_at TEXT,
      first_observed_at TEXT NOT NULL,
      last_observed_at TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      reset_credits_json TEXT
    );

    CREATE TABLE IF NOT EXISTS provider_quota_windows (
      observation_id INTEGER NOT NULL REFERENCES provider_quota_observations(id) ON DELETE CASCADE,
      provider_window_id TEXT NOT NULL,
      label TEXT NOT NULL,
      semantic_group TEXT,
      scope TEXT NOT NULL,
      limit_seconds INTEGER,
      used_percent REAL,
      remaining_percent REAL,
      reset_at TEXT,
      blocked INTEGER NOT NULL CHECK (blocked IN (0, 1)),
      PRIMARY KEY (observation_id, provider_window_id)
    );

    CREATE TABLE IF NOT EXISTS provider_quota_source_state (
      provider_key TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      source_key TEXT NOT NULL,
      cursor_key TEXT NOT NULL,
      cursor_json TEXT,
      last_attempt_at TEXT,
      last_success_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (provider_key, machine_id, source_key, cursor_key)
    );

    CREATE TABLE IF NOT EXISTS provider_quota_source_events (
      provider_key TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      source_key TEXT NOT NULL,
      source_event_key TEXT NOT NULL,
      observation_id INTEGER NOT NULL REFERENCES provider_quota_observations(id) ON DELETE CASCADE,
      PRIMARY KEY (provider_key, machine_id, source_key, source_event_key)
    );

    CREATE TABLE IF NOT EXISTS provider_quota_streams (
      provider_key TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      account_scope_key TEXT NOT NULL,
      account_scope TEXT,
      source_key TEXT NOT NULL,
      CHECK (account_scope_key = CASE WHEN account_scope IS NULL THEN 'n:' ELSE 's:' || account_scope END),
      PRIMARY KEY (provider_key, machine_id, account_scope_key, source_key)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS provider_quota_latest_heads (
      provider_key TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      account_scope_key TEXT NOT NULL,
      observation_id INTEGER NOT NULL REFERENCES provider_quota_observations(id) ON DELETE CASCADE,
      confidence_rank INTEGER NOT NULL CHECK (confidence_rank BETWEEN 0 AND 2),
      first_observed_at TEXT NOT NULL,
      PRIMARY KEY (provider_key, machine_id, account_scope_key)
    ) WITHOUT ROWID;

    CREATE INDEX IF NOT EXISTS idx_provider_quota_observed_range
      ON provider_quota_observations(provider_key, machine_id, first_observed_at);
    CREATE INDEX IF NOT EXISTS idx_provider_quota_latest
      ON provider_quota_observations(provider_key, machine_id, account_scope, source_key, first_observed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_provider_quota_anchor_normalized
      ON provider_quota_observations(
        provider_key, machine_id, COALESCE(account_scope, ''), source_key, first_observed_at DESC, id DESC
      );
    CREATE INDEX IF NOT EXISTS idx_provider_quota_anchor_exact
      ON provider_quota_observations(
        provider_key, machine_id, account_scope, source_key, first_observed_at DESC, id DESC
      );
    CREATE INDEX IF NOT EXISTS idx_provider_quota_range_all
      ON provider_quota_observations(first_observed_at, id);
    CREATE INDEX IF NOT EXISTS idx_provider_quota_range_provider
      ON provider_quota_observations(provider_key, first_observed_at, id);
    CREATE INDEX IF NOT EXISTS idx_provider_quota_range_machine
      ON provider_quota_observations(machine_id, first_observed_at, id);
    CREATE INDEX IF NOT EXISTS idx_provider_quota_range_account
      ON provider_quota_observations(account_scope, first_observed_at, id);
    CREATE INDEX IF NOT EXISTS idx_provider_quota_range_provider_machine
      ON provider_quota_observations(provider_key, machine_id, first_observed_at, id);
    CREATE INDEX IF NOT EXISTS idx_provider_quota_range_provider_account
      ON provider_quota_observations(provider_key, account_scope, first_observed_at, id);
    CREATE INDEX IF NOT EXISTS idx_provider_quota_range_machine_account
      ON provider_quota_observations(machine_id, account_scope, first_observed_at, id);
    CREATE INDEX IF NOT EXISTS idx_provider_quota_range_provider_machine_account
      ON provider_quota_observations(provider_key, machine_id, account_scope, first_observed_at, id);
    CREATE INDEX IF NOT EXISTS idx_provider_quota_heads_order
      ON provider_quota_latest_heads(confidence_rank, first_observed_at DESC, observation_id DESC);
    CREATE INDEX IF NOT EXISTS idx_provider_quota_heads_provider
      ON provider_quota_latest_heads(
        provider_key, confidence_rank, first_observed_at DESC, observation_id DESC
      );
    CREATE INDEX IF NOT EXISTS idx_provider_quota_heads_machine
      ON provider_quota_latest_heads(
        machine_id, confidence_rank, first_observed_at DESC, observation_id DESC
      );
    CREATE INDEX IF NOT EXISTS idx_provider_quota_heads_provider_machine
      ON provider_quota_latest_heads(
        provider_key, machine_id, confidence_rank, first_observed_at DESC, observation_id DESC
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_provider_quota_source_event
        ON provider_quota_observations(provider_key, machine_id, source_key, source_event_key)
        WHERE source_event_key IS NOT NULL;
      -- Quota retention deletes observations in bulk; without this index every cascaded
      -- provider_quota_source_events delete would scan that table per observation.
      CREATE INDEX IF NOT EXISTS idx_provider_quota_source_events_observation
        ON provider_quota_source_events(observation_id);

    -- Skill observations (ADR 0022). An auxiliary fact family with its own
    -- table and its own read path, deliberately NOT a widening of usage_rows:
    -- a session produces many observations.
    --
    -- The column vocabulary is open on purpose. harness_key and skill_name
    -- carry no CHECK constraint, and resolved_path and success are nullable,
    -- because this store re-validates persisted rows on read: a narrower schema
    -- added later would retroactively invalidate history already on disk.
    -- Narrow at the presentation edge instead. tier is the single exception -
    -- it is a closed three-value domain that the whole feature is built on, so
    -- a row outside it is corruption, not data.
    --
    -- There is no arguments column, and there must never be one. Skill
    -- arguments are user prose; only their presence is recorded.
    CREATE TABLE IF NOT EXISTS skill_observation_collection_state (
      machine_id TEXT NOT NULL,
      harness_key TEXT NOT NULL,
      invocation_truncated INTEGER NOT NULL CHECK (invocation_truncated IN (0, 1)),
      invocation_rejected INTEGER NOT NULL CHECK (invocation_rejected >= 0),
      exposure_truncated INTEGER NOT NULL CHECK (exposure_truncated IN (0, 1)),
      exposure_rejected INTEGER NOT NULL CHECK (exposure_rejected >= 0),
      collected_at TEXT NOT NULL,
      PRIMARY KEY (machine_id, harness_key)
    ) WITHOUT ROWID;

    CREATE TABLE IF NOT EXISTS skill_observations (
      id INTEGER PRIMARY KEY,
      harness_key TEXT NOT NULL,
      skill_name TEXT NOT NULL,
      tier TEXT NOT NULL CHECK (tier IN ('declared', 'inferred', 'exposed')),
      machine_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      observation_key TEXT NOT NULL,
      observed_at TEXT NOT NULL,
      project_path TEXT,
      resolved_path TEXT,
      args_present INTEGER CHECK (args_present IN (0, 1)),
      success INTEGER CHECK (success IN (0, 1)),
      first_observed_at TEXT NOT NULL,
      last_observed_at TEXT NOT NULL
    );

    -- Re-importing an unchanged transcript must not multiply the counts, so the
    -- harness's own call identity is the natural key.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_skill_observations_identity
      ON skill_observations(machine_id, harness_key, session_id, tier, observation_key);
    CREATE INDEX IF NOT EXISTS idx_skill_observations_skill
      ON skill_observations(skill_name, harness_key, tier, observed_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_skill_observations_range
      ON skill_observations(observed_at, id);
    -- The read budgets the tier groups separately, because exposure is written
    -- per catalogue entry per session and would otherwise crowd out every real
    -- invocation. That makes "most recent rows of these tiers" the hot query,
    -- and this is the covering order for it.
    CREATE INDEX IF NOT EXISTS idx_skill_observations_tier
      ON skill_observations(tier, observed_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_skill_observations_machine
      ON skill_observations(machine_id, observed_at, id);

    -- Executor observations: which harness CLIs a machine can run and whether they are signed
    -- in, observed by the executors.capabilities source. Retention is 10 rows per machine and
    -- harness, enforced on import. auth_evidence is a bounded, credential-free classification.
    CREATE TABLE IF NOT EXISTS executor_observations (
      id INTEGER PRIMARY KEY,
      machine_id TEXT NOT NULL,
      harness TEXT NOT NULL CHECK (harness IN ('claude-code', 'codex')),
      observed_at TEXT NOT NULL,
      binary_path TEXT,
      version TEXT,
      auth_state TEXT NOT NULL CHECK (auth_state IN ('logged-in', 'logged-out', 'unknown')),
      auth_evidence TEXT NOT NULL,
      auth_method TEXT,
      account_fingerprint TEXT,
      outcome TEXT NOT NULL CHECK (outcome IN ('observed', 'unavailable', 'timeout', 'invalid'))
    );
    CREATE INDEX IF NOT EXISTS idx_executor_observations_latest
      ON executor_observations(machine_id, harness, observed_at DESC, id DESC);
