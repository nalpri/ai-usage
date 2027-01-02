import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { TestMemoryStorage } from '@ai-usage/local-machine/testing/memory-storage';
import { MAX_USAGE_MODEL_SEGMENTS } from '@ai-usage/report-core/usage-row';
import { Effect } from 'effect';
import {
  collectionCacheWarning,
  databaseFingerprint,
  fileCollectionCacheStore,
  MAX_UNRECOGNIZED_DATABASE_TYPES,
  openCollectionCache,
  reviveCollectorRowsResult,
  reviveCountedDatabaseReading,
} from './collector-cache';
import type { CollectorRow } from './rtk-enrichment';

const row = (date: string): CollectorRow => ({
  calls: 1,
  costActual: 0,
  costApprox: 0,
  costKnown: true,
  date: new Date(date),
  durationMs: null,
  endDate: null,
  harness: 'OpenCode',
  linesAdded: null,
  linesDeleted: null,
  model: 'fixture-model',
  name: 'fixture',
  project: 'fixture-project',
  provider: 'fixture-provider',
  tokCr: 0,
  tokCw: 0,
  tokIn: 1,
  tokOut: 0,
  tools: 0,
  turns: 1,
});

describe('shared collector row cache', () => {
  test.each(
    [
      undefined,
      [],
      [{ harness: 'codex', sourceSessionId: 'synthetic-thread' }],
      [{ harness: 'codex', sourceSessionId: '' }],
      Array.from({ length: 33 }, () => ({ harness: 'codex', sourceSessionId: 'synthetic-thread' })),
    ].map((delegatedSessions) => ({ delegatedSessions })),
  )('retains optional delegation facts without tightening the stored list: %j', ({ delegatedSessions }) => {
    const source = { harnessKey: 'claude', sourceSessionId: 'synthetic-parent', delegatedSessions };
    const revived = reviveCollectorRowsResult([{ ...row('2026-06-01T00:00:00.000Z'), source }]);
    expect(revived).toMatchObject({ rejectedMetricRecords: 0, valid: true });
    expect(revived.rows).toHaveLength(1);
    expect<unknown>(revived.rows[0]?.source).toEqual(source);
  });

  test.each(
    [
      null,
      {},
      'synthetic-thread',
      [null],
      [['codex', 'synthetic-thread']],
      [{ harness: 'claude', sourceSessionId: 'synthetic-thread' }],
      [{ harness: 'codex', sourceSessionId: 42 }],
      [{ harness: 'codex' }],
      [{ sourceSessionId: 'synthetic-thread' }],
      [{ harness: 'codex', sourceSessionId: 'synthetic-thread', extra: true }],
    ].map((delegatedSessions) => ({ delegatedSessions })),
  )('rejects malformed delegation facts with the existing cache rejection count: %j', ({ delegatedSessions }) => {
    const source = { harnessKey: 'claude', sourceSessionId: 'synthetic-parent', delegatedSessions };
    expect(reviveCollectorRowsResult([{ ...row('2026-06-01T00:00:00.000Z'), source }])).toEqual({
      rejectedMetricRecords: 1,
      rows: [],
      valid: true,
    });
  });

  test('retains legacy rows without source or optional delegation fields', () => {
    const legacy = row('2026-06-01T00:00:00.000Z');
    const source = { harnessKey: 'claude', sourceSessionId: 'synthetic-parent' };
    const revived = reviveCollectorRowsResult([legacy, { ...legacy, source }]);
    expect(revived).toMatchObject({ rejectedMetricRecords: 0, valid: true });
    expect(revived.rows).toHaveLength(2);
    expect(revived.rows[0]?.source).toBeUndefined();
    expect(revived.rows[1]?.source).toEqual(source);
  });

  test('revives strict bounded VCS context and rejects unsafe or unknown source fields', () => {
    const vcs = {
      branches: [],
      headCommit: null,
      partial: false,
      pullRequests: [],
      repository: {
        host: 'github.com',
        ownerPath: 'example/project',
        provenance: 'local-derived' as const,
        webUrl: 'https://github.com/example/project',
      },
    };
    const valid = { ...row('2026-06-01T00:00:00.000Z'), source: { harnessKey: 'opencode', sourceSessionId: 'a', vcs } };

    expect(reviveCollectorRowsResult([valid]).rows[0]?.source?.vcs).toEqual(vcs);
    expect(reviveCollectorRowsResult([valid]).rows[0]?.origin).toBeUndefined();
    expect(reviveCollectorRowsResult([{ ...valid, origin: 'classifier' }]).rows[0]?.origin).toBe('classifier');
    expect(
      reviveCollectorRowsResult([
        {
          ...valid,
          source: { ...valid.source, vcs: { ...vcs, repository: { ...vcs.repository, webUrl: 'file:///x' } } },
        },
        { ...valid, source: { ...valid.source, credentials: 'secret' } },
        { ...valid, origin: 'automated' },
      ]),
    ).toMatchObject({ rejectedMetricRecords: 3, rows: [], valid: true });
  });

  test('rejects cached rows whose model segments do not reconcile with row totals', () => {
    const segmented = {
      ...row('2026-06-01T00:00:00.000Z'),
      modelSegments: [
        { model: 'fixture-model', tokCr: 0, tokCw: 0, tokIn: 2, tokOut: 0, costApprox: 0, costKnown: true },
      ],
    };
    expect(reviveCollectorRowsResult([segmented])).toEqual({ rejectedMetricRecords: 1, rows: [], valid: true });
  });

  test('rejects cached model attribution beyond the shared limit or without its dominant model', () => {
    const baseRow = row('2026-06-01T00:00:00.000Z');
    const excessiveSegments = Array.from({ length: MAX_USAGE_MODEL_SEGMENTS + 1 }, (_, index) => ({
      costApprox: 1,
      costKnown: true,
      model: `model-${index}`,
      tokCr: 0,
      tokCw: 0,
      tokIn: 1,
      tokOut: 0,
    }));
    const excessive = {
      ...baseRow,
      costApprox: MAX_USAGE_MODEL_SEGMENTS + 1,
      model: 'model-0',
      modelSegments: excessiveSegments,
      models: excessiveSegments.map((segment) => segment.model),
      tokIn: MAX_USAGE_MODEL_SEGMENTS + 1,
    };
    const incoherentSegments = [
      {
        costApprox: 0,
        costKnown: true,
        model: 'model-a',
        tokCr: 0,
        tokCw: 0,
        tokIn: 1,
        tokOut: 0,
      },
      {
        costApprox: 0,
        costKnown: true,
        model: 'model-b',
        tokCr: 0,
        tokCw: 0,
        tokIn: 0,
        tokOut: 0,
      },
    ];
    const incoherent = {
      ...baseRow,
      model: 'missing-model',
      modelSegments: incoherentSegments,
      models: ['model-a', 'model-b'],
    };

    expect(reviveCollectorRowsResult([excessive, incoherent])).toMatchObject({
      rejectedMetricRecords: 2,
      rows: [],
      valid: true,
    });
  });
});

