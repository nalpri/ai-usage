import { describe, expect, test } from 'bun:test';
import { reportEmptyStateFor } from './report-empty-state';

describe('report empty state', () => {
  test('is absent while the request matches a session', () => {
    expect(reportEmptyStateFor({ matchingSessionCount: 3, totalSessionCount: 10 })).toBeNull();
  });

  test('sends an empty store to Sources', () => {
    expect(reportEmptyStateFor({ matchingSessionCount: 0, totalSessionCount: 0 })).toMatchObject({
      actionIntent: 'open-sources',
      kind: 'no-local-data',
      title: 'No local usage yet',
    });
  });

  test('asks to clear the filters when they exclude every stored session', () => {
    expect(reportEmptyStateFor({ matchingSessionCount: 0, totalSessionCount: 4 })).toMatchObject({
      actionIntent: 'clear-filters',
      kind: 'filtered-zero',
      title: 'No sessions match these filters',
    });
  });

  test('names the active period after the filtered title when the destination knows it', () => {
    const period = 'May 20 → Jun 05, 2026 · 17 days';
    expect(reportEmptyStateFor({ matchingSessionCount: 0, periodSummary: period, totalSessionCount: 4 })).toMatchObject(
      {
        kind: 'filtered-zero',
        title: `No sessions match these filters · ${period}`,
      },
    );
    // An empty store has no period to blame.
    expect(reportEmptyStateFor({ matchingSessionCount: 0, periodSummary: period, totalSessionCount: 0 })?.title).toBe(
      'No local usage yet',
    );
  });
});
