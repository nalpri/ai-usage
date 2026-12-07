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
});