describe('counted database reading', () => {
  const launchEvidence = [
    {
      complete: true,
      edges: [
        {
          childSourceSessionId: 'child',
          evidence: 'opencode-task-part' as const,
          kind: 'spawn' as const,
          launchKey: 'call-1',
          occurredAt: '2026-11-05T09:00:00.000Z',
          parentSourceSessionId: 'parent',
        },
      ],
      parentSourceSessionId: 'parent',
    },
  ];
  const reading = {
    launchEvidence,
    observations: [],
    rejected: 0,
    rejectedMetricRecords: 0,
    retiredSourceSessionIds: [],
    rows: [],
    truncated: false,
    unrecognizedRecords: 3,
    unrecognizedTypes: ['future-kind', 'narrator'],
    warnings: [],
  };

  test('reads back the counts of the records its reader could not place', () => {
    expect(reviveCountedDatabaseReading(JSON.parse(JSON.stringify(reading)))).toEqual(reading);
  });

  test.each([
    ['without the counts', { unrecognizedRecords: undefined, unrecognizedTypes: undefined }],
    ['with a negative count', { unrecognizedRecords: -1 }],
    ['without its launches', { launchEvidence: undefined }],
    ['with a launch of another shape', { launchEvidence: [{ ...launchEvidence[0], complete: 'yes' }] }],
    ['with a type list that is not a list', { unrecognizedTypes: 'future-kind' }],
    ['with a type name outside the bounded shape', { unrecognizedTypes: ['future kind'] }],
    ['with a repeated type name', { unrecognizedTypes: ['future-kind', 'future-kind'] }],
    [
      'with more type names than a reading keeps',
      { unrecognizedTypes: Array.from({ length: MAX_UNRECOGNIZED_DATABASE_TYPES + 1 }, (_, index) => `type-${index}`) },
    ],
  ])('refuses an entry %s, so the database is read again', (_, change) => {
    expect(reviveCountedDatabaseReading({ ...reading, ...change })).toBeNull();
  });
});

