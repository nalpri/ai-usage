import { expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeCaptureWideEventSink, makeTestWideEventSinkLayer } from '@ai-usage/effect-runtime';
import { parseUsageEngineCommandCompletion } from '@ai-usage/usage-engine-control';
import { UsageStoreError } from '@ai-usage/usage-store/reader';
import { setUsageStoreConnectionsForTesting } from '@ai-usage/usage-store/testing';
import { Effect, Exit } from 'effect';
import { app } from './app';
import { CliRuntime } from './runtime';
import { readOptionalCurrentPortableConfig } from './usage-read-model';

const storeFailure = (reason: UsageStoreError['reason']) =>
  new UsageStoreError({ message: 'Fixture read failed', operation: 'fixture', reason });

const commandFixture = (argv: string[]) => {
  const root = path.join(tmpdir(), `cli-read-${crypto.randomUUID()}`);
  const dbPath = path.join(root, 'absent.sqlite');
  const controller = new AbortController();
  const commands: string[] = [];
  const sink = makeCaptureWideEventSink();
  const program = app.pipe(
    Effect.provideService(CliRuntime, {
      argv,
      paths: {
        configCwd: root,
        databasePath: dbPath,
        homeDirectory: root,
        operatorCwd: root,
        stateDirectory: root,
        temporaryRoot: root,
      },
      signal: controller.signal,
      stdoutIsTTY: false,
      usageEngine: {
        execute: (command) => {
          commands.push(command.command);
          return Promise.resolve({
            mode: 'daemon',
            completion: parseUsageEngineCommandCompletion({
              command: 'publish',
              commandId: 'command-a',
              completedAt: '2026-07-30T10:00:01.000Z',
              output: {
                kind: 'publication',
                publication: { publishedAt: '2026-07-30T10:00:00.000Z', revision: 'revision-a' },
              },
              state: 'succeeded',
            }),
          });
        },
      },
    }),
    Effect.provide(makeTestWideEventSinkLayer(sink)),
  );
  return { commands, controller, dbPath, program, sink };
};

for (const mode of ['--stored', '--history']) {
  test(`quota ${mode} does not start a store read after cancellation`, async () => {
    const { commands, controller, dbPath, program, sink } = commandFixture(['quota', mode]);
    let opens = 0;
    const dispose = setUsageStoreConnectionsForTesting(dbPath, {
      withUsageStoreReader: () => {
        opens++;
        return Effect.fail(storeFailure('busy'));
      },
    });
    try {
      controller.abort();
      const exit = await Effect.runPromiseExit(program);
      expect(opens).toBe(0);
      expect(Exit.hasInterrupts(exit)).toBe(true);
      expect(commands).toEqual([]);
      expect(sink.events()).toMatchObject([{ boundary: 'cli.quota', outcome: 'interrupted' }]);
    } finally {
      dispose();
    }
  });

  test(`quota ${mode} interrupts the active reader before finishing its trace`, async () => {
    const { commands, controller, dbPath, program, sink } = commandFixture(['quota', mode]);
    const phases: string[] = [];
    const dispose = setUsageStoreConnectionsForTesting(dbPath, {
      withUsageStoreReader: () =>
        Effect.gen(function* () {
          phases.push('opened');
          controller.abort();
          yield* Effect.yieldNow;
          return yield* Effect.fail(storeFailure('busy'));
        }).pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              phases.push('interrupted');
            }),
          ),
        ),
    });
    try {
      const exit = await Effect.runPromiseExit(program);
      expect(phases).toEqual(['opened', 'interrupted']);
      expect(Exit.hasInterrupts(exit)).toBe(true);
      expect(commands).toEqual([]);
      expect(sink.events()).toMatchObject([{ boundary: 'cli.quota', outcome: 'interrupted' }]);
    } finally {
      dispose();
    }
  });

  test.each(['busy', 'schema-too-new', 'corrupt'] as const)(
    `quota ${mode} reports %s as a typed failure`,
    async (reason) => {
      const { commands, dbPath, program, sink } = commandFixture(['quota', mode]);
      const failure = storeFailure(reason);
      const dispose = setUsageStoreConnectionsForTesting(dbPath, { withUsageStoreReader: () => Effect.fail(failure) });
      try {
        expect(await Effect.runPromise(Effect.flip(program))).toBe(failure);
        expect(commands).toEqual([]);
        expect(sink.events()).toMatchObject([{ boundary: 'cli.quota', outcome: 'failure' }]);
      } finally {
        dispose();
      }
    },
  );
}

test.each(['machine-unavailable', 'schema-too-old', 'store-missing', 'busy', 'schema-too-new', 'corrupt'] as const)(
  'machine limits publication and a single retry to initialization failures (%s)',
  async (reason) => {
    const { commands, dbPath, program } = commandFixture(['machine']);
    const initialize = ['machine-unavailable', 'schema-too-old', 'store-missing'].includes(reason);
    let opens = 0;
    const first = storeFailure(reason);
    const retry = storeFailure('machine-unavailable');
    const dispose = setUsageStoreConnectionsForTesting(dbPath, {
      withUsageStoreReader: () => {
        opens++;
        if (opens > 2) {
          throw new Error('Unexpected extra machine read');
        }
        return Effect.fail(opens === 1 ? first : retry);
      },
    });
    try {
      expect(await Effect.runPromise(Effect.flip(program))).toBe(initialize ? retry : first);
      expect(commands).toEqual(initialize ? ['publish'] : []);
      expect(opens).toBe(initialize ? 2 : 1);
    } finally {
      dispose();
    }
  },
);

test.each(['store-missing', 'revision-unavailable', 'revision-expired', 'busy', 'schema-too-old', 'corrupt'] as const)(
  'optional grouping ignores absent revisions and preserves other failures (%s)',
  async (reason) => {
    const dbPath = path.join(tmpdir(), `absent-${crypto.randomUUID()}.sqlite`);
    const failure = storeFailure(reason);
    const dispose = setUsageStoreConnectionsForTesting(dbPath, { withUsageStoreReader: () => Effect.fail(failure) });
    try {
      const read = readOptionalCurrentPortableConfig({ dbPath, signal: new AbortController().signal });
      if (['store-missing', 'revision-unavailable', 'revision-expired'].includes(reason)) {
        expect(await Effect.runPromise(read)).toBeUndefined();
      } else {
        expect(await Effect.runPromise(Effect.flip(read))).toBe(failure);
      }
    } finally {
      dispose();
    }
  },
);
