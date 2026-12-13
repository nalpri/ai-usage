/**
 * 1 when a served row is a Codex fork whose usage its root owns, else 0: report-core's
 * `codexForkUsageOwnedByRoot` (plan 150's test) on served columns and the stored source row. The guard
 * `campaign_root = 0 AND campaign_key IS NOT NULL` is not part of that test: it only skips rows that could never
 * be covered (a row without a campaign has no root to cover it, and a root cannot cover itself), so the count is
 * the same, and the source row's JSON is read only for real candidates. `qualifier` as in `partialPriceSql`.
 */
export const rootOwnedForkCandidateSql = (qualifier = ''): string =>
  `(CASE WHEN ${qualifier}usage_unavailable = 1 AND ${qualifier}cost_known = 1 AND ${qualifier}campaign_root = 0 AND ${qualifier}campaign_key IS NOT NULL THEN (json_extract(${qualifier}source_row_json, '$.source.harnessKey') IS 'codex' AND json_type(${qualifier}source_row_json, '$.modelSegments') IS NULL AND json_extract(${qualifier}source_row_json, '$.source.parentSourceSessionId') IS NOT NULL) ELSE 0 END)`;

/** The campaigns of `source` (rows carrying `campaign_root` and `usage_unavailable`) whose root is measured. */
export const measuredRootsSql = (source: string): string =>
  `SELECT DISTINCT campaign_key FROM ${source} WHERE campaign_root = 1 AND usage_unavailable = 0 AND campaign_key IS NOT NULL`;

/**
 * The aggregate's sessions without token counters (report-core `unmeasuredSessionCount`, ADR 0118): its
 * usage-unavailable rows minus the root-owned forks (`root_owned_fork`) whose campaign is in `measuredRoots`.
 */
export const unmeasuredSessionsSql = (measuredRoots: string): string =>
  `SUM(usage_unavailable) - SUM(CASE WHEN root_owned_fork = 1 AND campaign_key IN (SELECT campaign_key FROM ${measuredRoots}) THEN 1 ELSE 0 END)`;

/**
 * Three CTEs over `source` (rows carrying `keys`, `campaign_key`, `campaign_root`, `usage_unavailable` and
 * `root_owned_fork`): `<source>_forks`, its root-owned fork candidates; `<source>_measured_roots`, each group's
 * campaigns of those forks whose root is a measured row of that group; and `<source>_covered_forks`, each group's
 * forks covered by one of them. A group's sessions without token counters are its usage-unavailable rows minus
 * `covered_forks` (report-core `unmeasuredSessionCount` per group, ADR 0118): a fork is never covered by a root in
 * another group of the same list. All three are MATERIALIZED and start from the (usually few) candidates, so each
 * scans `source` once instead of once per row or group it is joined to.
 */
export const coveredForkCtesSql = (source: string, keys: readonly string[]): string => {
  const forkKeys = keys.map((column) => `fork.${column}`).join(', ');
  const joined = [...keys, 'campaign_key'].map((column) => `measured.${column} = fork.${column}`).join(' AND ');
  return `${source}_forks AS MATERIALIZED (
      SELECT ${keys.join(', ')}, campaign_key FROM ${source} WHERE root_owned_fork = 1
    ),
    ${source}_measured_roots AS MATERIALIZED (
      SELECT DISTINCT ${keys.join(', ')}, campaign_key FROM ${source}
      WHERE EXISTS (SELECT 1 FROM ${source}_forks) AND campaign_root = 1 AND usage_unavailable = 0
        AND campaign_key IN (SELECT campaign_key FROM ${source}_forks)
    ),
    ${source}_covered_forks AS MATERIALIZED (
      SELECT ${forkKeys}, COUNT(*) AS covered_forks
      FROM ${source}_forks AS fork
      INNER JOIN ${source}_measured_roots AS measured ON ${joined}
      GROUP BY ${forkKeys}
    )`;
};

/** Each local day owns its measured roots. The caller supplies the same filter used by the day aggregate. */
export const dayCounterCoverageSql = (where: string): string =>
  `WITH dated AS MATERIALIZED (
        SELECT strftime('%Y-%m-%d', active_time / 1000, 'unixepoch', 'localtime') AS day_key,
          campaign_key, campaign_root, usage_unavailable, ${rootOwnedForkCandidateSql()} AS root_owned_fork
        FROM session_rows
        WHERE ${where} AND active_time IS NOT NULL AND (usage_unavailable = 1 OR campaign_root = 1)
      ),
      ${coveredForkCtesSql('dated', ['day_key'])}
      SELECT day_key, SUM(usage_unavailable) - COALESCE(MAX(covered.covered_forks), 0) AS unmeasured_sessions
      FROM dated
      LEFT JOIN dated_covered_forks AS covered USING (day_key)
      GROUP BY day_key`;
