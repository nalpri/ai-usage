import { expect, test } from 'bun:test';
import { rowsOf, storeAfter } from './recorded-store';
import { RECORDED_WORK, tasksOf, writesDigest } from './work-stores';
import digests from './work-stores.json' with { type: 'json' };

const NAMES = Object.keys(RECORDED_WORK) as (keyof typeof RECORDED_WORK)[];

// After a change of the writes, `record-work-stores.ts` records the stores again.
test.each(NAMES)('%s was recorded from the writes that are listed', (name) => {
  expect(writesDigest(RECORDED_WORK[name])).toBe(digests[name]);
});

test.each(NAMES)('%s holds every task that its writes make', (name) => {
  const { work_threads: tasks = [] } = rowsOf(storeAfter('', name));
  const made = tasks.map((task) => (task as { readonly thread_id: string }).thread_id);
  // The application makes some of its own, one for a branch that nobody follows.
  expect(made).toEqual(expect.arrayContaining(tasksOf(name)));
});
