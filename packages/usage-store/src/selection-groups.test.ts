import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { MAX_SELECTION_GROUPS } from '@ai-usage/report-core/focused-report-query';
import { readSelectionGroups } from './selection-groups';

test('matching a rare project precedes the suggestion limit', () => {
  using database = new Database(':memory:');
  database.run('CREATE TABLE session_rows(ordinal INTEGER PRIMARY KEY, project_key TEXT, project_label TEXT)');
  const insert = database.prepare('INSERT INTO session_rows(project_key, project_label) VALUES (?, ?)');
  for (let i = 0; i <= MAX_SELECTION_GROUPS; i++) {
    insert.run(String(i), 'Common');
  }
  insert.run('archive', 'Zebra');
  const filter = { where: '1 = 1', params: [] };
  expect(readSelectionGroups(database, filter, ['project']).some((group) => group.key === 'archive')).toBe(false);
  expect(readSelectionGroups(database, filter, ['project'], undefined, 'zeb')).toEqual([
    { dimension: 'project', key: 'archive', label: 'Zebra', sessions: 1 },
  ]);
});

test('suggestions match accented letters irrespective of case before taking the limit', () => {
  using database = new Database(':memory:');
  database.run('CREATE TABLE session_rows(ordinal INTEGER PRIMARY KEY, project_key TEXT, project_label TEXT)');
  database.run("INSERT INTO session_rows VALUES (1,'work','École')");
  const filter = { where: '1 = 1', params: [] };
  expect(readSelectionGroups(database, filter, ['project'], undefined, 'éco')).toEqual([
    { dimension: 'project', key: 'work', label: 'École', sessions: 1 },
  ]);
});
