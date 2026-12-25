import { expect, test } from 'bun:test';
import { RECORDED_WORK, recordingOf, tasksOf } from './work-stores';
import recordings from './work-stores.json' with { type: 'json' };
import type { Write } from './work-writes';

const TASK_IDENTIFIER = /^7/;
const NAMES = Object.keys(RECORDED_WORK) as (keyof typeof RECORDED_WORK)[];

// After a change of the writes, `record-work-stores.ts` records the stores again.
test.each(NAMES)('%s was recorded from the writes that are listed', (name) => {
  expect(recordingOf(name)).toEqual(recordings[name]);
});

test.each(NAMES)('%s holds every task that its writes make', (name) => {
  const writes: readonly Write[] = RECORDED_WORK[name];
  const made = writes.flatMap(({ draws }) => draws.filter((drawn) => TASK_IDENTIFIER.test(drawn)));
  expect(tasksOf(name)).toEqual(expect.arrayContaining(made));
});
