import {
  type FocusedTimelineDimension,
  focusedTimelineDimensions,
  MAX_SELECTION_GROUPS,
  type SelectionGroup,
} from '@ai-usage/report-core/focused-report-query';
import type {
  buildSessionQuerySqlFilter,
  SessionQuerySqliteDatabase,
  SessionQuerySqliteTrace,
} from './session-query-sqlite';

type SqlFilter = ReturnType<typeof buildSessionQuerySqlFilter>;
interface TimelineDimensionProjection {
  cause: string;
  key: string;
  label: string;
}

export const timelineDimensionProjections: Record<FocusedTimelineDimension, TimelineDimensionProjection> = {
  campaign: {
    cause: 'NULL',
    key: "CASE WHEN session_rows.campaign_key IS NULL THEN 'session:' || session_rows.row_id ELSE 'campaign:' || session_rows.campaign_key END",
    label: 'session_rows.campaign_label',
  },
  harness: { cause: 'NULL', key: 'session_rows.harness', label: 'session_rows.harness' },
  machine: {
    cause: 'NULL',
    key: 'session_rows.machine_id',
    label: "CASE WHEN session_rows.machine_label = '' THEN 'Unknown machine' ELSE session_rows.machine_label END",
  },
  model: { cause: 'NULL', key: 'session_rows.model_key', label: 'session_rows.model_key' },
  origin: {
    cause: 'session_rows.origin_provenance',
    key: 'session_rows.origin',
    label: 'session_rows.origin',
  },
  project: { cause: 'NULL', key: 'session_rows.project_key', label: 'session_rows.project_label' },
  provider: { cause: 'NULL', key: 'session_rows.provider_display', label: 'session_rows.provider_display' },
};

const ascii = /^[\x20-\x7e]*$/u;

const groupProjection = (dimension: FocusedTimelineDimension) => {
  if (dimension === 'model') {
    return { key: 'model_keys.model_key', label: 'model_keys.model_key' };
  }
  if (dimension === 'campaign') {
    return { key: 'session_rows.campaign_key', label: 'session_rows.campaign_label' };
  }
  return timelineDimensionProjections[dimension];
};

const collectGroups = (
  records: IterableIterator<unknown>,
  dimension: FocusedTimelineDimension,
  parent: FocusedTimelineDimension | undefined,
  needle: string,
): SelectionGroup[] => {
  const rows = records as IterableIterator<{
    id: string | null;
    caption: string | null;
    ancestor: string | null;
    sessions: number;
  }>;
  // SQLite lower() only folds ASCII. For accented searches, stream the
  // ordered groups and apply the same Unicode fold as the browser before
  // stopping at the first extra result.
  const matches: SelectionGroup[] = [];
  for (const row of rows) {
    const label = row.caption ?? row.id ?? 'Not recorded';
    if (needle && !label.toLowerCase().includes(needle) && !row.id?.toLowerCase().includes(needle)) {
      continue;
    }
    matches.push({
      dimension,
      key: row.id,
      label,
      sessions: row.sessions,
      ...(parent ? { parent: row.ancestor } : {}),
    });
    if (matches.length > MAX_SELECTION_GROUPS) {
      break;
    }
  }
  return matches;
};

const searchClause = (text: string, dimension: FocusedTimelineDimension) => {
  const needle = text.toLowerCase();
  const match = !!text && dimension !== 'origin' && !dimension.includes(needle);
  const unicode = match && !ascii.test(text);
  const sqlMatch = match && !unicode;
  return {
    having: sqlMatch ? 'HAVING instr(lower(id),?)>0 OR instr(lower(caption),?)>0' : '',
    bindings: sqlMatch ? [needle, needle] : [],
    limit: unicode ? '' : `LIMIT ${MAX_SELECTION_GROUPS + 1}`,
    unicodeNeedle: unicode ? needle : '',
  };
};

// Count distinct sessions before pagination. Joining model keys for a model level
// only keeps multi-model sessions from inflating the counts of their parent.
export const readSelectionGroups = (
  database: SessionQuerySqliteDatabase,
  filter: SqlFilter,
  dimensions: readonly FocusedTimelineDimension[],
  trace?: SessionQuerySqliteTrace,
  text = '',
  models: readonly string[] = [],
): SelectionGroup[] => {
  const first = dimensions[0];
  return (dimensions.length ? dimensions : focusedTimelineDimensions).flatMap((dimension) => {
    const parent = first && first !== dimension ? first : undefined;
    const { key, label } = groupProjection(dimension);
    const ancestor = parent ? `NULLIF(${groupProjection(parent).key},'')` : 'NULL';
    const byModel = dimension === 'model' || parent === 'model';
    const join = byModel
      ? 'LEFT JOIN session_model_filter_keys AS model_keys ON model_keys.ordinal = session_rows.ordinal'
      : '';
    // A session may use several models. A click replaces the model filter, so
    // only expose models inside the selection at both levels of the tree.
    const selected = byModel ? models : [];
    const modelClause = selected.length ? ` AND model_keys.model_key IN (${selected.map(() => '?').join(',')})` : '';
    const { having, bindings, limit, unicodeNeedle } = searchClause(text, dimension);
    const params = [...filter.params, ...selected, ...bindings];
    const sql = `SELECT NULLIF(${key},'') AS id, MIN(NULLIF(${label},'')) AS caption,
 ${ancestor} AS ancestor, COUNT(DISTINCT session_rows.ordinal) AS sessions
 FROM session_rows ${join}
 WHERE ${filter.where}${modelClause}
 GROUP BY 1,3 ${having} ORDER BY sessions DESC,caption,id,ancestor ${limit}`;
    trace?.({ sql, params });
    return collectGroups(database.query(sql).iterate(...params), dimension, parent, unicodeNeedle);
  });
};
