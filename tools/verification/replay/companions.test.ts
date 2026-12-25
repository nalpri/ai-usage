import { afterEach, expect, test } from 'bun:test';
import { isRunning, killIfRunning } from '../sandbox/processes';
import { companionsIn } from './companions';

type Inside = Parameters<typeof companionsIn>[0];

const started: number[] = [];

afterEach(() => {
  started.splice(0).forEach(killIfRunning);
});

/** A process that ends by itself soon after the test, should the test not end it. */
const newProcess = (script = 'exec sleep 20'): number => {
  const { pid } = Bun.spawn(['sh', '-c', script], { stdio: ['ignore', 'ignore', 'ignore'] });
  started.push(pid);
  return pid;
};

/** A sandbox in which each program that is run leaves one process behind. */
const inside = ({
  exitCode = 0,
  leaves = () => [newProcess()],
}: {
  exitCode?: number;
  leaves?: () => number[];
} = {}) => {
  const members = new Set<number>();
  const sandbox: Inside = {
    endLeftovers: () => {
      throw new Error('It would end the companions too.');
    },
    members: () => [...members].filter(isRunning),
    run: () => {
      for (const pid of leaves()) {
        members.add(pid);
      }
      return Promise.resolve({ durationMs: 0, ending: 'exited', exitCode, stderr: 'no such table', stdout: '' });
    },
  };
  return { members, sandbox };
};

test('a companion stays beside the actions, and is none of what they left running', async () => {
  const { members, sandbox } = inside();
  const companions = companionsIn(sandbox);
  const companion = await companions.start('database-writer.ts', {});
  expect(companions.running()).toBe(1);
  members.add(newProcess());
  expect(await companions.othersAfter(0)).toBe(1);
  expect(await companions.endLeftovers()).toBe(1);
  expect(sandbox.members()).toHaveLength(1);
  await companion.close();
  expect(sandbox.members()).toEqual([]);
  expect(companions.running()).toBe(0);
});

test('a companion that does not end when it is asked to is reported, and can still be killed', async () => {
  const deaf = () => [newProcess("trap '' TERM; for _ in 1 2 3 4 5 6 7 8 9 10; do sleep 1; done")];
  const { sandbox } = inside({ leaves: deaf });
  const companion = await companionsIn(sandbox).start('database-writer.ts', {});
  // The shell needs a moment until it no longer listens.
  await Bun.sleep(200);
  const refused = await companion.close().catch((error: unknown) => error);
  expect(refused).toMatchObject({ code: 'replay.program-goes-on' });
  await companion.kill();
  expect(sandbox.members()).toEqual([]);
}, 10_000);

test('what ran before a program was started is none of it, and one that was ended meanwhile is reported', async () => {
  const { members, sandbox } = inside();
  members.add(newProcess());
  const companions = companionsIn(sandbox);
  const companion = await companions.start('database-writer.ts', {});
  expect(companions.running()).toBe(1);
  expect(await companions.othersAfter(0)).toBe(1);
  const [, own = 0] = sandbox.members();
  killIfRunning(own);
  while (isRunning(own)) {
    await Bun.sleep(5);
  }
  for (const end of [companion.close, companion.kill]) {
    expect(await end().catch((error: unknown) => error)).toMatchObject({ code: 'replay.program-ended' });
  }
});

test('a program that fails, or that nothing is left of, is refused', async () => {
  const code = { code: 'replay.program-not-started' };
  const failing = companionsIn(inside({ exitCode: 1 }).sandbox).start('database-writer.ts', {});
  expect(await failing.catch((error: unknown) => error)).toMatchObject(code);
  const vanishing = companionsIn(inside({ leaves: () => [] }).sandbox).start('database-writer.ts', {});
  expect(await vanishing.catch((error: unknown) => error)).toMatchObject(code);
});