describe('collection cache file adapter', () => {
  const document = { version: 1, scope: null, entries: { input: { fingerprint: '[1,2]', reading: { rows: [] } } } };

  test('writes an owner-only file in an owner-only directory and loads what it wrote', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-cache-'));
    expect(fileCollectionCacheStore.load(home, 'opencode-db-cache.json')).toEqual({ _tag: 'absent' });
    fileCollectionCacheStore.save(home, 'opencode-db-cache.json', document);
    expect(fileCollectionCacheStore.load(home, 'opencode-db-cache.json')).toEqual({ _tag: 'document', document });
    if (process.platform !== 'win32') {
      const cachePath = path.join(home, '.config', 'ai-usage', 'opencode-db-cache.json');
      expect(fs.lstatSync(cachePath).mode % 0o1000).toBe(0o600);
      expect(fs.lstatSync(path.dirname(cachePath)).mode % 0o1000).toBe(0o700);
    }
  });

  test('replaces a multiply-linked disposable cache without changing its alias', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-cache-'));
    const cachePath = path.join(home, '.config', 'ai-usage', 'cursor-db-cache.json');
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, '{"version":1,"entries":{}}\n', { mode: 0o644 });
    const aliasPath = path.join(home, 'cache-alias.json');
    fs.linkSync(cachePath, aliasPath);

    // A file with a second link is not read as a document, and the write replaces it rather than writing through.
    expect(fileCollectionCacheStore.load(home, 'cursor-db-cache.json')).toEqual({ _tag: 'absent' });
    fileCollectionCacheStore.save(home, 'cursor-db-cache.json', document);
    expect(fs.lstatSync(cachePath).nlink).toBe(1);
    expect(fs.readFileSync(aliasPath, 'utf8')).toBe('{"version":1,"entries":{}}\n');
    if (process.platform !== 'win32') {
      expect(fs.lstatSync(aliasPath).mode % 0o1000).toBe(0o644);
      expect(fs.lstatSync(cachePath).mode % 0o1000).toBe(0o600);
    }
  });

  test('keeps no cache for a home that is not on disk, and none through a path it cannot read safely', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-cache-'));
    expect(fileCollectionCacheStore.load(path.join(home, 'absent'), 'claude-cache.json')).toEqual({
      _tag: 'disabled',
      reason: 'home-absent',
    });
    const cachePath = path.join(home, '.config', 'ai-usage', 'claude-cache.json');
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.symlinkSync(path.join(home, 'elsewhere.json'), cachePath);
    expect(fileCollectionCacheStore.load(home, 'claude-cache.json')).toEqual({
      _tag: 'disabled',
      reason: 'unreadable',
    });
  });

  test('loads a file that does not parse as no document, so the next write replaces it', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-cache-'));
    const cachePath = path.join(home, '.config', 'ai-usage', 'cursor-db-cache.json');
    fs.mkdirSync(path.dirname(cachePath), { recursive: true });
    fs.writeFileSync(cachePath, '{"version":', { mode: 0o600 });
    expect(fileCollectionCacheStore.load(home, 'cursor-db-cache.json')).toEqual({ _tag: 'absent' });
  });

  describe('a cache that cannot be read or saved says so, and a pass never fails on it', () => {
    const fileName = 'opencode-db-cache.json';
    const options = { fileName, revive: (reading: unknown) => reading, version: 3 };
    const homes: string[] = [];
    const tempHome = (): string => {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-cache-'));
      homes.push(home);
      return home;
    };
    afterAll(() => {
      for (const home of homes) {
        fs.rmSync(home, { force: true, recursive: true });
      }
    });
    const cacheDirectory = (home: string): string => path.join(home, '.config', 'ai-usage');
    /** One pass: open the cache, keep one fresh reading, persist. */
    const passPersisting = (home: string, reading: unknown = { rows: [] }) =>
      Effect.runSync(
        Effect.gen(function* () {
          const cache = yield* openCollectionCache({ home }, options);
          cache.keep('input', '[1,2]', { cacheable: true, reading });
          return yield* cache.persist;
        }),
      );
    /** One pass that serves the stored reading when it holds one. */
    const passResolving = (home: string) =>
      Effect.runSync(
        Effect.gen(function* () {
          const cache = yield* openCollectionCache({ home }, options);
          yield* cache.resolve(
            'input',
            Effect.succeed('[1,2]'),
            Effect.succeed({ cacheable: true, reading: { rows: [] } }),
          );
          return yield* cache.persist;
        }),
      );

    test('a cache file the private reader refuses is unreadable, and nothing is written through it', () => {
      const home = tempHome();
      fs.mkdirSync(cacheDirectory(home), { recursive: true });
      const target = path.join(home, 'elsewhere.json');
      fs.symlinkSync(target, path.join(cacheDirectory(home), fileName));
      expect(passPersisting(home)).toBe('unreadable');
      expect(fs.existsSync(target)).toBe(false);
    });

    test('a save that throws is unwritable, returned rather than thrown, and writes nothing', () => {
      const home = tempHome();
      const target = path.join(home, 'real-directory');
      fs.mkdirSync(target);
      fs.mkdirSync(path.join(home, '.config'));
      fs.symlinkSync(target, cacheDirectory(home));
      expect(passPersisting(home)).toBe('unwritable');
      expect(fs.readdirSync(target)).toEqual([]);
    });

    test('the silent states: no cache location, no file, a file it replaces, a warm pass', () => {
      const absent = path.join(tempHome(), 'absent');
      expect(passPersisting(absent)).toBe('disabled');

      const fresh = tempHome();
      expect(passPersisting(fresh)).toBe('written');
      expect(passResolving(fresh)).toBe('unchanged');

      const otherVersion = tempHome();
      fs.mkdirSync(cacheDirectory(otherVersion), { recursive: true });
      fs.writeFileSync(path.join(cacheDirectory(otherVersion), fileName), '{"version":2,"entries":{}}', {
        mode: 0o600,
      });
      expect(passPersisting(otherVersion)).toBe('written');

      const unparseable = tempHome();
      fs.mkdirSync(cacheDirectory(unparseable), { recursive: true });
      fs.writeFileSync(path.join(cacheDirectory(unparseable), fileName), '{"version":', { mode: 0o600 });
      expect(passPersisting(unparseable)).toBe('written');

      const linked = tempHome();
      fs.mkdirSync(cacheDirectory(linked), { recursive: true });
      fs.writeFileSync(path.join(cacheDirectory(linked), fileName), '{"version":3,"entries":{}}', { mode: 0o600 });
      fs.linkSync(path.join(cacheDirectory(linked), fileName), path.join(linked, 'alias.json'));
      expect(passPersisting(linked)).toBe('written');

      for (const persisted of ['disabled', 'written', 'unchanged'] as const) {
        expect(collectionCacheWarning('opencode', persisted)).toBeNull();
      }
    });

    test.each([
      ['unreadable', 'collectionCache.unreadable'],
      ['unwritable', 'collectionCache.unwritable'],
      ['oversize', 'collectionCache.oversize'],
    ] as const)('a %s cache gives one warning without a path or a count', (persisted, operation) => {
      const home = tempHome();
      const warning = collectionCacheWarning('cursor', persisted);
      expect(warning).toMatchObject({ harness: 'cursor', operation });
      expect(Object.keys(warning ?? {}).sort()).toEqual(['harness', 'message', 'operation']);
      expect(warning?.message).not.toContain(home);
      expect(warning?.message).not.toContain('.config');
      expect(warning?.message).not.toContain(os.tmpdir());
    });
  });
});

