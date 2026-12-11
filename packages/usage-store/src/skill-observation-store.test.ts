import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { completeSkillObservationCollection, type SkillObservation } from '@ai-usage/report-core/skill-observation';
import { SKILL_OBSERVATION_OBSERVABLE_HARNESS_KEYS } from '@ai-usage/report-core/skill-observation-evidence';
import { Effect } from 'effect';
import { querySkillObservations, type UsageStoreError } from './reader';
import { queryUsageStoreGeneration } from './report-rows';
import { importSkillObservations, initializeUsageStore, retainSkillObservations } from './writer';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const MACHINE = 'machine-a';
const EXPECTED_OBSERVABLE_HARNESSES = SKILL_OBSERVATION_OBSERVABLE_HARNESS_KEYS;
const ARGUMENT_COLUMN_PATTERN = /arg(ument)?s$/u;

const observation = (overrides: Partial<SkillObservation> = {}): SkillObservation => ({
  argsPresent: false,
  harnessKey: 'claude',
  observationKey: 'toolu_01',
  observedAt: '2026-08-01T09:00:00.000Z',
  projectPath: '/home/alex/Projects/report',
  resolvedPath: '/home/alex/.claude/skills/improve',
  sessionId: 'session-1',
  skillName: 'improve',
  success: true,
  tier: 'declared',
  ...overrides,
});

const createStore = async (name: string): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), `usage-store-${name}-`));
  temporaryRoots.push(root);
  return path.join(root, 'usage-store.sqlite');
};

