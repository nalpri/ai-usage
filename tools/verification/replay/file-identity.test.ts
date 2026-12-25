import { expect, test } from 'bun:test';
import { referenceAdapter } from './adapter';
import { namesOfStoredFiles } from './file-identity';
import type { StoreDump } from './store-content';

const DEVICE = 65_024;
const cursor = (key: string, inode: number, offset = 1) => ({
  cursor_json: { dev: DEVICE, ino: inode, offset },
  cursor_key: key,
});
const storeOf = (...rows: readonly ReturnType<typeof cursor>[]): StoreDump => ({
  exists: true,
  tables: { cursors: rows },
});
const filesOf = (files: Readonly<Record<number, string>>): ReadonlyMap<string, string> =>
  new Map(Object.entries(files).map(([inode, file]) => [`${DEVICE}:${inode}`, file]));

test('a row keeps the file it was written for when another one takes its number', () => {
  const nameFiles = namesOfStoredFiles(referenceAdapter.places);
  const filesIn = (store: StoreDump) =>
    store.tables?.cursors?.map(({ cursor_json: stored }) => (stored as { readonly ino: unknown }).ino);

  const first = nameFiles(storeOf(cursor('one', 10)), filesOf({ 10: 'one.jsonl' }));
  expect(filesIn(first)).toEqual(['<file /work/one.jsonl>']);
  // The first file is gone, and the host gives its number to the second one.
  const second = nameFiles(storeOf(cursor('one', 10), cursor('two', 10)), filesOf({ 10: 'two.jsonl' }));
  expect(filesIn(second)).toEqual(['<file /work/one.jsonl>', '<file /work/two.jsonl>']);
  // One that was written again is of the file that has the number now.
  const third = nameFiles(storeOf(cursor('one', 10, 2)), filesOf({ 10: 'two.jsonl' }));
  expect(filesIn(third)).toEqual(['<file /work/two.jsonl>']);
  expect(filesIn(nameFiles(storeOf(cursor('one', 11)), filesOf({ 10: 'two.jsonl' })))).toEqual([11]);
});