describe('database fingerprint', () => {
  test('names the database and its -wal file by identity, size and mtime, and refuses a -wal that is not a file', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-cache-'));
    const dbPath = path.join(home, 'history.db');
    fs.writeFileSync(dbPath, 'db-bytes');
    const storage = createLocalHistoryStorage(home);
    const fingerprint = () => Effect.runPromise(databaseFingerprint(storage, dbPath));
    const first = await fingerprint();
    expect(first).not.toBeNull();

    fs.writeFileSync(`${dbPath}-shm`, 'coordination');
    expect(await fingerprint()).toBe(first);

    // Replaced by a file of the same size and modification time: only its inode tells it apart.
    const { atime, mtimeMs } = fs.statSync(dbPath);
    fs.writeFileSync(`${dbPath}.next`, 'db-bytes');
    fs.renameSync(`${dbPath}.next`, dbPath);
    fs.utimesSync(dbPath, atime, mtimeMs / 1000);
    expect(fs.lstatSync(dbPath).mtimeMs).toBe(mtimeMs);
    const replaced = await fingerprint();
    expect(replaced).not.toBe(first);

    fs.writeFileSync(`${dbPath}-wal`, 'wal');
    expect(await fingerprint()).not.toBe(replaced);
    fs.rmSync(`${dbPath}-wal`);
    // A dangling symlink holds nothing SQLite can read: absent. Once it has a target, it is refused.
    fs.symlinkSync(path.join(home, 'elsewhere'), `${dbPath}-wal`);
    expect(await fingerprint()).toBe(replaced);
    fs.writeFileSync(path.join(home, 'elsewhere'), 'wal');
    expect(await fingerprint()).toBeNull();
  });

  test('fingerprints an empty -wal like an absent one, and a -wal with content apart from both', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-cache-'));
    const dbPath = path.join(home, 'history.db');
    fs.writeFileSync(dbPath, 'db-bytes');
    const storage = createLocalHistoryStorage(home);
    const fingerprint = () => Effect.runPromise(databaseFingerprint(storage, dbPath));
    const absent = await fingerprint();
    expect(absent).not.toBeNull();

    // A read-only open of a WAL-mode database creates an empty -wal: it holds no frame to read.
    fs.writeFileSync(`${dbPath}-wal`, '');
    expect(await fingerprint()).toBe(absent);

    fs.writeFileSync(`${dbPath}-wal`, 'frames');
    const withContent = await fingerprint();
    expect(withContent).not.toBeNull();
    expect(withContent).not.toBe(absent);
  });

  test('tells a database or a -wal replaced by the same bytes at the same mtime apart by its inode alone', () => {
    const storage = new TestMemoryStorage();
    const dbPath = path.join(storage.home, 'history.db');
    storage.writeDatabaseRows('history.db', 'SELECT 1', [{ value: 1 }]);
    storage.setMtime('history.db', 1000);
    const fingerprint = () => Effect.runSync(databaseFingerprint(storage, dbPath));
    const first = fingerprint();
    expect(first).not.toBeNull();

    storage.remove('history.db');
    storage.writeDatabaseRows('history.db', 'SELECT 1', [{ value: 1 }]);
    storage.setMtime('history.db', 1000);
    const replaced = fingerprint();
    expect(replaced).not.toBe(first);

    storage.writeText('history.db-wal', 'wal-bytes');
    storage.setMtime('history.db-wal', 2000);
    const withWal = fingerprint();
    expect(withWal).not.toBe(replaced);
    storage.remove('history.db-wal');
    storage.writeText('history.db-wal', 'wal-bytes');
    storage.setMtime('history.db-wal', 2000);
    expect(fingerprint()).not.toBe(withWal);
  });

  test('asks for no metadata of a -wal that is not there', () => {
    const failedReads: string[] = [];
    class CountingStorage extends TestMemoryStorage {
      override readFileMetadata(filePath: string) {
        return super.readFileMetadata(filePath).pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              failedReads.push(path.basename(filePath));
            }),
          ),
        );
      }
    }
    const storage = new CountingStorage();
    storage.writeDatabaseRows('history.db', 'SELECT 1', [{ value: 1 }]);
    expect(Effect.runSync(databaseFingerprint(storage, path.join(storage.home, 'history.db')))).not.toBeNull();
    expect(failedReads).toEqual([]);
  });
});