describe('skill observation store', () => {
  test('round-trips an observation whose resolved path is null', async () => {
    const dbPath = await createStore('skill-null-path');
    const bundled = observation({
      observationKey: 'toolu_bundled',
      resolvedPath: null,
      skillName: 'artifact-design',
    });

    const imported = await Effect.runPromise(
      importSkillObservations({ dbPath, machineId: MACHINE, observations: [bundled] }),
    );
    const read = await Effect.runPromise(querySkillObservations({ dbPath }));

    expect(imported).toEqual({ inserted: 1, rejected: 0, stateChanged: false, unchanged: 0, updated: 0 });
    expect(read.skipped).toBe(0);
    expect(read.truncated).toBe(false);
    expect(read.producerProofValidUntil).toBeNull();
    // The read path re-validates every persisted row, so a null resolved path
    // has to survive validation, not merely survive the write.
    expect(read.observations.map(({ observation: value }) => value)).toEqual([bundled]);
    expect(read.observations[0]?.machineId).toBe(MACHINE);
  });

  test('keeps declared, inferred, and exposed observations of one skill apart', async () => {
    const dbPath = await createStore('skill-tiers');
    await Effect.runPromise(
      importSkillObservations({
        dbPath,
        machineId: MACHINE,
        observations: [
          observation({ harnessKey: 'claude', observationKey: 'a', tier: 'declared' }),
          observation({ argsPresent: null, harnessKey: 'codex', observationKey: 'b', success: null, tier: 'inferred' }),
          observation({ argsPresent: null, harnessKey: 'codex', observationKey: 'c', success: null, tier: 'exposed' }),
        ],
      }),
    );

    const all = await Effect.runPromise(querySkillObservations({ dbPath, skillName: 'improve' }));
    const declared = await Effect.runPromise(querySkillObservations({ dbPath, tier: 'declared' }));
    const inferred = await Effect.runPromise(querySkillObservations({ dbPath, tier: 'inferred' }));
    const exposed = await Effect.runPromise(querySkillObservations({ dbPath, tier: 'exposed' }));

    expect(all.observations).toHaveLength(3);
    expect(declared.observations).toHaveLength(1);
    expect(inferred.observations).toHaveLength(1);
    expect(exposed.observations).toHaveLength(1);
    expect(all.observations.map(({ observation: value }) => value.tier).sort()).toEqual([
      'declared',
      'exposed',
      'inferred',
    ]);
  });

  test('classifies persisted row refusals by their stored tier capability', async () => {
    const dbPath = await createStore('skill-refusal-capability');
    await Effect.runPromise(
      importSkillObservations({
        dbPath,
        machineId: MACHINE,
        observations: [
          observation({ observationKey: 'declared-invalid', tier: 'declared' }),
          observation({ harnessKey: 'codex', observationKey: 'exposed-invalid', tier: 'exposed' }),
        ],
      }),
    );
    const db = new Database(dbPath, { create: false, readwrite: true });
    db.query("UPDATE skill_observations SET observed_at = 'not-a-timestamp'").run();
    db.close(true);

    const read = await Effect.runPromise(querySkillObservations({ dbPath }));

    expect(read.observations).toEqual([]);
    expect(read.refusedRows).toEqual({ exposure: 1, invocation: 1, unknown: 0 });
    expect(read.skipped).toBe(2);
  });

  test('re-importing an unchanged observation neither multiplies nor rewrites the row', async () => {
    const dbPath = await createStore('skill-idempotent');
    const firstImportedAt = new Date('2026-08-20T10:00:00.000Z');
    const first = await Effect.runPromise(
      importSkillObservations({
        dbPath,
        importedAt: firstImportedAt,
        machineId: MACHINE,
        observations: [observation()],
      }),
    );
    const second = await Effect.runPromise(
      importSkillObservations({
        dbPath,
        importedAt: new Date('2026-08-20T10:01:00.000Z'),
        machineId: MACHINE,
        observations: [observation()],
      }),
    );
    const read = await Effect.runPromise(querySkillObservations({ dbPath }));

    expect(first).toEqual({ inserted: 1, rejected: 0, stateChanged: false, unchanged: 0, updated: 0 });
    expect(second).toEqual({ inserted: 0, rejected: 0, stateChanged: false, unchanged: 1, updated: 0 });
    expect(read.observations).toHaveLength(1);
    expect(read.observations[0]).toMatchObject({
      firstObservedAt: firstImportedAt.toISOString(),
      lastObservedAt: firstImportedAt.toISOString(),
    });
  });

  test('the same observation key in two harnesses is two observations', async () => {
    const dbPath = await createStore('skill-harness-scope');
    await Effect.runPromise(
      importSkillObservations({
        dbPath,
        machineId: MACHINE,
        observations: [
          observation({ harnessKey: 'claude', observationKey: 'shared' }),
          observation({ argsPresent: null, harnessKey: 'opencode', observationKey: 'shared' }),
        ],
      }),
    );

    const read = await Effect.runPromise(querySkillObservations({ dbPath }));
    expect(read.observations.map(({ observation: value }) => value.harnessKey).sort()).toEqual(['claude', 'opencode']);
  });

  test('counts a malformed observation as rejected instead of dropping it silently', async () => {
    const dbPath = await createStore('skill-rejected');
    const result = await Effect.runPromise(
      importSkillObservations({
        dbPath,
        machineId: MACHINE,
        observations: [observation(), { harnessKey: 'claude', skillName: 'improve' }, { tier: 'nonsense' }],
      }),
    );

    expect(result).toEqual({ inserted: 1, rejected: 2, stateChanged: false, unchanged: 0, updated: 0 });
  });

  test('persists known exposure rejection separately and hedges an unknown tier', async () => {
    const exposureDbPath = await createStore('skill-exposed-store-rejection');
    const unknownDbPath = await createStore('skill-unknown-store-rejection');
    const complete = completeSkillObservationCollection();
    const exposed = await Effect.runPromise(
      importSkillObservations({
        collection: { completeness: complete, harnessKey: 'codex' },
        dbPath: exposureDbPath,
        machineId: MACHINE,
        observations: [{ ...observation({ harnessKey: 'codex', tier: 'exposed' }), observedAt: 'invalid' }],
      }),
    );
    const unknown = await Effect.runPromise(
      importSkillObservations({
        collection: { completeness: completeSkillObservationCollection(), harnessKey: 'codex' },
        dbPath: unknownDbPath,
        machineId: MACHINE,
        observations: [{ ...observation({ harnessKey: 'codex' }), observedAt: 'invalid', tier: 'future' }],
      }),
    );

    const exposureRead = await Effect.runPromise(querySkillObservations({ dbPath: exposureDbPath }));
    const unknownRead = await Effect.runPromise(querySkillObservations({ dbPath: unknownDbPath }));

    expect(exposed.rejected).toBe(1);
    expect(exposureRead.collectionExposureIncomplete).toBe(true);
    expect(exposureRead.collectionInvocationIncomplete).toBe(false);
    expect(unknown.rejected).toBe(1);
    expect(unknownRead.collectionExposureIncomplete).toBe(false);
    expect(unknownRead.collectionInvocationIncomplete).toBe(true);
  });

  test('rejects malformed producer completeness through the typed input boundary', async () => {
    const dbPath = await createStore('skill-invalid-completeness');

    const result = await Effect.runPromise(
      Effect.result(
        importSkillObservations({
          collection: null as never,
          dbPath,
          machineId: MACHINE,
          observations: [],
        }),
      ),
    );

    expect(result).toMatchObject({ _tag: 'Failure', failure: { reason: 'invalid-input' } });
  });

  test('rejects an unknown expected producer instead of certifying an empty roster', async () => {
    const dbPath = await createStore('skill-invalid-producer-roster');
    await Effect.runPromise(initializeUsageStore({ dbPath }));

    const result = await Effect.runPromise(
      Effect.result(
        querySkillObservations({
          dbPath,
          expectedProducerHarnessKeys: ['claud'],
          machineId: MACHINE,
        }),
      ),
    );

    expect(result).toMatchObject({ _tag: 'Failure', failure: { reason: 'invalid-input' } });
  });

  test('rejects an observable harness filter outside the expected producer roster', async () => {
    const dbPath = await createStore('skill-inconsistent-producer-filter');
    await Effect.runPromise(initializeUsageStore({ dbPath }));

    const result = await Effect.runPromise(
      Effect.result(
        querySkillObservations({
          dbPath,
          expectedProducerHarnessKeys: ['codex'],
          harnessKey: 'claude',
          machineId: MACHINE,
        }),
      ),
    );

    expect(result).toMatchObject({ _tag: 'Failure', failure: { reason: 'invalid-input' } });
  });

  test('treats an empty store without producer state as pre-collection evidence', async () => {
    const dbPath = await createStore('skill-empty-uncollected');
    await Effect.runPromise(initializeUsageStore({ dbPath }));

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        machineId: MACHINE,
      }),
    );

    expect(read.observations).toEqual([]);
    expect(read.collectionInvocationIncomplete).toBe(true);
    expect(read.collectionExposureIncomplete).toBe(true);
    expect(read.producerCompletenessMissing).toBe(true);
  });

  test('treats an explicit complete empty sweep as complete evidence', async () => {
    const dbPath = await createStore('skill-empty-complete');
    await Effect.runPromise(
      importSkillObservations({
        collection: { completeness: completeSkillObservationCollection(), harnessKey: 'claude' },
        dbPath,
        machineId: MACHINE,
        observations: [],
      }),
    );

    const read = await Effect.runPromise(querySkillObservations({ dbPath }));

    expect(read.observations).toEqual([]);
    expect(read.collectionInvocationIncomplete).toBe(false);
    expect(read.collectionExposureIncomplete).toBe(false);
    expect(read.producerCompletenessMissing).toBe(false);
  });

  test('keeps a global read incomplete when only one expected producer completed', async () => {
    const dbPath = await createStore('skill-partial-producer-roster');
    await Effect.runPromise(
      importSkillObservations({
        collection: { completeness: completeSkillObservationCollection(), harnessKey: 'claude' },
        dbPath,
        machineId: MACHINE,
        observations: [],
      }),
    );

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        machineId: MACHINE,
      }),
    );

    expect(read.collectionInvocationIncomplete).toBe(true);
    expect(read.producerCompletenessMissing).toBe(true);
  });

  test('keeps a global read incomplete when only two expected producers completed', async () => {
    const dbPath = await createStore('skill-two-producers');
    for (const harnessKey of ['claude', 'codex'] as const) {
      await Effect.runPromise(
        importSkillObservations({
          collection: { completeness: completeSkillObservationCollection(), harnessKey },
          dbPath,
          machineId: MACHINE,
          observations: [],
        }),
      );
    }

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        machineId: MACHINE,
      }),
    );

    expect(read.collectionInvocationIncomplete).toBe(true);
    expect(read.producerCompletenessMissing).toBe(true);
  });

  test('accepts completed empty sweeps from every expected observable producer', async () => {
    const dbPath = await createStore('skill-all-producers');
    for (const harnessKey of EXPECTED_OBSERVABLE_HARNESSES) {
      await Effect.runPromise(
        importSkillObservations({
          collection: { completeness: completeSkillObservationCollection(), harnessKey },
          dbPath,
          machineId: MACHINE,
          observations: [],
        }),
      );
    }

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        machineId: MACHINE,
      }),
    );

    expect(read.collectionInvocationIncomplete).toBe(false);
    expect(read.producerCompletenessMissing).toBe(false);
  });

  test('attributes one producer rejection to its own harness and leaves its siblings exact', async () => {
    // The operator's real store: Claude Code and OpenCode collected cleanly, Codex permanently
    // rejected one truncated tool-call line. Before per-harness scoping, that one line turned every
    // Claude Code count on the surface into a floor.
    const dbPath = await createStore('skill-scoped-rejection');
    for (const harnessKey of EXPECTED_OBSERVABLE_HARNESSES) {
      await Effect.runPromise(
        importSkillObservations({
          collection: {
            completeness:
              harnessKey === 'codex'
                ? { exposure: { rejected: 0, truncated: false }, invocation: { rejected: 1, truncated: false } }
                : completeSkillObservationCollection(),
            harnessKey,
          },
          dbPath,
          machineId: MACHINE,
          observations: [],
        }),
      );
    }

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        machineId: MACHINE,
      }),
    );

    // The global answer is unchanged: a cross-harness absence still cannot be proved.
    expect(read.collectionInvocationIncomplete).toBe(true);
    expect(read.producerCompletenessMissing).toBe(false);
    expect(read.collectionInvocationIncompleteHarnessKeys).toEqual(['codex']);
    expect(read.collectionExposureIncompleteHarnessKeys).toEqual([]);
  });

  test('marks every expected harness when producer state is missing rather than guessing whose', async () => {
    const dbPath = await createStore('skill-missing-state-scope');
    await Effect.runPromise(initializeUsageStore({ dbPath }));

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        machineId: MACHINE,
      }),
    );

    expect(read.producerCompletenessMissing).toBe(true);
    expect(read.collectionInvocationIncompleteHarnessKeys).toEqual([...EXPECTED_OBSERVABLE_HARNESSES].sort());
    expect(read.collectionExposureIncompleteHarnessKeys).toEqual([...EXPECTED_OBSERVABLE_HARNESSES].sort());
  });

  test('keeps exposure-only rejection off the invocation channel of the same harness', async () => {
    const dbPath = await createStore('skill-scoped-exposure-rejection');
    for (const harnessKey of EXPECTED_OBSERVABLE_HARNESSES) {
      await Effect.runPromise(
        importSkillObservations({
          collection: {
            completeness:
              harnessKey === 'codex'
                ? { exposure: { rejected: 2, truncated: false }, invocation: { rejected: 0, truncated: false } }
                : completeSkillObservationCollection(),
            harnessKey,
          },
          dbPath,
          machineId: MACHINE,
          observations: [],
        }),
      );
    }

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        machineId: MACHINE,
      }),
    );

    expect(read.collectionInvocationIncompleteHarnessKeys).toEqual([]);
    expect(read.collectionExposureIncompleteHarnessKeys).toEqual(['codex']);
  });

  test('requires every producer answer to be recent before proving an empty history', async () => {
    const dbPath = await createStore('skill-stale-producers');
    for (const harnessKey of EXPECTED_OBSERVABLE_HARNESSES) {
      await Effect.runPromise(
        importSkillObservations({
          collection: { completeness: completeSkillObservationCollection(), harnessKey },
          dbPath,
          importedAt: new Date('2026-08-01T09:00:00.000Z'),
          machineId: MACHINE,
          observations: [],
        }),
      );
    }

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        machineId: MACHINE,
        minimumProducerCollectedAt: '2026-08-01T09:05:00.000Z',
      }),
    );

    expect(read.collectionExposureIncomplete).toBe(true);
    expect(read.collectionInvocationIncomplete).toBe(true);
    expect(read.producerCompletenessMissing).toBe(true);
  });

  test('anchors the producer proof deadline to the read cutoff', async () => {
    const dbPath = await createStore('skill-producer-proof-deadline');
    for (const harnessKey of EXPECTED_OBSERVABLE_HARNESSES) {
      await Effect.runPromise(
        importSkillObservations({
          collection: { completeness: completeSkillObservationCollection(), harnessKey },
          dbPath,
          importedAt: new Date('2026-08-01T10:00:00.000Z'),
          machineId: MACHINE,
          observations: [],
        }),
      );
    }

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        machineId: MACHINE,
        minimumProducerCollectedAt: '2026-08-01T09:56:00.000Z',
      }),
    );

    // The four-minute read cutoff is part of a five-minute end-to-end budget. This deadline is
    // fixed before downstream folding and inventory scans, rather than minted when they finish.
    expect(read.producerProofValidUntil).toBe('2026-08-01T10:01:00.000Z');
  });

  test('does not let a disabled producer reuse its last complete answer', async () => {
    const dbPath = await createStore('skill-disabled-producer');
    for (const harnessKey of EXPECTED_OBSERVABLE_HARNESSES) {
      await Effect.runPromise(
        importSkillObservations({
          collection: { completeness: completeSkillObservationCollection(), harnessKey },
          dbPath,
          importedAt: new Date('2026-08-01T09:05:00.000Z'),
          machineId: MACHINE,
          observations: [],
        }),
      );
    }

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        incompleteProducerHarnessKeys: ['opencode'],
        machineId: MACHINE,
        minimumProducerCollectedAt: '2026-08-01T09:00:00.000Z',
      }),
    );

    expect(read.collectionExposureIncomplete).toBe(true);
    expect(read.collectionInvocationIncomplete).toBe(true);
    expect(read.producerCompletenessMissing).toBe(true);
  });

  test('bounds a legacy collection-state read without an expected producer roster', async () => {
    const dbPath = await createStore('skill-bounded-producer-state');
    for (let index = 0; index < 65; index += 1) {
      await Effect.runPromise(
        importSkillObservations({
          collection: { completeness: completeSkillObservationCollection(), harnessKey: 'claude' },
          dbPath,
          machineId: `machine-${index}`,
          observations: [],
        }),
      );
    }

    const read = await Effect.runPromise(querySkillObservations({ dbPath }));

    expect(read.collectionExposureIncomplete).toBe(true);
    expect(read.collectionInvocationIncomplete).toBe(true);
    expect(read.producerCompletenessMissing).toBe(true);
  });

  test('distinguishes a present incomplete producer state from a missing producer state', async () => {
    const dbPath = await createStore('skill-producer-invocation-loss');
    for (const harnessKey of EXPECTED_OBSERVABLE_HARNESSES) {
      const completeness = completeSkillObservationCollection();
      if (harnessKey === 'codex') {
        completeness.invocation.rejected = 1;
      }
      await Effect.runPromise(
        importSkillObservations({
          collection: { completeness, harnessKey },
          dbPath,
          machineId: MACHINE,
          observations: [],
        }),
      );
    }

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        machineId: MACHINE,
      }),
    );

    expect(read.collectionInvocationIncomplete).toBe(true);
    expect(read.producerCompletenessMissing).toBe(false);
  });

  test('keeps invocation evidence complete when only producer exposure is incomplete', async () => {
    const dbPath = await createStore('skill-producer-exposure-loss');
    for (const harnessKey of EXPECTED_OBSERVABLE_HARNESSES) {
      const completeness = completeSkillObservationCollection();
      if (harnessKey === 'codex') {
        completeness.exposure.truncated = true;
      }
      await Effect.runPromise(
        importSkillObservations({
          collection: { completeness, harnessKey },
          dbPath,
          machineId: MACHINE,
          observations: [],
        }),
      );
    }

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        machineId: MACHINE,
      }),
    );

    expect(read.collectionExposureIncomplete).toBe(true);
    expect(read.collectionInvocationIncomplete).toBe(false);
    expect(read.producerCompletenessMissing).toBe(false);
  });

  test('a filtered observable read requires only its producer state', async () => {
    const dbPath = await createStore('skill-filtered-observable');
    await Effect.runPromise(
      importSkillObservations({
        collection: { completeness: completeSkillObservationCollection(), harnessKey: 'claude' },
        dbPath,
        machineId: MACHINE,
        observations: [],
      }),
    );

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        harnessKey: 'claude',
        machineId: MACHINE,
      }),
    );

    expect(read.collectionInvocationIncomplete).toBe(false);
    expect(read.producerCompletenessMissing).toBe(false);
  });

  test('does not invent producer incompleteness for an unobservable harness filter', async () => {
    const dbPath = await createStore('skill-empty-cursor');
    await Effect.runPromise(initializeUsageStore({ dbPath }));

    const read = await Effect.runPromise(
      querySkillObservations({
        dbPath,
        expectedProducerHarnessKeys: EXPECTED_OBSERVABLE_HARNESSES,
        harnessKey: 'cursor',
        machineId: MACHINE,
      }),
    );

    expect(read.observations).toEqual([]);
    expect(read.collectionInvocationIncomplete).toBe(false);
    expect(read.collectionExposureIncomplete).toBe(false);
    expect(read.producerCompletenessMissing).toBe(false);
  });

  test('persists producer incompleteness even for an empty sweep', async () => {
    const dbPath = await createStore('skill-empty-incomplete');
    const completeness = completeSkillObservationCollection();
    completeness.invocation.truncated = true;

    const imported = await Effect.runPromise(
      importSkillObservations({
        collection: { completeness, harnessKey: 'claude' },
        dbPath,
        machineId: MACHINE,
        observations: [],
      }),
    );
    const read = await Effect.runPromise(querySkillObservations({ dbPath }));

    expect(imported).toEqual({ inserted: 0, rejected: 0, stateChanged: true, unchanged: 0, updated: 0 });
    expect(read.observations).toEqual([]);
    expect(read.collectionInvocationIncomplete).toBe(true);
    expect(read.collectionExposureIncomplete).toBe(false);
    expect(read.producerCompletenessMissing).toBe(false);
  });

  test('treats legacy observable rows without collection state as incomplete', async () => {
    const dbPath = await createStore('skill-legacy-completeness');
    await Effect.runPromise(
      importSkillObservations({
        dbPath,
        machineId: MACHINE,
        observations: [observation()],
      }),
    );

    const read = await Effect.runPromise(querySkillObservations({ dbPath }));

    expect(read.collectionInvocationIncomplete).toBe(true);
    expect(read.collectionExposureIncomplete).toBe(true);
    expect(read.producerCompletenessMissing).toBe(true);
  });

  test('advances generation only when the durable completeness answer changes', async () => {
    const dbPath = await createStore('skill-completeness-generation');
    const incomplete = completeSkillObservationCollection();
    incomplete.invocation.rejected = 1;
    const batch = {
      collection: { completeness: incomplete, harnessKey: 'claude' },
      dbPath,
      machineId: MACHINE,
      observations: [observation()],
    } as const;

    const first = await Effect.runPromise(importSkillObservations(batch));
    const afterFirst = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));
    const repeat = await Effect.runPromise(importSkillObservations(batch));
    const afterRepeat = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));
    const cleared = await Effect.runPromise(
      importSkillObservations({
        ...batch,
        collection: { completeness: completeSkillObservationCollection(), harnessKey: 'claude' },
      }),
    );
    const read = await Effect.runPromise(querySkillObservations({ dbPath }));

    expect(first.stateChanged).toBe(true);
    expect(repeat.stateChanged).toBe(false);
    expect(afterRepeat).toBe(afterFirst);
    expect(cleared.stateChanged).toBe(true);
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBeGreaterThan(afterRepeat);
    expect(read.collectionInvocationIncomplete).toBe(false);
    expect(read.producerCompletenessMissing).toBe(false);
  });

  test('keeps exposure-only producer loss separate from invocation completeness', async () => {
    const dbPath = await createStore('skill-exposure-incomplete');
    const completeness = completeSkillObservationCollection();
    completeness.exposure.rejected = 2;
    await Effect.runPromise(
      importSkillObservations({
        collection: { completeness, harnessKey: 'codex' },
        dbPath,
        machineId: MACHINE,
        observations: [],
      }),
    );

    const read = await Effect.runPromise(querySkillObservations({ dbPath }));
    expect(read.collectionExposureIncomplete).toBe(true);
    expect(read.collectionInvocationIncomplete).toBe(false);
    expect(read.producerCompletenessMissing).toBe(false);
  });

  test('rolls observation rows and completeness back together', async () => {
    const dbPath = await createStore('skill-completeness-rollback');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const db = new Database(dbPath, { create: false, readwrite: true });
    db.exec(`
      CREATE TRIGGER fail_skill_collection_state
      BEFORE INSERT ON skill_observation_collection_state
      BEGIN
        SELECT RAISE(ABORT, 'injected collection-state failure');
      END
    `);
    db.close(true);

    const result = await Effect.runPromise(
      Effect.result(
        importSkillObservations({
          collection: { completeness: completeSkillObservationCollection(), harnessKey: 'claude' },
          dbPath,
          machineId: MACHINE,
          observations: [observation()],
        }),
      ),
    );
    const read = await Effect.runPromise(querySkillObservations({ dbPath }));

    expect(result._tag).toBe('Failure');
    expect(read.observations).toEqual([]);
    // The failed transaction left neither observations nor a completeness state. That is the same
    // authoritative pre-collection state as a new store, not a completed empty sweep.
    expect(read.collectionInvocationIncomplete).toBe(true);
    expect(read.producerCompletenessMissing).toBe(true);
  });

  test('the table holds exactly the expected columns, so no argument column can be added', async () => {
    const dbPath = await createStore('skill-no-args');
    await Effect.runPromise(
      importSkillObservations({ dbPath, machineId: MACHINE, observations: [observation({ argsPresent: true })] }),
    );

    const store = new Database(dbPath, { create: false, readonly: true });
    const columns = store.query('PRAGMA table_info(skill_observations)').all() as { name: string }[];
    store.close(true);

    // Asserted as an exact set rather than an absence check: `args_text` or
    // `input_args` would slip past a test that only proves one name is missing.
    // Widening this list is a deliberate act, and adding a column that holds
    // argument prose would violate ADR 0022.
    expect(columns.map(({ name }) => name).sort()).toEqual([
      'args_present',
      'first_observed_at',
      'harness_key',
      'id',
      'last_observed_at',
      'machine_id',
      'observation_key',
      'observed_at',
      'project_path',
      'resolved_path',
      'session_id',
      'skill_name',
      'success',
      'tier',
    ]);
    expect(columns.some(({ name }) => ARGUMENT_COLUMN_PATTERN.test(name))).toBe(false);
  });

  test('a changed extraction under the same identity is reported as an update and bumps the generation', async () => {
    const dbPath = await createStore('skill-updated');
    await Effect.runPromise(
      importSkillObservations({
        dbPath,
        machineId: MACHINE,
        observations: [observation({ resolvedPath: '/home/alex/.claude/skills/old' })],
      }),
    );
    const generationBefore = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));

    // The same harness call, re-read by a collector that now resolves the path
    // correctly. The row is rewritten, so saying "unchanged" would be false.
    const corrected = await Effect.runPromise(
      importSkillObservations({
        dbPath,
        machineId: MACHINE,
        observations: [observation({ resolvedPath: '/home/alex/.claude/skills/new' })],
      }),
    );
    const read = await Effect.runPromise(querySkillObservations({ dbPath }));

    expect(corrected).toEqual({ inserted: 0, rejected: 0, stateChanged: false, unchanged: 0, updated: 1 });
    expect(read.observations).toHaveLength(1);
    expect(read.observations[0]?.observation.resolvedPath).toBe('/home/alex/.claude/skills/new');
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBeGreaterThan(generationBefore);
  });

  test('every semantic field is compared, so no durable rewrite reports as unchanged', async () => {
    const variants = [
      observation({ skillName: 'other-skill' }),
      observation({ observedAt: '2026-08-02T09:00:00.000Z' }),
      observation({ projectPath: '/home/alex/Projects/other' }),
      observation({ resolvedPath: null }),
      observation({ argsPresent: true }),
      observation({ success: false }),
    ];

    for (const [index, variant] of variants.entries()) {
      const dbPath = await createStore(`skill-field-${index}`);
      await Effect.runPromise(importSkillObservations({ dbPath, machineId: MACHINE, observations: [observation()] }));
      const result = await Effect.runPromise(
        importSkillObservations({ dbPath, machineId: MACHINE, observations: [variant] }),
      );
      expect(result.updated).toBe(1);
      expect(result.unchanged).toBe(0);
    }
  });

  test('an unchanged re-import does not advance the store generation', async () => {
    const dbPath = await createStore('skill-generation');
    await Effect.runPromise(importSkillObservations({ dbPath, machineId: MACHINE, observations: [observation()] }));

    const generationAfterInsert = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));
    const repeat = await Effect.runPromise(
      importSkillObservations({ dbPath, machineId: MACHINE, observations: [observation()] }),
    );
    const generationAfterRepeat = await Effect.runPromise(queryUsageStoreGeneration({ dbPath }));

    // The collectors re-import the same observations on every sweep. Bumping the
    // generation for an unchanged repeat would invalidate the served report once
    // per collection cycle for no reason.
    expect(repeat).toEqual({ inserted: 0, rejected: 0, stateChanged: false, unchanged: 1, updated: 0 });
    expect(generationAfterRepeat).toBe(generationAfterInsert);

    const added = await Effect.runPromise(
      importSkillObservations({
        dbPath,
        machineId: MACHINE,
        observations: [observation({ observationKey: 'toolu_02' })],
      }),
    );
    expect(added.inserted).toBe(1);
    expect(await Effect.runPromise(queryUsageStoreGeneration({ dbPath }))).toBeGreaterThan(generationAfterRepeat);
  });

  test('rejects a read budget outside its bounds', async () => {
    const dbPath = await createStore('skill-budget');
    await Effect.runPromise(importSkillObservations({ dbPath, machineId: MACHINE, observations: [observation()] }));

    const result = await Effect.runPromise(Effect.result(querySkillObservations({ dbPath, maximumObservations: 0 })));

    expect(result._tag).toBe('Failure');
    expect((result as { failure: UsageStoreError }).failure.reason).toBe('invalid-input');
  });

  test('retention deletes only exposed observations older than the window', async () => {
    const dbPath = await createStore('skill-retention');
    const now = Date.parse('2026-08-01T00:00:00.000Z');
    await Effect.runPromise(
      importSkillObservations({
        dbPath,
        machineId: MACHINE,
        observations: [
          observation({ observationKey: 'historical-declared', observedAt: '2024-01-01T00:00:00.000Z' }),
          observation({
            observationKey: 'historical-inferred',
            observedAt: '2024-01-02T00:00:00.000Z',
            tier: 'inferred',
          }),
          observation({
            observationKey: 'expired-exposure',
            observedAt: '2024-01-03T00:00:00.000Z',
            tier: 'exposed',
          }),
          observation({ observationKey: 'current-exposure', observedAt: '2026-07-31T00:00:00.000Z', tier: 'exposed' }),
        ],
      }),
    );

    const retained = await Effect.runPromise(
      retainSkillObservations({ dbPath, exposureRetentionMs: 30 * 24 * 60 * 60 * 1000, now }),
    );
    const read = await Effect.runPromise(querySkillObservations({ dbPath }));

    expect({
      deleted: retained.deleted,
      observationKeys: read.observations.map(({ observation: value }) => value.observationKey).sort(),
    }).toEqual({
      deleted: 1,
      observationKeys: ['current-exposure', 'historical-declared', 'historical-inferred'],
    });
  });

  test('a rescan cutoff refuses expired exposure without discarding invocation history', async () => {
    const dbPath = await createStore('skill-retention-rescan');
    const imported = await Effect.runPromise(
      importSkillObservations({
        dbPath,
        machineId: MACHINE,
        minimumExposureObservedAt: '2026-01-01T00:00:00.000Z',
        observations: [
          observation({ observationKey: 'historical-declared', observedAt: '2024-01-01T00:00:00.000Z' }),
          observation({
            observationKey: 'historical-inferred',
            observedAt: '2024-01-02T00:00:00.000Z',
            tier: 'inferred',
          }),
          observation({
            observationKey: 'expired-exposure',
            observedAt: '2024-01-03T00:00:00.000Z',
            tier: 'exposed',
          }),
          observation({ observationKey: 'current-exposure', observedAt: '2026-07-31T00:00:00.000Z', tier: 'exposed' }),
        ],
      }),
    );
    const read = await Effect.runPromise(querySkillObservations({ dbPath }));

    expect({
      inserted: imported.inserted,
      observationKeys: read.observations.map(({ observation: value }) => value.observationKey).sort(),
    }).toEqual({
      inserted: 3,
      observationKeys: ['current-exposure', 'historical-declared', 'historical-inferred'],
    });
  });
});

