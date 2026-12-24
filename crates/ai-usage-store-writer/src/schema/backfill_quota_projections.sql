        INSERT OR IGNORE INTO provider_quota_streams (
          provider_key, machine_id, account_scope_key, account_scope, source_key
        )
        SELECT
          provider_key,
          machine_id,
          CASE WHEN account_scope IS NULL THEN 'n:' ELSE 's:' || account_scope END,
          account_scope,
          source_key
        FROM provider_quota_observations
        GROUP BY provider_key, machine_id, account_scope, source_key;

        WITH ranked AS (
          SELECT
            provider_key,
            machine_id,
            COALESCE(account_scope, '') AS account_scope_key,
            id AS observation_id,
            CASE source_confidence WHEN 'authoritative' THEN 0 WHEN 'derived' THEN 1 ELSE 2 END AS confidence_rank,
            first_observed_at,
            ROW_NUMBER() OVER (
              PARTITION BY provider_key, machine_id, COALESCE(account_scope, '')
              ORDER BY
                CASE source_confidence WHEN 'authoritative' THEN 0 WHEN 'derived' THEN 1 ELSE 2 END,
                first_observed_at DESC,
                id DESC
            ) AS latest_rank
          FROM provider_quota_observations
        )
        INSERT OR REPLACE INTO provider_quota_latest_heads (
          provider_key, machine_id, account_scope_key, observation_id, confidence_rank, first_observed_at
        )
        SELECT
          provider_key, machine_id, account_scope_key, observation_id, confidence_rank, first_observed_at
        FROM ranked
        WHERE latest_rank = 1;
