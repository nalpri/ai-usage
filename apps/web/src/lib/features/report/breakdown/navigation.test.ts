import { describe, expect, test } from 'bun:test';
import { type DashboardSearch, dashboardSearchDefaultsFor } from '../../../foundation/dashboard/dashboard-search';
import type { SearchNavigationOptions } from '../../../foundation/navigation/search-intent';
import { clearDashboardFilters, createBreakdownNavigation } from './navigation';

describe('P8 breakdown navigation', () => {
  test('clears report filters while preserving presentation state and column diffs', () => {
    const search: DashboardSearch = {
      ...dashboardSearchDefaultsFor('cost'),
      cols: ['model'],
      colsBase: 'work',
      filters: { campaign: 'campaign-key', provider: 'openai' },
      harness: ['codex'],
      machine: ['machine-id'],
      origin: ['human'],
      q: 'needle',
      range: { mode: '7d' },
      tab: 'projects',
      timeCell: '1:12',
    };

    const cleared = clearDashboardFilters(search);
    const { timeCell: _timeCell, ...presentation } = search;
    expect(cleared).toMatchObject({
      ...presentation,
      filters: {},
      harness: [],
      machine: [],
      origin: [],
      q: '',
      range: { mode: '30d' },
    });
    expect(cleared.timeCell).toBeUndefined();
  });

  test('uses replace for an edit run and preserves stable raw machine/filter identities', () => {
    let current = dashboardSearchDefaultsFor('cost');
    const options: (SearchNavigationOptions | undefined)[] = [];
    const navigation = createBreakdownNavigation((update, nextOptions) => {
      current = update(current);
      options.push(nextOptions);
      return true;
    });

    navigation.setQuery('a', false);
    navigation.setQuery('ab', true);
    navigation.setMachine(['raw-machine-id']);
    navigation.setFieldFilter('provider', 'openai');

    // The query field keeps focus across its own writes: without it the first committed write
    // moved focus to the page and the rest of the typing was lost.
    expect(options.slice(0, 2)).toEqual([
      { keepFocus: true, replace: false },
      { keepFocus: true, replace: true },
    ]);
    expect(current.machine).toEqual(['raw-machine-id']);
    expect(current.filters.provider).toBe('openai');
    navigation.setFieldFilter('provider', 'openai');
    expect(current.filters.provider).toBeUndefined();
  });

  test('keeps the active breakdown subtab when selecting the primary Breakdown destination', () => {
    let current: DashboardSearch = { ...dashboardSearchDefaultsFor('cost'), tab: 'projects' };
    const navigation = createBreakdownNavigation((update) => {
      current = update(current);
      return true;
    });
    navigation.setPrimaryTab('breakdown');
    expect(current.tab).toBe('projects');
  });

  test('preserves focus while changing Analysis dimension with the tab control', () => {
    let current: DashboardSearch = { ...dashboardSearchDefaultsFor('cost'), tab: 'models' };
    let options: SearchNavigationOptions | undefined;
    const navigation = createBreakdownNavigation((update, nextOptions) => {
      current = update(current);
      options = nextOptions;
      return true;
    });

    navigation.setBreakdownTab('projects');

    expect(current.tab).toBe('projects');
    expect(options?.keepFocus).toBe(true);
  });
});