/**
 * The ratio these tests use is the one measured on the operator's real store: 78,442 `exposed` rows
 * against 1,481 invocations, because Codex writes one exposure row per catalogue entry per session.
 * Every earlier fixture was small and balanced, which is exactly why a pooled read budget looked
 * correct for months.
 */
describe('skill observation read budgets, at the ratio a real store has', () => {
  const EXPOSED_COUNT = 600;
  const INFERRED_COUNT = 20;
  const DECLARED_COUNT = 10;

  const at = (minute: number): string => new Date(Date.UTC(2026, 7, 1, 0, minute)).toISOString();

  /**
   * Exposure is strictly *more recent* than every invocation, so a recency-ordered pooled read
   * cannot see a single invocation once the budget is smaller than the exposure count. That is the
   * real store's shape: months of invocation history sitting behind three weeks of catalogue rows.
   */
  const floodedStore = async (name: string): Promise<string> => {
    const dbPath = await createStore(name);
    const invocations = [
      ...Array.from({ length: DECLARED_COUNT }, (_value, index) =>
        observation({
          harnessKey: 'claude',
          observationKey: `declared-${index}`,
          observedAt: at(index),
          skillName: `used-skill-${index % 5}`,
          tier: 'declared',
        }),
      ),
      ...Array.from({ length: INFERRED_COUNT }, (_value, index) =>
        observation({
          harnessKey: 'codex',
          observationKey: `inferred-${index}`,
          observedAt: at(DECLARED_COUNT + index),
          skillName: `used-skill-${index % 5}`,
          tier: 'inferred',
        }),
      ),
    ];
    const exposures = Array.from({ length: EXPOSED_COUNT }, (_value, index) =>
      observation({
        harnessKey: 'codex',
        observationKey: `exposed-${index}`,
        observedAt: at(1000 + index),
        skillName: `catalogue-skill-${index % 190}`,
        tier: 'exposed',
      }),
    );
    await Effect.runPromise(
      importSkillObservations({ dbPath, machineId: MACHINE, observations: [...invocations, ...exposures] }),
    );
    return dbPath;
  };

  const tierCounts = (read: { observations: { observation: SkillObservation }[] }): Record<string, number> => {
    const counts: Record<string, number> = {};
    for (const { observation: value } of read.observations) {
      counts[value.tier] = (counts[value.tier] ?? 0) + 1;
    }
    return counts;
  };

  test('reads every invocation first, and spends only what is left on the exposure catalogue', async () => {
    const dbPath = await floodedStore('skill-tier-budget');

    const read = await Effect.runPromise(querySkillObservations({ dbPath, maximumObservations: 100 }));

    // The whole point: a budget far below the exposure count still returns every invocation.
    expect(tierCounts(read)).toEqual({ declared: DECLARED_COUNT, exposed: 70, inferred: INFERRED_COUNT });
    expect(read.observations).toHaveLength(100);
    // Something was left behind, and the response says *which* group. Under a pooled read this
    // budget would have returned 100 exposure rows and no invocation at all.
    expect(read.truncated).toBe(true);
    expect(read.invocationTruncated).toBe(false);
  });

  test('reports the invocation bound when the invocation tiers outgrow the budget themselves', async () => {
    const dbPath = await floodedStore('skill-tier-budget-invocation');

    const read = await Effect.runPromise(querySkillObservations({ dbPath, maximumObservations: 12 }));

    // Now the scarce evidence is itself short, which is the one case an absence claim must not be
    // made on. No exposure row is read at all: the invocation tiers spend the entire budget.
    expect(tierCounts(read)).toEqual({ inferred: 12 });
    expect(read.invocationTruncated).toBe(true);
    expect(read.truncated).toBe(true);
  });

  test('spends nothing on exposure when invocations exactly fill the budget, and still reports it', async () => {
    const dbPath = await floodedStore('skill-tier-budget-exact');

    const read = await Effect.runPromise(
      querySkillObservations({ dbPath, maximumObservations: DECLARED_COUNT + INFERRED_COUNT }),
    );

    // The invocation read fits exactly, so it is *not* truncated — but exposure got a budget of
    // zero, and rows it could not return still exist. A zero-budget page is an existence probe, so
    // the pooled bound is still honest.
    expect(tierCounts(read)).toEqual({ declared: DECLARED_COUNT, inferred: INFERRED_COUNT });
    expect(read.invocationTruncated).toBe(false);
    expect(read.truncated).toBe(true);
  });

  test('returns a complete read as complete when the budget covers everything', async () => {
    const dbPath = await floodedStore('skill-tier-budget-complete');

    const read = await Effect.runPromise(querySkillObservations({ dbPath, maximumObservations: 5000 }));

    expect(read.observations).toHaveLength(EXPOSED_COUNT + INFERRED_COUNT + DECLARED_COUNT);
    expect(read.truncated).toBe(false);
    expect(read.invocationTruncated).toBe(false);
  });

  test('keeps the read in recency order across the two tier pages', async () => {
    const dbPath = await floodedStore('skill-tier-budget-order');

    const read = await Effect.runPromise(querySkillObservations({ dbPath, maximumObservations: 100 }));
    const observedAt = read.observations.map(({ observation: value }) => value.observedAt);

    // Selecting per tier group must not change the order this read documents, only which rows it
    // selects. Callers that assume "most recent first" keep that guarantee.
    expect(observedAt).toEqual([...observedAt].sort().reverse());
  });

  test('a caller that names one tier gets that tier, and only invocation tiers set the invocation bound', async () => {
    const dbPath = await floodedStore('skill-tier-budget-filtered');

    const exposed = await Effect.runPromise(
      querySkillObservations({ dbPath, maximumObservations: 5, tier: 'exposed' }),
    );
    const inferred = await Effect.runPromise(
      querySkillObservations({ dbPath, maximumObservations: 5, tier: 'inferred' }),
    );

    expect(tierCounts(exposed)).toEqual({ exposed: 5 });
    expect(exposed.truncated).toBe(true);
    // A short read of the catalogue is not a short read of the evidence.
    expect(exposed.invocationTruncated).toBe(false);

    expect(tierCounts(inferred)).toEqual({ inferred: 5 });
    expect(inferred.truncated).toBe(true);
    expect(inferred.invocationTruncated).toBe(true);
  });
});

