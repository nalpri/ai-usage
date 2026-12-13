import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { seedHarnessHome } from '@ai-usage/local-machine/testing/harness-home';
import {
  createOpenCodeUnknownSchemaDatabase,
  createOpenCodeV2Database,
  insertV2Message,
  insertV2Session,
  OPENCODE_DATABASE_RELATIVE_PATH,
  OPENCODE_V2_FIXTURE_SKILL_DIR,
  seedOpenCodeV2Scenario,
  v2AssistantData,
} from '@ai-usage/local-machine/testing/opencode-v2-database';
import { Effect } from 'effect';
import { collectCursorResult } from './collectors/cursor';
import { collectOpenCodeResult } from './collectors/opencode';

const temporaryHomes: string[] = [];
const CACHE_VERSION_PATTERN = /"version":(\d+)/;

const makeHome = async (): Promise<string> => {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-db-integration-'));
  temporaryHomes.push(home);
  return home;
};

afterEach(async () => {
  for (const home of temporaryHomes.splice(0)) {
    await rm(home, { force: true, recursive: true });
  }
});

const runAtHome = <A, E>(home: string, effect: Effect.Effect<A, E, LocalHistoryStorage>): Promise<A> =>
  Effect.runPromise(effect.pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))));

describe('real SQLite harness collectors', () => {
  test('collects a nominal multi-model OpenCode session', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['opencode'] });

    const result = await runAtHome(home, collectOpenCodeResult);
    const row = result.rows.find((candidate) => candidate.source?.sourceSessionId === fixture.ids.opencode);

    expect(result.warnings).toEqual([]);
    expect(row?.models).toEqual(['openai/gpt-5', 'anthropic/claude-sonnet-4-6']);
    expect(row?.modelSegments?.map((segment) => segment.model)).toEqual([
      'openai/gpt-5',
      'anthropic/claude-sonnet-4-6',
    ]);
    expect(row?.endDate?.toISOString()).toBe('2026-07-04T10:02:00.000Z');
    expect(row?.source?.vcs).toEqual({
      branches: [],
      headCommit: null,
      partial: false,
      pullRequests: [],
      repository: {
        host: 'github.com',
        ownerPath: 'fixture/ai-usage',
        provenance: 'local-derived',
        webUrl: 'https://github.com/fixture/ai-usage',
      },
    });
    expect(row?.source?.vcs?.branches).toEqual([]);
    expect(row?.source?.vcs?.headCommit).toBeNull();
    expect(row).toMatchObject({
      calls: 3,
      durationMs: 90_000,
      partial: true,
      tokCr: 29,
      tokCw: 5,
      tokIn: 90,
      tokOut: 28,
      tools: 1,
      turns: 1,
    });
  });

  test('invalidates an OpenCode row cache written at an older version', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['opencode'] });
    await runAtHome(home, collectOpenCodeResult);
    const cachePath = join(home, '.config', 'ai-usage', 'opencode-db-cache.json');
    const currentCache = await readFile(cachePath, 'utf8');
    // Derived from the cache the collector just wrote rather than pinned to a
    // literal: every bump of the cache version is a deliberate invalidation,
    // and this test asserts the invalidation, not the number.
    const currentVersion = Number(CACHE_VERSION_PATTERN.exec(currentCache)?.[1]);
    expect(Number.isSafeInteger(currentVersion)).toBe(true);
    const staleCache = currentCache
      .replace('"name":"OpenCode fixture"', '"name":"stale-cache"')
      .replace('"origin":"subagent"', '"origin":"unknown"')
      .replace(`"version":${currentVersion}`, `"version":${currentVersion - 1}`);
    expect(staleCache).toContain('"name":"stale-cache"');
    expect(staleCache).toContain('"origin":"unknown"');
    expect(staleCache).toContain(`"version":${currentVersion - 1}`);
    await writeFile(cachePath, staleCache);

    const result = await runAtHome(home, collectOpenCodeResult);
    const row = result.rows.find((candidate) => candidate.source?.sourceSessionId === fixture.ids.opencode);

    expect(row?.name).toBe('OpenCode fixture');
    expect(row?.origin).toBe('subagent');
    expect(row?.originProvenance).toBeUndefined();
    expect(row?.source?.vcs?.repository?.ownerPath).toBe('fixture/ai-usage');
    expect(await readFile(cachePath, 'utf8')).toContain(`"version":${currentVersion}`);
  });

  test('keeps valid OpenCode sessions when joined message and part JSON are malformed', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['opencode'] });
    const database = new Database(fixture.paths.opencodeDatabase);
    database
      .prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
      .run('invalid-json', fixture.ids.opencode, Date.parse('2026-07-04T10:00:20.000Z'), '{invalid');
    database
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)')
      .run(
        'valid-part-for-invalid-message',
        'invalid-json',
        fixture.ids.opencode,
        Date.parse('2026-07-04T10:00:20.000Z'),
        JSON.stringify({ text: 'ignored invalid message', type: 'text' }),
      );
    database
      .prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
      .run(
        'valid-user-with-invalid-part',
        fixture.ids.opencode,
        Date.parse('2026-07-04T10:00:21.000Z'),
        JSON.stringify({ role: 'user' }),
      );
    database
      .prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?)')
      .run(
        'invalid-part-json',
        'valid-user-with-invalid-part',
        fixture.ids.opencode,
        Date.parse('2026-07-04T10:00:21.000Z'),
        '{invalid',
      );
    database.close();

    const result = await runAtHome(home, collectOpenCodeResult);
    const row = result.rows.find((candidate) => candidate.source?.sourceSessionId === fixture.ids.opencode);

    expect(row).toMatchObject({ calls: 3, tokIn: 90, tokOut: 28, turns: 1 });
  });

  test('collects a session_v2 OpenCode session with embedded tool content through a real database', async () => {
    const home = await makeHome();
    const scenario = await seedOpenCodeV2Scenario(home);
    const t0 = scenario.times.v2ContentStartMs;

    const result = await runAtHome(home, collectOpenCodeResult);
    const row = result.rows.find((candidate) => candidate.source?.sourceSessionId === scenario.ids.v2Content);

    // The malformed assistant row is the only rejected record; non-object
    // content items, idle, synthetic and tokenless compaction rows are not metrics.
    expect(result.warnings.map((warning) => warning.operation)).toEqual(['metricValidation']);
    expect(result.warnings[0]?.rejectedRecords).toBe(1);
    expect(row?.name).toBe('Real session_v2 fixture');
    expect(row?.provider).toBe('Codex sub (OC)');
    expect(row?.models).toEqual(['openai/gpt-6.1-sol']);
    expect(row).toMatchObject({
      calls: 3,
      durationMs: 71_000,
      linesAdded: 4,
      partial: false,
      tokCr: 20,
      tokCw: 4,
      tokIn: 56,
      tokOut: 17,
      tools: 3,
      turns: 1,
    });
    expect(row?.date?.toISOString()).toBe(new Date(t0 + 10_000).toISOString());
    expect(row?.endDate?.toISOString()).toBe(new Date(t0 + 111_000).toISOString());
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      harnessKey: 'opencode',
      observationKey: 'call_skill',
      observedAt: new Date(t0 + 12_000).toISOString(),
      projectPath: '/work/fixture',
      resolvedPath: OPENCODE_V2_FIXTURE_SKILL_DIR,
      sessionId: scenario.ids.v2Content,
      skillName: 'fixture-skill',
      success: true,
      tier: 'declared',
    });
  });

  test('reads a partially migrated OpenCode database once per session and once per message', async () => {
    const home = await makeHome();
    const scenario = await seedOpenCodeV2Scenario(home);

    const result = await runAtHome(home, collectOpenCodeResult);
    const byId = new Map(result.rows.map((row) => [row.source?.sourceSessionId, row]));

    const { claudeAgentOnly, ...usageSessionIds } = scenario.ids;
    expect([...byId.keys()].sort()).toEqual(Object.values(usageSessionIds).sort());
    // Observed in the database, owned by the Claude collector (ADR 0090).
    expect(result.retiredSourceSessionIds).toEqual([claudeAgentOnly]);
    expect(byId.get(scenario.ids.mixed)).toMatchObject({
      calls: 1,
      models: ['openai/gpt-5.5'],
      name: 'Mixed providers',
      partial: true,
      provider: 'Codex sub (OC)',
      tokCr: 0,
      tokCw: 0,
      tokIn: 12,
      tokOut: 3,
      tools: 1,
      turns: 2,
    });
    expect(byId.get(scenario.ids.shared)).toMatchObject({
      calls: 2,
      durationMs: 10_000,
      linesAdded: 5,
      name: 'Shared (v2 title)',
      provider: 'Codex sub (OC)',
      tokIn: 150,
      tokOut: 15,
      tools: 3,
      turns: 2,
    });
    // The migrated message's end time comes from its legacy record, not from
    // the migration stamp its session_message copy carries.
    const a = scenario.times.sharedStartMs;
    expect(byId.get(scenario.ids.shared)?.date?.getTime()).toBe(a + 1000);
    expect(byId.get(scenario.ids.shared)?.endDate?.getTime()).toBe(a + 16_000);
    expect(byId.get(scenario.ids.legacyOnly)).toMatchObject({ calls: 1, name: 'Only in legacy', tokIn: 20, turns: 0 });
    expect(byId.get(scenario.ids.v2Only)).toMatchObject({
      calls: 1,
      name: 'Only in v2',
      provider: 'OpenCode Go',
      tokIn: 7,
    });
  });

  test('declares the same OpenCode retirements from the row cache as from the cold read', async () => {
    const home = await makeHome();
    const scenario = await seedOpenCodeV2Scenario(home);

    const cold = await runAtHome(home, collectOpenCodeResult);
    const cachePath = join(home, '.config', 'ai-usage', 'opencode-db-cache.json');
    const cache = await readFile(cachePath, 'utf8');
    const warm = await runAtHome(home, collectOpenCodeResult);

    expect(cold.retiredSourceSessionIds).toEqual([scenario.ids.claudeAgentOnly]);
    // The store retires idempotently; a first import that never reached it is
    // covered by the next pass re-declaring from the cache.
    expect(cache).toContain(`"retiredSourceSessionIds":["${scenario.ids.claudeAgentOnly}"]`);
    expect(warm.retiredSourceSessionIds).toEqual(cold.retiredSourceSessionIds);
    expect(warm.rows).toEqual(cold.rows);
    expect(warm.warnings).toEqual(cold.warnings);
  });

  test('reports an OpenCode database without a known session schema instead of returning no rows', async () => {
    const home = await makeHome();
    const databasePath = await createOpenCodeUnknownSchemaDatabase(home);

    const result = await runAtHome(home, collectOpenCodeResult);

    expect(result.rows).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatchObject({ harness: 'opencode', operation: 'opencode.schema', path: databasePath });
    expect(result.warnings[0]?.message).toContain('session_v2');
    expect(result.warnings[0]?.message).toContain('kv');
  });

  describe('records of a type or role the reader does not know (plan 159 packet D)', () => {
    const startMs = Date.parse('2026-11-20T09:00:00.000Z');
    const legacyTables = `
      CREATE TABLE session (
        id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, summary_additions INTEGER,
        summary_deletions INTEGER, time_created INTEGER, time_updated INTEGER
      );
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
    `;
    const legacyMessage = (role: string, at: number) =>
      JSON.stringify({
        cost: 0,
        modelID: 'gpt-5.5',
        parentID: null,
        providerID: 'openai',
        role,
        time: { completed: at + 5000, created: at },
        tokens: { input: 20, output: 4 },
      });

    /** One OpenCode database with the schemas asked for; `unknown` adds one unknown record per schema. */
    const seedDatabase = async (home: string, schemas: { legacy: boolean; v2: boolean }, unknown: boolean) => {
      const database = schemas.v2
        ? await createOpenCodeV2Database(home, { legacy: schemas.legacy })
        : await (async () => {
            const databasePath = join(home, OPENCODE_DATABASE_RELATIVE_PATH);
            await mkdir(dirname(databasePath), { recursive: true });
            const legacyOnly = new Database(databasePath, { create: true });
            legacyOnly.exec(legacyTables);
            return legacyOnly;
          })();
      try {
        if (schemas.legacy) {
          database
            .prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run('legacy-session', null, 'Legacy session', '/work/fixture', 1, 0, startMs, startMs + 60_000);
          database
            .prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
            .run('legacy-assistant', 'legacy-session', startMs + 1000, legacyMessage('assistant', startMs + 1000));
          if (unknown) {
            database
              .prepare('INSERT INTO message VALUES (?, ?, ?, ?)')
              .run('legacy-unknown', 'legacy-session', startMs + 2000, legacyMessage('narrator', startMs + 2000));
          }
        }
        if (schemas.v2) {
          insertV2Session(database, { directory: '/work/fixture', id: 'v2-session', title: 'V2 session' }, startMs);
          const message = (id: string, seq: number, type: string, data: string) =>
            insertV2Message(database, { data, id, seq, sessionId: 'v2-session', type }, startMs + seq * 1000);
          const usage = (tokens: { input: number; output: number }, seq: number) =>
            v2AssistantData({ id: 'gpt-6.1-sol', providerID: 'openai' }, tokens, { created: startMs + seq * 1000 }, []);
          message('v2-user', 1, 'user', JSON.stringify({ text: 'Start', time: { created: startMs + 1000 } }));
          message('v2-assistant', 2, 'assistant', usage({ input: 30, output: 6 }, 2));
          // A compaction can be a call in its own right. Neither type is format drift.
          message('v2-compaction', 3, 'compaction', usage({ input: 9, output: 3 }, 3));
          message('v2-idle', 4, 'idle', JSON.stringify({ time: { created: startMs + 4000 } }));
          if (unknown) {
            message('v2-unknown', 5, 'future-kind', usage({ input: 50, output: 10 }, 5));
          }
        }
      } finally {
        database.close();
      }
    };

    const driftWarning = (records: number, types: string) => ({
      harness: 'opencode',
      operation: 'unrecognizedRecordType',
      message: `Ignored ${records} opencode history record(s) of a type or layout this reader does not recognize (types: ${types}); nothing collected depends on them.`,
      rejectedRecords: records,
    });

    test.each([
      { records: 2, schemas: { legacy: true, v2: true }, types: 'narrator, future-kind' },
      { records: 1, schemas: { legacy: true, v2: false }, types: 'narrator' },
      { records: 1, schemas: { legacy: false, v2: true }, types: 'future-kind' },
    ])(
      'legacy $schemas.legacy, session_v2 $schemas.v2: the same rows, and one warning naming them last',
      async ({ records, schemas, types }) => {
        const plainHome = await makeHome();
        const driftHome = await makeHome();
        await seedDatabase(plainHome, schemas, false);
        await seedDatabase(driftHome, schemas, true);

        const plain = await runAtHome(plainHome, collectOpenCodeResult);
        const cold = await runAtHome(driftHome, collectOpenCodeResult);
        const warm = await runAtHome(driftHome, collectOpenCodeResult);

        expect(plain.rows.length).toBe(Number(schemas.legacy) + Number(schemas.v2));
        if (schemas.v2) {
          expect(plain.rows.find((row) => row.source?.sourceSessionId === 'v2-session')).toMatchObject({
            calls: 2,
            tokIn: 39,
            tokOut: 9,
            turns: 1,
          });
        }
        expect(plain.warnings).toEqual([]);
        expect(cold.rows).toEqual(plain.rows);
        expect(cold.retiredSourceSessionIds).toEqual(plain.retiredSourceSessionIds);
        expect(cold.warnings).toEqual([driftWarning(records, types)]);
        // The warm pass is served by the cache entry, which carries both counts.
        const cache = JSON.parse(
          await readFile(join(driftHome, '.config', 'ai-usage', 'opencode-db-cache.json'), 'utf8'),
        );
        expect(Object.values(cache.entries)).toEqual([
          expect.objectContaining({
            reading: expect.objectContaining({ unrecognizedRecords: records, unrecognizedTypes: types.split(', ') }),
          }),
        ]);
        expect(warm).toEqual(cold);
      },
    );

    test('reports broken compaction metrics before drift and never retires a damaged session', async () => {
      const home = await makeHome();
      await seedDatabase(home, { legacy: false, v2: true }, true);
      const database = new Database(join(home, OPENCODE_DATABASE_RELATIVE_PATH));
      try {
        const sessionId = 'damaged';
        insertV2Session(database, { directory: '/work/fixture', id: sessionId, title: null }, startMs);
        const compact = (id: string, seq: number, data: string) =>
          insertV2Message(database, { data, id, seq, sessionId, type: 'compaction' }, startMs + seq * 1000);
        compact(
          'foreign',
          1,
          JSON.stringify({ model: { id: 'opus', providerID: 'claude-agent' }, tokens: { input: 4 } }),
        );
        compact('malformed', 2, '{invalid');
        compact('invalid', 3, JSON.stringify({ tokens: { input: -1 } }));
        compact('wrong-shape', 4, JSON.stringify({ tokens: 'invalid' }));
        compact('marker', 5, JSON.stringify({ recent: 'previous' }));
        compact('boolean', 6, JSON.stringify({ tokens: { input: true } }));
        compact('bad-cache', 7, JSON.stringify({ tokens: { cache: [42] } }));
        compact('empty', 8, JSON.stringify({ cost: 0, tokens: {} }));
        compact('null-input', 9, JSON.stringify({ tokens: { input: null } }));
        compact('unknown', 10, JSON.stringify({ tokens: { future_metric: 123 } }));
      } finally {
        database.close();
      }
      const result = await runAtHome(home, collectOpenCodeResult);
      expect(result.rows.map((row) => row.source?.sourceSessionId)).toEqual(['v2-session']);
      expect(result.retiredSourceSessionIds).toEqual([]);
      expect(result.warnings).toMatchObject([
        { operation: 'metricValidation', rejectedRecords: 8 },
        driftWarning(1, 'future-kind'),
      ]);
    });

    test('names an unknown record after every other warning of the pass', async () => {
      const home = await makeHome();
      await seedDatabase(home, { legacy: false, v2: true }, true);
      const database = new Database(join(home, OPENCODE_DATABASE_RELATIVE_PATH));
      insertV2Message(
        database,
        { data: '{invalid', id: 'v2-malformed', seq: 6, sessionId: 'v2-session', type: 'assistant' },
        startMs + 6000,
      );
      database.close();

      const result = await runAtHome(home, collectOpenCodeResult);

      expect(result.warnings.map((warning) => warning.operation)).toEqual([
        'metricValidation',
        'unrecognizedRecordType',
      ]);
    });
  });

  test('collects partial Cursor composer tokens through a real state database', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['cursor'] });

    const result = await runAtHome(home, collectCursorResult());
    const row = result.rows.find((candidate) => candidate.source?.sourceSessionId === fixture.ids.cursor);

    expect(result.warnings).toEqual([]);
    // Cursor never reclassifies an observed composer under another harness.
    expect(result.retiredSourceSessionIds).toEqual([]);
    expect(row?.source?.vcs).toBeUndefined();
    expect(row).toMatchObject({
      calls: 1,
      costQuota: 0.2,
      model: 'gpt-5.3',
      partial: true,
      project: 'fixture',
      projectPath: fixture.paths.repository,
      tokCr: 5,
      tokCw: 0,
      tokIn: 25,
      tokOut: 7,
      turns: 1,
    });
    expect(row?.models).toBeUndefined();
    expect(row?.source?.sourcePath).toBe(fixture.paths.repository);
  });

  test('does not cache Cursor rows attributed while a workspace read failed', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['cursor'] });
    const workspaceDb = join(fixture.paths.cursorWorkspaceStorage, 'fixture-workspace-hash', 'state.vscdb');
    const intactWorkspaceDb = `${workspaceDb}.intact`;
    await rename(workspaceDb, intactWorkspaceDb);
    await writeFile(workspaceDb, 'not a database');

    const failed = await runAtHome(home, collectCursorResult());
    const failedRow = failed.rows.find((candidate) => candidate.source?.sourceSessionId === fixture.ids.cursor);
    await rename(intactWorkspaceDb, workspaceDb);
    const repaired = await runAtHome(home, collectCursorResult());
    const repairedRow = repaired.rows.find((candidate) => candidate.source?.sourceSessionId === fixture.ids.cursor);
    const cached = await runAtHome(home, collectCursorResult());

    // The failing pass is honest about its attribution gap...
    expect(failed.warnings).toHaveLength(1);
    expect(failed.warnings[0]?.message).toContain('Failed to read a Cursor workspace database');
    expect(failed.warnings[0]?.path).toBe(workspaceDb);
    expect(failedRow?.project).toBe('');
    expect(failedRow?.projectPath).toBeUndefined();
    // ...and is not served from the row cache once the workspace reads again: the
    // state database did not change, the attribution did.
    expect(repaired.warnings).toEqual([]);
    expect(repairedRow).toMatchObject({ project: 'fixture', projectPath: fixture.paths.repository });
    expect(cached.rows).toEqual(repaired.rows);
    expect(cached.warnings).toEqual([]);
  });

  test('reconciles Cursor DB and CSV without double counting the DB usage', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['cursor'] });
    const csvPath = join(home, 'cursor-usage.csv');
    await writeFile(
      csvPath,
      [
        'Date,User,Cloud Agent ID,Automation ID,Kind,Model,Max Mode,Input (w/ Cache Write),Input (w/o Cache Write),Cache Read,Output Tokens,Total Tokens,Cost',
        '"2026-07-05T11:00:30.000Z","fixture@example.com","","","Included","gpt-5.3","No","0","25","5","7","37","0.20"',
        '"2026-07-05T11:01:30.000Z","fixture@example.com","","","Included","claude-sonnet-4-6","No","2","10","3","4","19","0.10"',
      ].join('\n'),
    );

    const options = {
      clusterGapMs: 5 * 60_000,
      reconcileWindowMs: 3 * 60_000,
      usageExportPaths: [csvPath],
      user: 'fixture@example.com',
    };
    const result = await runAtHome(home, collectCursorResult(options));
    const row = result.rows.find((candidate) => candidate.source?.sourceSessionId === fixture.ids.cursor);

    expect(result.warnings).toEqual([]);
    expect(row).toMatchObject({ tokCr: 8, tokCw: 2, tokIn: 35, tokOut: 11 });
    expect((row?.tokCr ?? 0) + (row?.tokCw ?? 0) + (row?.tokIn ?? 0) + (row?.tokOut ?? 0)).toBe(56);
    expect(row?.models).toEqual(['gpt-5.3', 'claude-sonnet-4-6']);
    // The export's Kind-aware split replaces the composer's metered quota value: no double count.
    expect(row?.costQuota).toBeCloseTo(0.3, 12);
    expect(row?.costActual).toBe(0);
    // Facts the export does not know survive the merge.
    expect(row).toMatchObject({ project: 'fixture', projectPath: fixture.paths.repository, titleSource: 'ai' });

    // The export is reconciled on top of the cached database rows, so the cache is written on the
    // first pass and served on the second one, with the same result.
    const cachePath = join(home, '.config', 'ai-usage', 'cursor-db-cache.json');
    const cache = await readFile(cachePath, 'utf8');
    expect(cache).toContain(`"project":"fixture"`);
    expect(cache).not.toContain('claude-sonnet-4-6');
    const second = await runAtHome(home, collectCursorResult(options));
    expect(second.rows).toEqual(result.rows);
    expect(second.warnings).toEqual([]);
  });

  test('warns about a configured Cursor export directory that does not exist', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['cursor'] });
    const exportDir = join(home, '.ai-usage', 'cursor-exports');

    const result = await runAtHome(home, collectCursorResult({ usageExportDir: exportDir }));

    expect(result.rows.map((row) => row.source?.sourceSessionId)).toEqual([fixture.ids.cursor]);
    expect(result.warnings).toEqual([
      {
        harness: 'cursor',
        message: `Configured Cursor usage export path does not exist: ${exportDir}`,
        operation: 'cursorCsv.input',
        path: exportDir,
      },
    ]);
  });

  test('rejects Cursor database main and WAL symlink redirection', async () => {
    const mainHome = await makeHome();
    const mainFixture = await seedHarnessHome(mainHome, { harnesses: ['cursor'] });
    const redirectedMainPath = `${mainFixture.paths.cursorDatabase}.redirected`;
    await rename(mainFixture.paths.cursorDatabase, redirectedMainPath);
    await symlink(redirectedMainPath, mainFixture.paths.cursorDatabase);

    const mainResult = await runAtHome(mainHome, collectCursorResult());

    expect(mainResult.rows).toEqual([]);
    expect(mainResult.warnings).toHaveLength(1);
    expect(mainResult.warnings[0]).toMatchObject({
      harness: 'cursor',
      operation: 'sqlite.identity',
      path: mainFixture.paths.cursorDatabase,
    });
    expect(mainResult.warnings[0]?.message).toContain('Failed to read Cursor database');
    expect(mainResult.warnings[0]?.message).not.toContain(mainFixture.ids.cursor);

    const walHome = await makeHome();
    const walFixture = await seedHarnessHome(walHome, { harnesses: ['cursor'] });
    const walPath = `${walFixture.paths.cursorDatabase}-wal`;
    const redirectedWalPath = `${walPath}.redirected`;
    await writeFile(redirectedWalPath, `redirected ${walFixture.ids.cursor}`);
    await symlink(redirectedWalPath, walPath);

    const walResult = await runAtHome(walHome, collectCursorResult());

    expect(walResult.rows).toEqual([]);
    expect(walResult.warnings).toHaveLength(1);
    expect(walResult.warnings[0]).toMatchObject({
      harness: 'cursor',
      operation: 'sqlite.identity',
      path: walPath,
    });
    expect(walResult.warnings[0]?.message).toContain('Failed to read Cursor database');
    expect(walResult.warnings[0]?.message).not.toContain(walFixture.ids.cursor);
  });

  test('reads a cleanly closed WAL-mode OpenCode database without a warning, then serves it from the cache', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['opencode'] });
    const databasePath = fixture.paths.opencodeDatabase;
    const writer = new Database(databasePath);
    writer.exec('PRAGMA journal_mode = WAL');
    writer.close();
    // The last writer's clean close checkpoints and removes the WAL.
    expect(existsSync(`${databasePath}-wal`)).toBe(false);

    const inner = createLocalHistoryStorage(home);
    let databaseOpens = 0;
    const storage: LocalHistoryStorage = {
      ...inner,
      openDatabase: (dbPath) => {
        databaseOpens += 1;
        return inner.openDatabase(dbPath);
      },
    };
    const collect = () =>
      Effect.runPromise(collectOpenCodeResult.pipe(Effect.provideService(LocalHistoryStorage, storage)));

    const first = await collect();
    expect(first.warnings).toEqual([]);
    expect(first.rows.map((row) => row.source?.sourceSessionId)).toContain(fixture.ids.opencode);
    expect(databaseOpens).toBeGreaterThan(0);

    databaseOpens = 0;
    const second = await collect();
    expect(second.warnings).toEqual([]);
    expect(second.rows).toEqual(first.rows);
    expect(databaseOpens).toBe(0);
  });

  test('rejects OpenCode database main and WAL symlink redirection', async () => {
    const mainHome = await makeHome();
    const mainFixture = await seedHarnessHome(mainHome, { harnesses: ['opencode'] });
    const redirectedMainPath = `${mainFixture.paths.opencodeDatabase}.redirected`;
    await rename(mainFixture.paths.opencodeDatabase, redirectedMainPath);
    await symlink(redirectedMainPath, mainFixture.paths.opencodeDatabase);

    const mainResult = await runAtHome(mainHome, collectOpenCodeResult);

    expect(mainResult.rows).toEqual([]);
    expect(mainResult.observationCompleteness.invocation.truncated).toBe(true);
    expect(mainResult.warnings).toHaveLength(1);
    expect(mainResult.warnings[0]).toMatchObject({
      harness: 'opencode',
      operation: 'sqlite.identity',
      path: mainFixture.paths.opencodeDatabase,
    });
    expect(mainResult.warnings[0]?.message).toContain('Failed to read OpenCode live database');
    expect(mainResult.warnings[0]?.message).not.toContain(mainFixture.ids.opencode);

    const walHome = await makeHome();
    const walFixture = await seedHarnessHome(walHome, { harnesses: ['opencode'] });
    const walPath = `${walFixture.paths.opencodeDatabase}-wal`;
    const redirectedWalPath = `${walPath}.redirected`;
    await writeFile(redirectedWalPath, `redirected ${walFixture.ids.opencode}`);
    await symlink(redirectedWalPath, walPath);

    const walResult = await runAtHome(walHome, collectOpenCodeResult);

    expect(walResult.rows).toEqual([]);
    expect(walResult.observationCompleteness.invocation.truncated).toBe(true);
    expect(walResult.warnings).toHaveLength(1);
    expect(walResult.warnings[0]).toMatchObject({
      harness: 'opencode',
      operation: 'sqlite.identity',
      path: walPath,
    });
    expect(walResult.warnings[0]?.message).toContain('Failed to read OpenCode live database');
    expect(walResult.warnings[0]?.message).not.toContain(walFixture.ids.opencode);
  });
});
