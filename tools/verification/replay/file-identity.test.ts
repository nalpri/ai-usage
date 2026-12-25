import { expect, test } from 'bun:test';
import type { JsonValue } from '../digest';
import { referenceAdapter } from './adapter';
import { storedFiles } from './file-identity';
import type { StoreDump } from './store-content';

const DEVICE = 65_024;
const cursor = (inode: number, offset: JsonValue = 1) => ({ cursor_json: { dev: DEVICE, ino: inode, offset } });
const storeOf = (...rows: readonly ReturnType<typeof cursor>[]): StoreDump => ({
  exists: true,
  tables: { places: rows },
});

/** Looks at a store again and again, while the files change as the numbers of the host say. */
const looking = () => {
  const files = storedFiles(referenceAdapter.places);
  const cursorsIn = (store: StoreDump) =>
    (files.named(store).tables?.places ?? []).map(
      ({ cursor_json: read }) => read as { readonly [key: string]: JsonValue },
    );
  return {
    cursorsIn,
    filesIn: (store: StoreDump) => cursorsIn(store).map(({ ino }) => ino),
    there: (present: Readonly<Record<number, string>>) =>
      files.seen(new Map(Object.entries(present).map(([inode, file]) => [`${DEVICE}:${inode}`, file]))),
  };
};
const [A, B] = ['<file /work/a.jsonl>', '<file /work/b.jsonl>'];
const [WAS_A, SECOND_WAS_A] = ['<file 1 that was /work/a.jsonl>', '<file 2 that was /work/a.jsonl>'];

test('a row that is left alone points to the file that was there, not to the one that replaced it', () => {
  const { filesIn, there } = looking();
  there({ 10: 'a.jsonl' });
  expect(filesIn(storeOf(cursor(10)))).toEqual([A]);
  there({ 11: 'a.jsonl' });
  expect(filesIn(storeOf(cursor(10), cursor(11)))).toEqual([WAS_A, A]);
});

test('the files that were at one path after each other are told apart, in the order in which they went', () => {
  for (const third of [12, 10]) {
    const { filesIn, there } = looking();
    there({ 10: 'a.jsonl' });
    filesIn(storeOf(cursor(10)));
    there({ 11: 'a.jsonl' });
    filesIn(storeOf(cursor(10), cursor(11)));
    // The host may give the first number again.
    there({ [third]: 'a.jsonl' });
    expect(filesIn(storeOf(cursor(10), cursor(11), cursor(third, 2)))).toEqual([WAS_A, SECOND_WAS_A, A]);
    expect(filesIn(storeOf(cursor(11)))).toEqual([SECOND_WAS_A]);
  }
});

test('a file that no row pointed to counts among those that went', () => {
  const { filesIn, there } = looking();
  there({ 10: 'a.jsonl' });
  there({ 11: 'a.jsonl', 12: 'b.jsonl' });
  filesIn(storeOf(cursor(11)));
  there({ 12: 'b.jsonl' });
  expect(filesIn(storeOf(cursor(11), cursor(12)))).toEqual([SECOND_WAS_A, B]);
});

test('a row that pointed to nothing goes on doing so when a new file gets its numbers', () => {
  const { filesIn, there } = looking();
  there({});
  expect(filesIn(storeOf(cursor(10)))).toEqual([10]);
  there({ 10: 'a.jsonl' });
  expect(filesIn(storeOf(cursor(10), cursor(10, 2)))).toEqual([10, A]);
  there({});
  expect(filesIn(storeOf(cursor(10), cursor(10, 2)))).toEqual([10, WAS_A]);
});

test('whether the host gives the number of a file that is gone to another one makes no difference', () => {
  for (const later of [{ 10: 'b.jsonl' }, { 12: 'b.jsonl' }]) {
    const { filesIn, there } = looking();
    there({ 10: 'a.jsonl' });
    filesIn(storeOf(cursor(10)));
    there(later);
    expect(filesIn(storeOf(cursor(10)))).toEqual([WAS_A]);
  }
});

test('a file that came back between two looks at the store is another one', () => {
  const { filesIn, there } = looking();
  there({ 10: 'a.jsonl' });
  filesIn(storeOf(cursor(10)));
  there({});
  there({ 10: 'a.jsonl' });
  expect(filesIn(storeOf(cursor(10)))).toEqual([WAS_A]);
});

test('a row that was written again points to the file that has the number now', () => {
  const { filesIn, there } = looking();
  there({ 10: 'a.jsonl' });
  filesIn(storeOf(cursor(10)));
  there({ 10: 'b.jsonl' });
  expect(filesIn(storeOf(cursor(10, 2)))).toEqual([B]);
  // One more with the same text is new, and nobody knows the last one.
  expect(filesIn(storeOf(cursor(10, 2), cursor(10, 2), cursor(13)))).toEqual([B, B, 13]);
});

test('of two equal rows, the one that is new points to the file that is there', () => {
  const { filesIn, there } = looking();
  there({ 10: 'a.jsonl' });
  filesIn(storeOf(cursor(10)));
  there({ 10: 'b.jsonl' });
  expect(filesIn(storeOf(cursor(10), cursor(10)))).toEqual([WAS_A, B]);
});

test('a store that is away for a while is the same one afterwards', () => {
  const { filesIn, there } = looking();
  there({ 10: 'a.jsonl' });
  filesIn(storeOf(cursor(10)));
  expect(filesIn({ exists: false })).toEqual([]);
  there({ 10: 'b.jsonl' });
  expect(filesIn(storeOf(cursor(10)))).toEqual([WAS_A]);
});

test('all but the file is told as it is now', () => {
  const { cursorsIn, there } = looking();
  there({ 10: 'a.jsonl' });
  cursorsIn(storeOf(cursor(10, 0), cursor(10, null)));
  const [zero, large] = cursorsIn(storeOf(cursor(10, -0), cursor(10, Number.POSITIVE_INFINITY)));
  expect(Object.is(zero?.offset, -0)).toBe(true);
  expect(large?.offset).toBe(Number.POSITIVE_INFINITY);
});