test('a stored skill observation is re-read as the guard judges it, each refusal counted by its tier', async () => {
  const dbPath = await createStore('skill-stored-guard');
  const keys = ['kept', 'padded', 'respelled', 'blank-harness', 'long-session', 'blank-path', 'bad-instant'];
  await Effect.runPromise(
    importSkillObservations({
      dbPath,
      machineId: MACHINE,
      observations: keys.map((observationKey, index) =>
        observation({
          observationKey,
          observedAt: `2026-08-01T09:0${index}:00.000Z`,
          tier: index % 2 === 0 ? 'declared' : 'exposed',
        }),
      ),
    }),
  );
  const db = new Database(dbPath, { create: false, readwrite: true });
  const update = (assignment: string, observationKey: string, value: string | null) =>
    db.query(`UPDATE skill_observations SET ${assignment} = ? WHERE observation_key = ?`).run(value, observationKey);
  update('skill_name', 'padded', '  improve  ');
  update('args_present', 'padded', null);
  update('observed_at', 'respelled', '2026-08-01T11:02:00+02:00');
  update('harness_key', 'blank-harness', '   ');
  update('session_id', 'long-session', 'x'.repeat(513));
  update('project_path', 'blank-path', ' ');
  update('observed_at', 'bad-instant', 'not-a-timestamp');
  db.close(true);

  const read = await Effect.runPromise(querySkillObservations({ dbPath }));

  // Declared rows sit at even indexes, exposed rows at odd ones.
  expect(read.refusedRows).toEqual({ exposure: 2, invocation: 2, unknown: 0 });
  expect(read.skipped).toBe(4);
  expect(read.observations.map(({ observation: value }) => value)).toEqual([
    observation({ observationKey: 'respelled', observedAt: '2026-08-01T09:02:00.000Z', tier: 'declared' }),
    observation({
      argsPresent: null,
      observationKey: 'padded',
      observedAt: '2026-08-01T09:01:00.000Z',
      tier: 'exposed',
    }),
    observation({ observationKey: 'kept', observedAt: '2026-08-01T09:00:00.000Z', tier: 'declared' }),
  ]);
});

describe('a skill observation import SQLite already rolled back', () => {
  test('fails with that failure as its cause, and the observation it wrote first is gone', async () => {
    const dbPath = await createStore('skill-rolled-back');
    await Effect.runPromise(initializeUsageStore({ dbPath }));
    const raw = new Database(dbPath, { create: false, readwrite: true });
    raw.exec(`CREATE TRIGGER refuse_second_skill BEFORE INSERT ON skill_observations WHEN NEW.observation_key = 'second' BEGIN
        SELECT RAISE(ROLLBACK, 'the store refused the second skill observation');
      END`);
    raw.close();

    const failure = await Effect.runPromise(
      Effect.flip(
        importSkillObservations({
          dbPath,
          machineId: MACHINE,
          observations: [observation({ observationKey: 'first' }), observation({ observationKey: 'second' })],
        }),
      ),
    );
    expect(failure.reason).toBe('storage-failure');
    expect(failure.message).toContain('the store refused the second skill observation');
    expect(failure.message).not.toContain('no transaction is active');
    expect((await Effect.runPromise(querySkillObservations({ dbPath }))).observations).toEqual([]);
  });
});
