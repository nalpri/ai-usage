import { expect, test } from 'bun:test';
import { MUTATIONS } from './mutations';

test('each deliberate fault has a name of its own, by which it is asked for', () => {
  const names = MUTATIONS.map(({ id }) => id);
  expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
});
