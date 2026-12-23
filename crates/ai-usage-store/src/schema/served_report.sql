  CREATE TABLE IF NOT EXISTS served_report_revisions (
    revision TEXT PRIMARY KEY,
    capture_fingerprint TEXT NOT NULL,
    private_capture_fingerprint TEXT NOT NULL,
    config_fingerprint TEXT NOT NULL,
    usage_store_generation INTEGER NOT NULL CHECK (usage_store_generation >= 0),
    machine_fleet_generation INTEGER NOT NULL CHECK (machine_fleet_generation >= 0),
    projection_schema_version INTEGER NOT NULL CHECK (projection_schema_version > 0),
    generated_at TEXT NOT NULL,
    published_at INTEGER NOT NULL CHECK (published_at >= 0),
    expires_at INTEGER NOT NULL CHECK (expires_at >= published_at),
    complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
    row_count INTEGER NOT NULL CHECK (row_count >= 0),
    segment_count INTEGER NOT NULL CHECK (segment_count >= 0),
    filter_key_count INTEGER NOT NULL CHECK (filter_key_count >= 0),
    rows_bytes INTEGER NOT NULL CHECK (rows_bytes >= 0),
    support_bytes INTEGER NOT NULL CHECK (support_bytes >= 0),
    projection_bytes INTEGER NOT NULL CHECK (projection_bytes >= 0),
    UNIQUE (revision, complete)
  );

  CREATE TABLE IF NOT EXISTS served_report_current (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    revision TEXT NOT NULL,
    required_complete INTEGER NOT NULL DEFAULT 1 CHECK (required_complete = 1),
    FOREIGN KEY (revision, required_complete)
      REFERENCES served_report_revisions(revision, complete)
  );

  CREATE TABLE IF NOT EXISTS served_report_support (
    revision TEXT PRIMARY KEY REFERENCES served_report_revisions(revision) ON DELETE CASCADE,
    support_json TEXT NOT NULL,
    support_bytes INTEGER NOT NULL CHECK (support_bytes >= 0)
  );

  CREATE TABLE IF NOT EXISTS served_report_local_context (
    revision TEXT PRIMARY KEY REFERENCES served_report_revisions(revision) ON DELETE CASCADE,
    machine_id TEXT NOT NULL,
    machine_label TEXT NOT NULL,
    context_json TEXT NOT NULL,
    context_bytes INTEGER NOT NULL CHECK (context_bytes >= 0)
  );

  CREATE TABLE IF NOT EXISTS served_report_rows (
    revision TEXT NOT NULL REFERENCES served_report_revisions(revision) ON DELETE CASCADE,
    ordinal INTEGER NOT NULL,
    row_id TEXT NOT NULL,
    row_json TEXT NOT NULL,
    source_row_json TEXT NOT NULL,
    source_authority TEXT NOT NULL CHECK (source_authority IN ('local-observed', 'portable-opaque')),
    active_date TEXT,
    active_time INTEGER,
    local_time_weekday INTEGER CHECK (local_time_weekday BETWEEN 0 AND 6),
    local_time_hour INTEGER CHECK (local_time_hour BETWEEN 0 AND 23),
    search_text TEXT NOT NULL,
    harness TEXT NOT NULL,
    machine_id TEXT NOT NULL,
    machine_label TEXT NOT NULL,
    provider_scope_key TEXT NOT NULL,
    provider TEXT NOT NULL,
    provider_display TEXT NOT NULL,
    harness_provider_key TEXT NOT NULL,
    model_key TEXT NOT NULL,
    project_key TEXT NOT NULL,
    project_label TEXT NOT NULL,
    origin TEXT CHECK (origin IN ('human', 'subagent', 'classifier')),
    origin_provenance TEXT CHECK (origin_provenance IN ('origin-unsupported', 'origin-absent', 'origin-degraded')),
    campaign_key TEXT,
    campaign_label TEXT NOT NULL,
    campaign_root INTEGER NOT NULL CHECK (campaign_root IN (0, 1)),
    campaign_total_count INTEGER,
    sort_date REAL NOT NULL,
    sort_session TEXT NOT NULL,
    sort_harness TEXT NOT NULL,
    sort_machine TEXT NOT NULL,
    sort_provider TEXT NOT NULL,
    sort_project TEXT NOT NULL,
    sort_model TEXT NOT NULL,
    sort_session_rank INTEGER NOT NULL,
    sort_harness_rank INTEGER NOT NULL,
    sort_machine_rank INTEGER NOT NULL,
    sort_provider_rank INTEGER NOT NULL,
    sort_project_rank INTEGER NOT NULL,
    sort_model_rank INTEGER NOT NULL,
    row_identity_rank INTEGER NOT NULL,
    session_item_identity_rank INTEGER NOT NULL,
    campaign_item_identity_rank INTEGER,
    sort_tok_in REAL NOT NULL,
    sort_tok_out REAL NOT NULL,
    sort_cache REAL NOT NULL,
    sort_tok_cw REAL NOT NULL,
    sort_fresh REAL NOT NULL,
    sort_total REAL NOT NULL,
    sort_rtk_saved REAL NOT NULL,
    sort_cost REAL NOT NULL,
    sort_actual REAL NOT NULL,
    sort_quota REAL NOT NULL,
    sort_duration REAL NOT NULL,
    sort_calls REAL NOT NULL,
    sort_turns REAL NOT NULL,
    sort_tools REAL NOT NULL,
    sort_lines REAL NOT NULL,
    sort_subagent INTEGER NOT NULL,
    sort_partial INTEGER NOT NULL,
    sort_ambiguous INTEGER NOT NULL,
    cost_actual REAL,
    cost_approx REAL NOT NULL,
    cost_known INTEGER NOT NULL CHECK (cost_known IN (0, 1)),
    cost_quota REAL,
    duration_ms REAL,
    fresh_tokens REAL NOT NULL,
    unpriced_fresh_tokens REAL NOT NULL,
    line_delta REAL,
    lines_added REAL,
    lines_deleted REAL,
    lines_measured INTEGER NOT NULL CHECK (lines_measured IN (0, 1)),
    rtk_command_count REAL NOT NULL,
    rtk_input_tokens REAL NOT NULL,
    rtk_output_tokens REAL NOT NULL,
    rtk_saved_tokens REAL NOT NULL,
    tok_cr REAL NOT NULL,
    tok_cw REAL NOT NULL,
    tok_in REAL NOT NULL,
    tok_out REAL NOT NULL,
    token_total REAL NOT NULL,
    calls REAL NOT NULL,
    turns REAL NOT NULL,
    tools REAL NOT NULL,
    usage_unavailable INTEGER NOT NULL CHECK (usage_unavailable IN (0, 1)),
    PRIMARY KEY (revision, ordinal),
    UNIQUE (revision, row_id)
  );

  CREATE TABLE IF NOT EXISTS served_session_model_segments (
    revision TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    model_key TEXT NOT NULL,
    segment_position INTEGER NOT NULL,
    cost_approx REAL NOT NULL,
    cost_known INTEGER NOT NULL CHECK (cost_known IN (0, 1)),
    unpriced_fresh_tokens REAL NOT NULL,
    tok_cr REAL NOT NULL,
    tok_cw REAL NOT NULL,
    tok_in REAL NOT NULL,
    tok_out REAL NOT NULL,
    PRIMARY KEY (revision, ordinal, model_key),
    FOREIGN KEY (revision, ordinal) REFERENCES served_report_rows(revision, ordinal) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS served_session_model_filter_keys (
    revision TEXT NOT NULL,
    ordinal INTEGER NOT NULL,
    model_key TEXT NOT NULL,
    PRIMARY KEY (revision, ordinal, model_key),
    FOREIGN KEY (revision, ordinal) REFERENCES served_report_rows(revision, ordinal) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_served_report_rows_campaign
    ON served_report_rows(revision, campaign_key, campaign_root, ordinal);
  CREATE INDEX IF NOT EXISTS idx_served_report_rows_active_time
    ON served_report_rows(revision, active_time);
  CREATE INDEX IF NOT EXISTS idx_served_report_rows_local_time_cell
    ON served_report_rows(revision, local_time_weekday, local_time_hour);
  CREATE INDEX IF NOT EXISTS idx_served_report_rows_facets
    ON served_report_rows(revision, harness, machine_id, provider_display, model_key, project_key);
  CREATE INDEX IF NOT EXISTS idx_served_report_rows_provider_scope
    ON served_report_rows(revision, provider_scope_key, ordinal);
  CREATE INDEX IF NOT EXISTS idx_served_session_model_segments_model
    ON served_session_model_segments(revision, model_key, ordinal);
  CREATE INDEX IF NOT EXISTS idx_served_report_revisions_retention
    ON served_report_revisions(complete, expires_at, published_at, revision);
