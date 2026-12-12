import { expect, test } from 'bun:test';
import type { SelectionGroup } from '@ai-usage/report-core/focused-report-query';
import { dashboardSearchDefaultsFor, validateDashboardSearch } from '../../../foundation/dashboard/dashboard-search';
import { dashboardUrlFor, parseDashboardSearchUrl } from '../../../foundation/navigation/svelte/dashboard-url';
import { dashboardSearchCodec } from '../../shell/navigation';
import { activeFieldFilters, createBreakdownNavigation } from './navigation';
import { selectionSuggestions, withoutDimension } from './selection';

const defaults = dashboardSearchDefaultsFor('date');
const rows = [
  { dimension: 'campaign', key: 'one', label: 'Check Claude', sessions: 2 },
  { dimension: 'model', key: 'claude-sonnet', label: 'claude-sonnet', sessions: 1 },
  { dimension: 'harness', key: 'Claude', label: 'Claude', sessions: 2 },
  { dimension: 'origin', key: null, label: 'Not recorded', sessions: 1 },
] as const satisfies readonly SelectionGroup[];
test('the typed phrase stays available and exact values rank ahead of title matches', () => {
  expect(selectionSuggestions(defaults, rows, undefined, 'claude')).toEqual([
    { kind: 'text', value: 'claude' },
    { kind: 'value', group: rows[2] },
    { kind: 'value', group: rows[1] },
    { kind: 'value', group: rows[0] },
  ]);
  expect(selectionSuggestions(defaults, rows, 'origin', '')).toEqual([]);
  const exact = { ...rows[1], key: 'claude', label: 'Claude' };
  const related = [1, 2, 3].map((i) => ({ ...rows[1], key: `model-${i}` }));
  expect(selectionSuggestions(defaults, [...related, exact], undefined, 'claude')[1]).toEqual({
    kind: 'value',
    group: exact,
  });
});
test('two dimensions round trip independently of the selection and can be cleared separately', () => {
  let current = validateDashboardSearch(
    { group: ['project', 'model', 'model', 'campaign'], range: '7d', q: 'title' },
    defaults,
  );
  const navigation = createBreakdownNavigation((update) => {
    current = update(current);
    return true;
  });
  navigation.setFieldFilter('model', 'one');
  navigation.setFieldFilter('model', 'two');
  navigation.setFieldFilter('project', 'some/project');
  expect(current.group).toEqual(['project', 'model']);
  expect(current.filters).toEqual({ model: ['one', 'two'], project: 'some/project' });
  expect(activeFieldFilters(current)).toHaveLength(3);
  const link = dashboardUrlFor(new URL('http://localhost/'), current, dashboardSearchCodec);
  expect(parseDashboardSearchUrl(link, dashboardSearchCodec)).toEqual(current);
  expect(withoutDimension(current, 'model').filters).toEqual({ project: 'some/project' });
  navigation.setFieldFilter('model', 'one');
  expect(current.filters.model).toBe('two');
  navigation.clearCriteria();
  expect(current).toMatchObject({ range: { mode: '7d' }, group: ['project', 'model'], q: '', filters: {} });
});
