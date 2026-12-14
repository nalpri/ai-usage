import { afterEach, describe, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  readClaudeSessionAnalysis,
  readClaudeSidecarFingerprint,
} from '@ai-usage/local-machine/claude-session-analysis';
import { MAX_CLAUDE_RECORDS, parseClaudeSessionFacts } from '@ai-usage/local-machine/claude-session-facts';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { serializeUsageRow } from '@ai-usage/report-core/report-data';
import { normalizeSessionLineage, type SessionLaunchEvidence } from '@ai-usage/report-core/session-lineage';
import { projectSessionPage } from '@ai-usage/report-core/session-query';
import { MAX_SKILL_OBSERVATIONS_PER_SESSION } from '@ai-usage/report-core/skill-observation';
import { Effect } from 'effect';
import { collectorCachePath } from './collector-cache';
import { collectClaudeResult, collectClaudeResultWith } from './collectors/claude';
import { recordWalkedListings } from './collectors/claude-cache';
import type { CollectorRow } from './rtk-enrichment';

const homes: string[] = [];

afterEach(async () => {
  for (const home of homes.splice(0)) {
    await rm(home, { force: true, recursive: true });
  }
});

const jsonl = (...records: unknown[]): string => `${records.map((entry) => JSON.stringify(entry)).join('\n')}\n`;

const subagentParents = (rows: readonly CollectorRow[]) =>
  Object.fromEntries(
    rows.filter((row) => row.subagent).map(({ source }) => [source?.sourceSessionId, source?.parentSourceSessionId]),
  );

const skillCall = (id: string) => ({ type: 'tool_use', id, name: 'Skill', input: { skill: 'review' } });

const assistant = (id: string, inputTokens = 10) => ({
  type: 'assistant',
  timestamp: '2026-04-25T08:00:00.000Z',
  requestId: id,
  message: {
    id,
    model: 'claude-sonnet-4-6',
    content: [skillCall(`skill-${id}`)],
    usage: { input_tokens: inputTokens, output_tokens: 5, cache_read_input_tokens: 2, cache_creation_input_tokens: 1 },
  },
});

const launch = (parent: string, child: string, tool = 'Agent'): unknown[] => {
  const event = assistant(parent);
  const toolUseId = `launch-${parent}-${child}`;
  return [
    {
      ...event,
      message: {
        ...event.message,
        content: [{ type: 'tool_use', id: toolUseId, name: tool, input: { to: child, description: 'Review fixture' } }],
      },
    },
    {
      type: 'user',
      timestamp: event.timestamp,
      toolUseResult: { agentId: child },
      message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'Launched' }] },
    },
  ];
};

const delegatedId = (index: number): string => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

const delegatedLaunches = (count: number) => {
  const event = assistant('synthetic-parent');
  return {
    ...event,
    message: {
      ...event.message,
      content: Array.from({ length: count }, (_, index) => ({
        type: 'tool_use',
        id: `synthetic-launch-${index}`,
        name: 'Bash',
        input: { command: `codex exec resume ${delegatedId(index)}` },
      })),
    },
  };
};

const delegatedResults = (count: number) => ({
  type: 'user',
  timestamp: '2026-04-25T08:00:01.000Z',
  message: {
    content: Array.from({ length: count }, (_, index) => ({
      type: 'tool_result',
      tool_use_id: `synthetic-launch-${index}`,
      is_error: false,
      content: 'Synthetic command completed',
    })),
  },
});

/** The records Claude Code writes for a session opened and closed without a prompt: parsed without usage. */
const housekeeping = (sessionId: string) => [
  { type: 'mode', mode: 'normal', sessionId },
  { type: 'permission-mode', permissionMode: 'default', sessionId },
  {
    type: 'system',
    subtype: 'local_command',
    timestamp: '2026-04-25T08:00:00.000Z',
    uuid: `system-${sessionId}`,
    parentUuid: null,
    isSidechain: false,
    content: '<command-name>/resume</command-name>',
  },
  { type: 'last-prompt', leafUuid: `system-${sessionId}`, sessionId },
];

/** Valid records around a byte sequence that is not UTF-8, so the whole file fails to decode. */
const damaged = (...records: unknown[]): Buffer =>
  Buffer.concat([Buffer.from(jsonl(...records)), Buffer.from([0xff, 0xfe]), Buffer.from(`\n${jsonl(...records)}`)]);

/** Give each file a distinct modification time, the first the oldest. */
const ageInOrder = async (...files: string[]) => {
  for (const [index, file] of files.entries()) {
    const at = new Date(Date.UTC(2026, 3, 25, 9, index));
    await utimes(file, at, at);
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const record = (value: unknown): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new Error('Expected a cache object');
  }
  return value;
};

interface CacheView {
  /** Each entry's reading, with its fingerprint beside it. */
  files: Record<string, unknown>;
  provider: unknown;
  version: unknown;
}

/** The cache file `{ version, scope, entries: { [path]: { fingerprint, reading } } }` as a test reads and edits it. */
const readCache = async (cachePath: string): Promise<CacheView> => {
  const value: unknown = JSON.parse(await readFile(cachePath, 'utf8'));
  const cache = record(value);
  const files = Object.fromEntries(
    Object.entries(record(cache.entries)).map(([filePath, entry]) => [
      filePath,
      { fingerprint: record(entry).fingerprint, ...record(record(entry).reading) },
    ]),
  );
  return { files, provider: cache.scope, version: cache.version };
};

const writeCache = (cachePath: string, cache: CacheView) =>
  writeFile(
    cachePath,
    JSON.stringify({
      version: cache.version,
      scope: cache.provider,
      entries: Object.fromEntries(
        Object.entries(cache.files).map(([filePath, entry]) => {
          const { fingerprint, ...reading } = record(entry);
          return [filePath, { fingerprint, reading }];
        }),
      ),
    }),
  );

const fixture = async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'ai-usage-claude-cache-'));
  homes.push(home);
  const directory = path.join(home, '.claude', 'projects', 'fixture');
  await mkdir(directory, { recursive: true });
  const alpha = path.join(directory, 'alpha.jsonl');
  const beta = path.join(directory, 'beta.jsonl');
  await writeFile(alpha, jsonl(assistant('alpha')));
  await writeFile(beta, jsonl(assistant('beta', 20)));
  // History kept well past Claude Code's 30-day default, so a pass carries no retention notice.
  await writeFile(path.join(home, '.claude', 'settings.json'), JSON.stringify({ cleanupPeriodDays: 3650 }));
  const baseStorage = createLocalHistoryStorage(home);
  const reads = new Map<string, number>();
  const storage: LocalHistoryStorage = {
    ...baseStorage,
    readLines: (filePath, visit, limits) =>
      Effect.suspend(() => {
        reads.set(filePath, (reads.get(filePath) ?? 0) + 1);
        return baseStorage.readLines(filePath, visit, limits);
      }),
  };
  const run = (selectedStorage = storage) =>
    Effect.runPromise(collectClaudeResult.pipe(Effect.provideService(LocalHistoryStorage, selectedStorage)));
  return {
    alpha,
    beta,
    cachePath: collectorCachePath(storage, 'claude-cache.json'),
    directory,
    home,
    reads,
    run,
    storage,
  };
};

describe('Claude per-file collector cache', () => {
  test('re-reads the retention setting on a warm pass, outside the transcript cache', async () => {
    const { home, reads, run } = await fixture();
    const settings = path.join(home, '.claude', 'settings.json');
    const cold = await run();
    expect(cold.warnings).toEqual([]);
    const coldReads = new Map(reads);

    await writeFile(settings, JSON.stringify({ cleanupPeriodDays: 7 }));
    const lossy = await run();
    // Served from the cache: no transcript was read again, and the notice still follows the setting.
    expect(reads).toEqual(coldReads);
    expect(lossy.rows).toEqual(cold.rows);
    expect(lossy.warnings).toEqual([
      expect.objectContaining({
        harness: 'claude',
        message: expect.stringContaining('cleanupPeriodDays is set to 7'),
        operation: 'claude.settings',
      }),
    ]);

    await writeFile(settings, JSON.stringify({ cleanupPeriodDays: 3650 }));
    expect((await run()).warnings).toEqual([]);
  });

  test('invalidates version 19 once to recover native PR provenance, then serves genuine warm hits', async () => {
    const { alpha, beta, cachePath, reads, run } = await fixture();
    await appendFile(
      alpha,
      jsonl({
        type: 'pr-link',
        sessionId: 'alpha',
        timestamp: '2026-04-25T08:01:00.000Z',
        prUrl: 'https://github.com/fixture/project/pull/12',
        prNumber: 12,
        prRepository: 'fixture/project',
      }),
    );
    const cold = await run();
    const native = cold.rows.find((row) => row.source?.sourceSessionId === 'alpha')?.source?.vcs?.pullRequests;
    expect(native).toEqual([
      {
        number: 12,
        observedAt: '2026-04-25T08:01:00.000Z',
        provenance: 'session-pr-link',
        repository: 'fixture/project',
        url: 'https://github.com/fixture/project/pull/12',
      },
    ]);
    const before = await stat(alpha);
    const cache = await readCache(cachePath);
    cache.version = 19;
    const cachedRows = record(cache.files[alpha]).rows;
    if (!Array.isArray(cachedRows)) {
      throw new Error('Expected cached synthetic rows');
    }
    for (const row of cachedRows) {
      const vcs = record(record(record(row).source).vcs);
      if (!Array.isArray(vcs.pullRequests)) {
        throw new Error('Expected cached PR observations');
      }
      vcs.pullRequests = vcs.pullRequests.map((value) => {
        const { provenance: _provenance, ...legacy } = record(value);
        return legacy;
      });
    }
    await writeCache(cachePath, cache);
    expect(await run()).toEqual(cold);
    expect((await readCache(cachePath)).version).toBe(31);
    expect(reads).toEqual(
      new Map([
        [alpha, 2],
        [beta, 2],
      ]),
    );
    expect((await stat(alpha)).mtimeMs).toBe(before.mtimeMs);
    expect(await run()).toEqual(cold);
    expect(await run()).toEqual(cold);
    expect(reads).toEqual(
      new Map([
        [alpha, 2],
        [beta, 2],
      ]),
    );
  });

  test.each([1, 33])(
    'reads a delegation-bearing transcript once across cold and warm scans: %i launches',
    async (count) => {
      const { alpha, beta, reads, run } = await fixture();
      const transcript = [delegatedLaunches(count), delegatedResults(count)];
      await writeFile(alpha, jsonl(...transcript));
      const cold = await run();
      const parent = cold.rows.find((entry) => entry.source?.sourceSessionId === 'alpha');
      expect(parent?.source?.delegatedSessions).toEqual(
        Array.from({ length: Math.min(count, 32) }, (_, index) => ({
          harness: 'codex',
          sourceSessionId: delegatedId(index),
        })),
      );
      const facts = parseClaudeSessionFacts({ records: transcript, repository: null, sourceSessionId: 'alpha' });
      expect(facts?.codexLaunchesTruncated).toBe(count > 32);
      if (count > 32) {
        expect(parent?.partial).toBe(true);
        expect(facts?.detailFacts.coverage.childDiscovery).toEqual({
          omittedCount: 1,
          reasons: ['child-budget'],
          status: 'partial',
        });
        expect(cold.warnings).toEqual([
          expect.objectContaining({ operation: 'claude.lineage-partial', affectedSessions: 1 }),
        ]);
      } else {
        expect(cold.warnings).toEqual([]);
      }
      expect(reads).toEqual(
        new Map([
          [alpha, 1],
          [beta, 1],
        ]),
      );
      expect(await run()).toEqual(cold);
      expect(await run()).toEqual(cold);
      expect(reads).toEqual(
        new Map([
          [alpha, 1],
          [beta, 1],
        ]),
      );
    },
  );

  test.each([16, 17, 18])(
    'invalidates version %i once to recover delegation facts, then serves warm hits',
    async (version) => {
      const { alpha, beta, cachePath, reads, run } = await fixture();
      await writeFile(alpha, jsonl(delegatedLaunches(1), delegatedResults(1)));
      const cold = await run();
      expect(cold.rows.find((entry) => entry.source?.sourceSessionId === 'alpha')?.source?.delegatedSessions).toEqual([
        { harness: 'codex', sourceSessionId: delegatedId(0) },
      ]);
      const cache = await readCache(cachePath);
      expect(cache.version).toBe(31);
      cache.version = version;
      const cachedRows = record(cache.files[alpha]).rows;
      if (!Array.isArray(cachedRows)) {
        throw new Error('Expected cached synthetic rows');
      }
      for (const cachedRow of cachedRows) {
        record(record(cachedRow).source).delegatedSessions = undefined;
      }
      await writeCache(cachePath, cache);
      expect(await run()).toEqual(cold);
      expect(reads).toEqual(
        new Map([
          [alpha, 2],
          [beta, 2],
        ]),
      );
      expect((await readCache(cachePath)).version).toBe(31);
      expect(await run()).toEqual(cold);
      expect(await run()).toEqual(cold);
      expect(reads).toEqual(
        new Map([
          [alpha, 2],
          [beta, 2],
        ]),
      );
    },
  );

  test.each(['Agent', 'Task'])(
    'links an explicit %s launch on cold and warm scans without caching derived parents',
    async (tool) => {
      const { alpha, directory, cachePath, reads, run } = await fixture();
      const child = path.join(directory, 'agent-child.jsonl');
      await writeFile(alpha, jsonl(...launch('alpha', 'child', tool)));
      await writeFile(child, jsonl(assistant('child')));
      const cold = await run();
      expect(cold.rows.find((row) => row.source?.sourceSessionId === 'agent-child')?.source).toMatchObject({
        harnessKey: 'claude',
        parentSourceSessionId: 'alpha',
      });
      expect(cold.warnings).toEqual([]);
      const serialized = normalizeSessionLineage(cold.rows).map(serializeUsageRow);
      expect(serialized.find((row) => row.source?.sourceSessionId === 'agent-child')).toMatchObject({
        origin: 'subagent',
        subagent: true,
        source: { parentSourceSessionId: 'alpha', rootSourceSessionId: 'alpha' },
      });
      const page = projectSessionPage(serialized, {
        cursor: null,
        filters: { fields: {}, harness: [], machine: [], origin: [], query: '' },
        pageSize: 10,
        range: { from: null, to: null },
        revision: 'collector-lineage-fixture',
        sort: [{ desc: true, id: 'date' }],
      });
      expect(page).toMatchObject({ itemCount: 2, sessionCount: 3 });
      expect(page.items.find((item) => item.row.source?.sourceSessionId === 'alpha')?.row.campaignTotalCount).toBe(2);
      const cache = await readCache(cachePath);
      expect(record(cache.files[alpha]).declaredChildSourceSessionIds).toEqual(['agent-child']);
      expect(record(cache.files[child]).rows).toEqual([
        expect.objectContaining({ source: expect.not.objectContaining({ parentSourceSessionId: 'alpha' }) }),
      ]);
      reads.clear();
      expect(await run()).toEqual(cold);
      expect(reads.size).toBe(0);

      await rm(alpha);
      const orphan = await run();
      expect(
        orphan.rows.find((row) => row.source?.sourceSessionId === 'agent-child')?.source?.parentSourceSessionId,
      ).toBeUndefined();
      expect(reads.size).toBe(0);
    },
  );

  test('invalidates version 15 entries to recover previously dropped launches', async () => {
    const { alpha, beta, directory, cachePath, reads, run } = await fixture();
    const child = path.join(directory, 'agent-child.jsonl');
    await writeFile(alpha, jsonl(...launch('alpha', 'child')));
    await writeFile(child, jsonl(assistant('child')));
    const cold = await run();
    const cache = await readCache(cachePath);
    cache.version = 15;
    await writeCache(cachePath, cache);
    reads.clear();
    expect(await run()).toEqual(cold);
    expect([...reads.keys()].sort()).toEqual([alpha, beta, child].sort());
    expect((await readCache(cachePath)).version).toBe(31);
  });

  test('keeps competing declarations unresolved on cold and warm scans, then rechecks the remaining evidence', async () => {
    const { alpha, beta, directory, reads, run } = await fixture();
    await writeFile(alpha, jsonl(...launch('alpha', 'child')));
    await writeFile(beta, jsonl(...launch('beta', 'child')));
    await writeFile(path.join(directory, 'agent-child.jsonl'), jsonl(assistant('child')));
    const cold = await run();
    expect(
      cold.rows.find((row) => row.source?.sourceSessionId === 'agent-child')?.source?.parentSourceSessionId,
    ).toBeUndefined();
    expect(cold.warnings).toEqual([
      expect.objectContaining({ operation: 'claude.lineage-conflict', affectedSessions: 1 }),
    ]);
    reads.clear();
    expect(await run()).toEqual(cold);
    expect(reads.size).toBe(0);
    await rm(beta);
    const resolved = await run();
    expect(
      resolved.rows.find((row) => row.source?.sourceSessionId === 'agent-child')?.source?.parentSourceSessionId,
    ).toBe('alpha');
    expect(resolved.warnings).toEqual([]);
    expect(reads.size).toBe(0);
  });

  test('preserves a direct parent when a different session claims the launch and reports a subsequently missing parent', async () => {
    const { alpha, beta, directory, reads, run } = await fixture();
    await writeFile(alpha, jsonl(...launch('alpha', 'child')));
    await writeFile(path.join(directory, 'agent-child.jsonl'), jsonl({ ...assistant('child'), sessionId: 'beta' }));
    const cold = await run();
    expect(cold.rows.find((row) => row.source?.sourceSessionId === 'agent-child')?.source?.parentSourceSessionId).toBe(
      'beta',
    );
    expect(cold.warnings).toEqual([
      expect.objectContaining({ operation: 'claude.lineage-conflict', affectedSessions: 1 }),
    ]);
    reads.clear();
    expect(await run()).toEqual(cold);
    expect(reads.size).toBe(0);
    await rm(beta);
    const missing = await run();
    expect(
      missing.rows.find((row) => row.source?.sourceSessionId === 'agent-child')?.source?.parentSourceSessionId,
    ).toBe('beta');
    expect(missing.warnings.map((warning) => warning.operation)).toEqual([
      'claude.lineage-unresolved',
      'claude.lineage-conflict',
    ]);
    expect(await run()).toEqual(missing);
    expect(reads.size).toBe(0);
  });

  test('reports a missing declared child until it is collected, reusing the parent cache', async () => {
    const { alpha, directory, reads, run } = await fixture();
    await writeFile(alpha, jsonl(...launch('alpha', 'child')));
    const missing = await run();
    expect(missing.warnings).toEqual([
      expect.objectContaining({ operation: 'claude.lineage-unresolved', affectedSessions: 1 }),
    ]);
    reads.clear();
    expect(await run()).toEqual(missing);
    expect(reads.size).toBe(0);
    const child = path.join(directory, 'agent-child.jsonl');
    await writeFile(child, jsonl(assistant('child')));
    const resolved = await run();
    expect(
      resolved.rows.find((row) => row.source?.sourceSessionId === 'agent-child')?.source?.parentSourceSessionId,
    ).toBe('alpha');
    expect(resolved.warnings).toEqual([]);
    expect(reads).toEqual(new Map([[child, 1]]));
  });

  test('keeps incomplete launch-result coverage visible on warm scans', async () => {
    const { alpha, reads, run } = await fixture();
    await writeFile(alpha, jsonl(launch('alpha', 'child')[0]));
    const cold = await run();
    expect(cold.warnings).toEqual([
      expect.objectContaining({ operation: 'claude.lineage-partial', affectedSessions: 1 }),
    ]);
    reads.clear();
    expect(await run()).toEqual(cold);
    expect(reads.size).toBe(0);
  });

  test('does not infer parentage from a SendMessage recipient or coincident timestamps and titles', async () => {
    const { alpha, directory, reads, run } = await fixture();
    await writeFile(alpha, jsonl(...launch('same-title', 'child', 'SendMessage')));
    await writeFile(path.join(directory, 'agent-child.jsonl'), jsonl(assistant('same-title')));
    const cold = await run();
    expect(
      cold.rows.find((row) => row.source?.sourceSessionId === 'agent-child')?.source?.parentSourceSessionId,
    ).toBeUndefined();
    expect(cold.warnings).toEqual([]);
    reads.clear();
    expect(await run()).toEqual(cold);
    expect(reads.size).toBe(0);
  });

  test('reports a cycle of recorded parents without changing them or counting a child outside the cycle', async () => {
    const { directory, reads, run } = await fixture();
    const direct = (child: string, parent: string) =>
      writeFile(path.join(directory, `agent-${child}.jsonl`), jsonl({ ...assistant(child), sessionId: parent }));
    await direct('child', 'agent-left');
    await direct('left', 'agent-right');
    await direct('right', 'agent-left');

    const cold = await run();
    expect(subagentParents(cold.rows)).toEqual({
      'agent-child': 'agent-left',
      'agent-left': 'agent-right',
      'agent-right': 'agent-left',
    });
    expect(cold.retiredSourceSessionIds).toEqual([]);
    expect(cold.warnings).toEqual([
      expect.objectContaining({ operation: 'claude.lineage-conflict', affectedSessions: 2 }),
    ]);
    reads.clear();
    expect(await run()).toEqual(cold);
    expect(reads.size).toBe(0);

    await direct('right', 'alpha');
    expect((await run()).warnings).toEqual([]);
    expect(reads).toEqual(new Map([[path.join(directory, 'agent-right.jsonl'), 1]]));
  });

  test('counts both ends of a mixed parent cycle and rejects only inferred links leading into it', async () => {
    const { directory, reads, run } = await fixture();
    await writeFile(
      path.join(directory, 'agent-left.jsonl'),
      jsonl({ ...assistant('left'), sessionId: 'agent-right' }, ...launch('left-call', 'right')),
    );
    await writeFile(path.join(directory, 'agent-right.jsonl'), jsonl(...launch('right', 'child')));
    await writeFile(path.join(directory, 'agent-child.jsonl'), jsonl(assistant('child')));
    const cold = await run();
    expect(subagentParents(cold.rows)).toStrictEqual({
      'agent-child': undefined,
      'agent-left': 'agent-right',
      'agent-right': undefined,
    });
    expect(cold.warnings).toEqual([
      expect.objectContaining({ operation: 'claude.lineage-conflict', affectedSessions: 3 }),
    ]);
    reads.clear();
    expect(await run()).toEqual(cold);
    expect(reads.size).toBe(0);
  });

  test('rejects cyclic declarations and duplicate session identities', async () => {
    const { directory, reads, run } = await fixture();
    await writeFile(path.join(directory, 'agent-left.jsonl'), jsonl(...launch('left', 'right')));
    await writeFile(path.join(directory, 'agent-right.jsonl'), jsonl(...launch('right', 'left')));
    const cold = await run();
    expect(cold.rows.filter((row) => row.subagent).every((row) => !row.source?.parentSourceSessionId)).toBe(true);
    expect(cold.warnings).toEqual([
      expect.objectContaining({ operation: 'claude.lineage-conflict', affectedSessions: 2 }),
    ]);
    reads.clear();
    expect(await run()).toEqual(cold);
    expect(reads.size).toBe(0);
    // A second copy of one session is not a second identity: the more complete copy
    // stands alone and only the cycle remains in conflict.
    const duplicateDirectory = path.join(directory, 'duplicate');
    await mkdir(duplicateDirectory);
    await writeFile(path.join(duplicateDirectory, 'agent-right.jsonl'), jsonl(assistant('duplicate')));
    const duplicate = await run();
    expect(duplicate.rows.filter((row) => row.source?.sourceSessionId === 'agent-right')).toHaveLength(1);
    expect(duplicate.rows).toEqual(cold.rows);
    expect(duplicate.warnings).toEqual([
      expect.objectContaining({ operation: 'claude.lineage-conflict', affectedSessions: 2 }),
    ]);
  });

  test('parses every transcript on a cold run and writes one entry per file', async () => {
    const { alpha, beta, cachePath, directory, reads, run } = await fixture();
    const empty = path.join(directory, 'empty.jsonl');
    await writeFile(empty, '');
    const result = await run();
    expect(reads).toEqual(
      new Map([
        [alpha, 1],
        [beta, 1],
        [empty, 1],
      ]),
    );
    expect(result.rows).toHaveLength(2);
    const cache = await readCache(cachePath);
    expect(cache.version).toBe(31);
    expect(cache.provider).toBe('Claude sub');
    expect(Object.keys(cache.files)).toEqual([...reads.keys()]);
    expect(result.rows.map((row) => row.source?.sourceSessionId)).toEqual(
      [...reads.keys()].filter((filePath) => filePath !== empty).map((filePath) => path.basename(filePath, '.jsonl')),
    );
    for (const filePath of [alpha, beta, empty]) {
      const metadata = await stat(filePath);
      expect(cache.files[filePath]).toMatchObject({
        fingerprint: JSON.stringify([metadata.mtimeMs, metadata.size]),
        observationsTruncated: false,
        oversizedLines: 0,
        rejectedMetricRecords: 0,
        rejectedObservations: 0,
      });
    }
    expect(record(cache.files[empty]).rows).toEqual([]);
  });

  test('reuses unchanged transcripts and preserves results without rewriting the cache', async () => {
    const { cachePath, home, reads, run } = await fixture();
    const historyPath = path.join(home, '.claude', 'history.jsonl');
    await writeFile(
      historyPath,
      jsonl({ sessionId: 'fallback', display: 'Build the report', timestamp: 1_750_000_000_000 }),
    );
    const cold = await run();
    const before = await stat(cachePath);
    reads.clear();
    const warm = await run();
    expect(reads).toEqual(new Map([[historyPath, 1]]));
    expect(warm).toEqual(cold);
    expect(warm.observations).toHaveLength(2);
    expect(warm.rows).toHaveLength(3);
    const after = await stat(cachePath);
    expect({ ino: after.ino, mtimeMs: after.mtimeMs }).toEqual({ ino: before.ino, mtimeMs: before.mtimeMs });
  });

  test('re-parses cached transcripts whose project origin repository changed', async () => {
    const { alpha, beta, directory, home, reads, run } = await fixture();
    const project = path.join(home, 'project');
    const gitConfig = path.join(project, '.git', 'config');
    await mkdir(path.dirname(gitConfig), { recursive: true });
    const origin = (url: string) => writeFile(gitConfig, `[remote "origin"]\n\turl = ${url}\n`);
    await origin('https://github.com/acme/before.git');
    const inProject = path.join(directory, 'in-project.jsonl');
    await writeFile(inProject, jsonl({ ...assistant('in-project'), cwd: project }));
    const repositoryOf = (result: Awaited<ReturnType<typeof run>>) =>
      result.rows.find((row) => row.source?.sourceSessionId === 'in-project')?.source?.vcs?.repository?.ownerPath;

    expect(repositoryOf(await run())).toBe('acme/before');
    reads.clear();
    expect(repositoryOf(await run())).toBe('acme/before');
    expect(reads.size).toBe(0);

    await origin('https://github.com/acme/after.git');
    const moved = await run();
    expect(repositoryOf(moved)).toBe('acme/after');
    expect(reads).toEqual(new Map([[inProject, 1]]));
    expect(reads.has(alpha) || reads.has(beta)).toBe(false);
  });

  test('yields to the host between parsed files without yielding for cache hits', async () => {
    const { alpha, run, storage } = await fixture();
    let parsedFiles = 0;
    let hostRan = false;
    const observingStorage: LocalHistoryStorage = {
      ...storage,
      readLines: (filePath, visit, limits) =>
        Effect.suspend(() => {
          parsedFiles++;
          if (parsedFiles === 1) {
            setImmediate(() => {
              hostRan = true;
            });
          } else {
            expect(hostRan).toBe(true);
          }
          return storage.readLines(filePath, visit, limits);
        }),
    };
    const cold = await run(observingStorage);
    expect(parsedFiles).toBe(2);
    const collect = collectClaudeResult.pipe(Effect.provideService(LocalHistoryStorage, storage));
    expect(Effect.runSync(collect)).toEqual(cold);
    // One miss among hits does not require a host yield either.
    await appendFile(alpha, '\n');
    expect(Effect.runSync(collect)).toEqual(cold);
  });

  test('appending to one transcript re-reads only that file and changes only its row', async () => {
    const { alpha, reads, run } = await fixture();
    const cold = await run();
    const before = await stat(alpha);
    await appendFile(alpha, jsonl(assistant('alpha-second', 30)));
    await utimes(alpha, new Date(), new Date(before.mtimeMs + 2000));
    reads.clear();
    const updated = await run();
    expect(reads).toEqual(new Map([[alpha, 1]]));
    const previousAlpha = cold.rows.find((row) => row.source?.sourceSessionId === 'alpha');
    const updatedAlpha = updated.rows.find((row) => row.source?.sourceSessionId === 'alpha');
    expect(updatedAlpha).not.toEqual(previousAlpha);
    expect(updatedAlpha?.tokIn).toBe(40);
    expect(updated.rows.find((row) => row.source?.sourceSessionId === 'beta')).toEqual(
      cold.rows.find((row) => row.source?.sourceSessionId === 'beta'),
    );
  });

  test('deleting a transcript drops its row and prunes its cache entry', async () => {
    const { alpha, beta, cachePath, reads, run } = await fixture();
    const cold = await run();
    await rm(alpha);
    reads.clear();
    const updated = await run();
    expect(reads.size).toBe(0);
    expect(updated.rows).toEqual(cold.rows.filter((row) => row.source?.sourceSessionId === 'beta'));
    expect(updated.observations).toEqual(cold.observations.filter((observation) => observation.sessionId === 'beta'));
    expect(Object.keys((await readCache(cachePath)).files)).toEqual([beta]);
  });

  test('replaces a version 30 reading missing an exact-limit CRLF record, then serves warm hits', async () => {
    const { alpha, beta, cachePath, reads, run, storage } = await fixture();
    const prefix = JSON.stringify(assistant('first')).padEnd(65_534);
    const recovered = JSON.stringify(assistant('second', 30)).padEnd(65_536);
    await writeFile(alpha, `${prefix}\n${recovered}\r\n`);
    // Simulate the old reader losing the second record at the CR/LF boundary.
    const bounded = (maxLineBytes: number): LocalHistoryStorage => ({
      ...storage,
      readLines: (file, visit, limits) => storage.readLines(file, visit, { ...limits, maxLineBytes }),
    });
    const old = await run(bounded(65_535));
    expect(old.warnings).toMatchObject([{ operation: 'oversizedHistoryLine', rejectedRecords: 1 }]);
    expect(old.rows.find((row) => row.source?.sourceSessionId === 'alpha')?.tokIn).toBe(10);
    await writeCache(cachePath, { ...(await readCache(cachePath)), version: 30 });
    reads.clear();

    const corrected = await run(bounded(65_536));
    expect(reads).toEqual(
      new Map([
        [alpha, 1],
        [beta, 1],
      ]),
    );
    expect(corrected.warnings).toEqual([]);
    expect(corrected.retiredSourceSessionIds).toEqual([]);
    expect(corrected.observations.filter((entry) => entry.sessionId === 'beta')).toEqual(
      old.observations.filter((entry) => entry.sessionId === 'beta'),
    );
    expect(corrected.rows.find((row) => row.source?.sourceSessionId === 'alpha')).toMatchObject({
      tokIn: 40,
      tokOut: 10,
      tokCr: 4,
      tokCw: 2,
    });
    const exact = await Effect.runPromise(
      readClaudeSessionAnalysis('alpha').pipe(Effect.provideService(LocalHistoryStorage, storage)),
    );
    expect(exact?.projection.tokens?.total).toBe(56);
    expect((await readCache(cachePath)).version).toBe(31);
    reads.clear();
    expect(await run(bounded(65_536))).toEqual(corrected);
    expect(reads.size).toBe(0);
  });

  test('ignores version 14 caches and rewrites them as version 31 after a full parse', async () => {
    const { alpha, beta, cachePath, reads, run } = await fixture();
    const cold = await run();
    await writeFile(
      cachePath,
      JSON.stringify({ version: 14, fingerprintKey: 'legacy', rows: cold.rows, observations: [] }),
    );
    reads.clear();
    expect(await run()).toEqual(cold);
    expect(reads).toEqual(
      new Map([
        [alpha, 1],
        [beta, 1],
      ]),
    );
    const cache = await readCache(cachePath);
    expect(cache.version).toBe(31);
    expect(Object.keys(cache.files)).toEqual([...reads.keys()]);
  });

  test('does not serve a version 29 entry that holds a GPT-6.3 Astra row priced before that model had a price', async () => {
    const pricedModel = 'gpt-6.3-astra';
    const { alpha, cachePath, reads, run } = await fixture();
    const event = assistant('alpha');
    await writeFile(alpha, jsonl({ ...event, message: { ...event.message, model: pricedModel } }));
    const cold = await run();
    const coldRow = cold.rows.find((row) => row.model === pricedModel);
    expect(coldRow).toMatchObject({ costKnown: true });
    expect(coldRow?.costApprox).toBeGreaterThan(0);

    // Version 29 was written before GPT-6.3 Astra had a price: Claude rows are
    // priced when parsed and the cost is stored in the entry, so such an entry holds the row unpriced.
    const cache = await readCache(cachePath);
    const reading = record(cache.files[alpha]);
    const rows = reading.rows as { costApprox: number; costKnown: boolean; model: string }[];
    let unpriced = 0;
    for (const row of rows) {
      if (row.model === pricedModel) {
        row.costApprox = 0;
        row.costKnown = false;
        for (const segment of (row as { modelSegments?: { costApprox: number; costKnown: boolean }[] }).modelSegments ??
          []) {
          segment.costApprox = 0;
          segment.costKnown = false;
        }
        unpriced++;
      }
    }
    expect(unpriced).toBe(1);
    await writeCache(cachePath, { ...cache, version: 29 });
    reads.clear();

    const warm = await run();

    expect(reads.get(alpha)).toBe(1);
    expect(warm.rows.find((row) => row.model === pricedModel)).toEqual(coldRow);
  });

  test('re-parses all transcripts when the global pricing provider changes', async () => {
    const { alpha, beta, cachePath, home, reads, run } = await fixture();
    const subscription = await run();
    expect(subscription.rows.every((row) => row.provider === 'Claude sub' && row.costActual === 0)).toBe(true);
    await writeFile(path.join(home, '.claude.json'), JSON.stringify({ hasApiKey: true }));
    reads.clear();
    const api = await run();
    expect(reads).toEqual(
      new Map([
        [alpha, 1],
        [beta, 1],
      ]),
    );
    expect(
      api.rows.every((row) => row.provider === 'Claude API' && row.costActual === row.costApprox && row.costApprox > 0),
    ).toBe(true);
    expect((await readCache(cachePath)).provider).toBe('Claude API');
    reads.clear();
    expect(await run()).toEqual(api);
    expect(reads.size).toBe(0);
    await writeFile(path.join(home, '.claude.json'), JSON.stringify({ hasApiKey: false }));
    expect(await run()).toEqual(subscription);
    expect(reads).toEqual(
      new Map([
        [alpha, 1],
        [beta, 1],
      ]),
    );
  });

  test('refreshes prompt-history fallbacks while every transcript remains a cache hit', async () => {
    const { home, reads, run } = await fixture();
    const cold = await run();
    const historyPath = path.join(home, '.claude', 'history.jsonl');
    await writeFile(
      historyPath,
      jsonl({ sessionId: 'fallback', display: 'Build the report', timestamp: 1_750_000_000_000 }),
    );
    reads.clear();
    const updated = await run();
    expect(reads).toEqual(new Map([[historyPath, 1]]));
    expect(updated.rows.slice(0, 2)).toEqual(cold.rows);
    expect(updated.rows[2]?.source?.sourceSessionId).toBe('fallback');
    expect(updated.rows[2]?.usageUnavailable).toBe(true);
  });

  test.each([
    { field: 'rows', value: [{}] },
    { field: 'observations', value: [{}] },
    { field: 'rejectedMetricRecords', value: -1 },
    { field: 'rejectedObservations', value: -1 },
    { field: 'oversizedLines', value: -1 },
    { field: 'observationsTruncated', value: 'false' },
    { field: 'recordBudgetTruncated', value: 'false' },
    { field: 'unrecognizedRecords', value: -1 },
    { field: 'unrecognizedTypes', value: ['not a code'] },
    { field: 'declaredChildSourceSessionIds', value: [null] },
    { field: 'lineageIncomplete', value: null },
    { field: 'launchEvidence', value: { complete: true, edges: [{}], parentSourceSessionId: 'alpha' } },
    { field: 'launchEvidence', value: undefined },
    { field: 'fingerprint', value: 42 },
    { field: 'fingerprint', value: JSON.stringify([0, 0]) },
    { field: 'sidecarChildSourceSessionIds', value: [null] },
    { field: 'sidecarFingerprint', value: undefined },
    { field: 'sidecarFingerprint', value: 'not a fingerprint' },
  ])('re-parses only the entry with invalid $field', async ({ field, value }) => {
    const { alpha, cachePath, reads, run } = await fixture();
    const cold = await run();
    const cache = await readCache(cachePath);
    cache.files[alpha] = { ...record(cache.files[alpha]), [field]: value };
    await writeCache(cachePath, cache);
    reads.clear();
    expect(await run()).toEqual(cold);
    expect(reads).toEqual(new Map([[alpha, 1]]));
  });

  describe('sub-agent sidecars (plan 146 packet A)', () => {
    /** A Task launch whose tool result was dropped: only a sidecar naming its `toolUseId` names the agent. */
    const unresolvedLaunch = (parent: string) => {
      const event = assistant(parent);
      return {
        ...event,
        message: {
          ...event.message,
          content: [
            { type: 'tool_use', id: `toolu-${parent}`, name: 'Task', input: { description: 'Review fixture' } },
          ],
        },
      };
    };
    const childRow = (result: Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>['run']>>) =>
      result.rows.find((row) => row.source?.sourceSessionId === 'agent-kid');

    test('separates unvisited, absent, empty and unreadable sidecar directories', () => {
      const root = '/fixture';
      const calls: string[] = [];
      const walked = recordWalkedListings({
        exists: () => Effect.succeed(true),
        readDir: (directory) => {
          calls.push(directory);
          if (directory === root) {
            return Effect.succeed(
              ['empty', 'unreadable'].map((name) => ({
                name,
                isDirectory: true,
                isRegularFile: false,
                size: 0,
                mtimeMs: 0,
              })),
            );
          }
          if (directory.endsWith('/unreadable/subagents')) {
            return Effect.fail(
              new LocalHistoryError({ operation: 'readDir', path: directory, cause: new Error('unreadable') }),
            );
          }
          return Effect.succeed([]);
        },
      });
      const missing = '/fixture/absent/subagents';
      const empty = '/fixture/empty/subagents';
      expect(walked.listed(missing)).toBeUndefined();
      Effect.runSync(walked.readDir(root));
      expect(walked.listed(missing)).toBe('missing');
      expect(walked.listed(empty)).toBeUndefined();
      const fingerprint = (id: string) => Effect.runSync(readClaudeSidecarFingerprint(`/fixture/${id}.jsonl`, walked));
      expect(fingerprint('absent')).toBe('');
      const emptyFingerprint = fingerprint('empty');
      expect(emptyFingerprint).not.toBe('');
      expect(walked.listed(empty)).toEqual([]);
      expect(fingerprint('empty')).toBe(emptyFingerprint);
      const unreadable = fingerprint('unreadable');
      expect(unreadable).not.toBe(emptyFingerprint);
      expect(unreadable).not.toBe('');
      expect(calls).toEqual([root, empty, '/fixture/unreadable/subagents']);
    });

    test('reuses the walk and sees a Workflow sidecar written during a transcript read on the next pass', async () => {
      const { alpha, directory, reads, run, storage } = await fixture();
      const runDir = path.join(directory, 'alpha', 'subagents', 'workflows', 'run-1');
      await mkdir(runDir, { recursive: true });
      await writeFile(path.join(runDir, 'agent-kid.jsonl'), jsonl(assistant('kid')));
      const sidecar = path.join(runDir, 'agent-kid.meta.json');
      const listed: string[] = [];
      const extraReads: string[] = [];
      let written = false;
      const measured: LocalHistoryStorage = {
        ...storage,
        readDir: (dir) => {
          listed.push(dir);
          return storage.readDir(dir);
        },
        readFileMetadata: (file) => {
          extraReads.push(file);
          return storage.readFileMetadata(file);
        },
        openDatabase: (file) => {
          extraReads.push(file);
          return storage.openDatabase(file);
        },
        readLines: (file, visit, limits) =>
          storage.readLines(
            file,
            (line) => {
              if (file === alpha && !written) {
                writeFileSync(sidecar, JSON.stringify({ agentType: 'Reviewer' }));
                written = true;
              }
              visit(line);
            },
            limits,
          ),
      };
      const pass = async () => {
        listed.length = 0;
        reads.clear();
        const result = await run(measured);
        expect(listed).toEqual([
          path.dirname(directory),
          directory,
          path.join(directory, 'alpha'),
          path.join(directory, 'alpha', 'subagents'),
          path.dirname(runDir),
          runDir,
        ]);
        expect(extraReads).toEqual([]);
        return result;
      };
      const initial = await pass();
      expect(childRow(initial)?.source?.parentSourceSessionId).toBeUndefined();
      expect(written).toBe(true);
      const linked = await pass();
      expect(childRow(linked)?.source?.parentSourceSessionId).toBe('alpha');
      expect(reads).toEqual(new Map([[alpha, 1]]));
      expect(await pass()).toEqual(linked);
      expect(reads.size).toBe(0);
      const exact = await Effect.runPromise(
        readClaudeSessionAnalysis('alpha').pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
      expect(exact?.detail.children.map((child) => child.sourceSessionId)).toEqual(['agent-kid']);
    });

    test('re-parses an unchanged transcript once a sidecar is added, changed or removed, and nothing else', async () => {
      const { alpha, beta, directory, reads, run } = await fixture();
      const subagents = path.join(directory, 'alpha', 'subagents');
      const child = path.join(subagents, 'agent-kid.jsonl');
      const sidecar = path.join(subagents, 'agent-kid.meta.json');
      await writeFile(alpha, jsonl(unresolvedLaunch('alpha')));
      await mkdir(subagents, { recursive: true });
      await writeFile(child, jsonl(assistant('kid')));
      const cold = await run();
      expect(childRow(cold)?.source?.parentSourceSessionId).toBeUndefined();
      expect(cold.warnings).toEqual([expect.objectContaining({ operation: 'claude.lineage-partial' })]);
      reads.clear();
      expect(await run()).toEqual(cold);
      expect(reads.size).toBe(0);

      await writeFile(sidecar, JSON.stringify({ agentType: 'Explore', toolUseId: 'toolu-alpha' }));
      const linked = await run();
      // Only the parent whose sidecars changed is read again; its transcript did not change.
      expect(reads).toEqual(new Map([[alpha, 1]]));
      expect(childRow(linked)?.source?.parentSourceSessionId).toBe('alpha');
      expect(linked.warnings).toEqual([]);
      reads.clear();
      expect(await run()).toEqual(linked);
      expect(reads.size).toBe(0);

      await writeFile(sidecar, JSON.stringify({ agentType: 'Explore', toolUseId: 'toolu-elsewhere' }));
      await run();
      expect(reads).toEqual(new Map([[alpha, 1]]));
      reads.clear();
      await rm(sidecar);
      expect(await run()).toEqual(cold);
      expect(reads).toEqual(new Map([[alpha, 1]]));
      expect(reads.has(beta)).toBe(false);
    });

    test('re-parses a parent once a Workflow run directory gains a sidecar', async () => {
      const { alpha, directory, reads, run } = await fixture();
      const run1 = path.join(directory, 'alpha', 'subagents', 'workflows', 'run-1');
      await mkdir(run1, { recursive: true });
      await writeFile(path.join(run1, 'agent-kid.jsonl'), jsonl(assistant('kid')));
      const cold = await run();
      expect(childRow(cold)?.source?.parentSourceSessionId).toBeUndefined();
      reads.clear();
      await writeFile(path.join(run1, 'agent-kid.meta.json'), JSON.stringify({ agentType: 'Reviewer' }));
      expect(childRow(await run())?.source?.parentSourceSessionId).toBe('alpha');
      expect(reads).toEqual(new Map([[alpha, 1]]));
    });
  });

  describe('launch evidence', () => {
    const launchEvidenceOf = (result: { launchEvidence?: readonly SessionLaunchEvidence[] }, id: string) =>
      result.launchEvidence?.find((evidence) => evidence.parentSourceSessionId === id);

    test('keeps the dated launch of a parsed transcript, the same on cold and warm scans', async () => {
      const { alpha, directory, reads, run } = await fixture();
      await writeFile(alpha, jsonl(...launch('alpha', 'child')));
      await writeFile(path.join(directory, 'agent-child.jsonl'), jsonl(assistant('child-call')));
      const cold = await run();
      expect(launchEvidenceOf(cold, 'alpha')).toEqual({
        complete: true,
        edges: [
          {
            childSourceSessionId: 'agent-child',
            evidence: 'claude-tool-call',
            kind: 'spawn',
            launchKey: 'launch-alpha-child',
            occurredAt: '2026-04-25T08:00:00.000Z',
            parentSourceSessionId: 'alpha',
          },
        ],
        parentSourceSessionId: 'alpha',
      });
      expect(launchEvidenceOf(cold, 'beta')).toEqual({ complete: true, edges: [], parentSourceSessionId: 'beta' });
      reads.clear();
      expect(await run()).toEqual(cold);
      expect(reads.size).toBe(0);
    });

    test('a malformed line makes the capture partial', async () => {
      const { alpha, run } = await fixture();
      await writeFile(alpha, `${jsonl(...launch('alpha', 'child'))}{incomplete\n`);
      const evidence = launchEvidenceOf(await run(), 'alpha');
      expect(evidence?.complete).toBe(false);
      expect(evidence?.edges).toHaveLength(1);
    });

    test('an oversized line makes the capture partial', async () => {
      const { alpha, run, storage } = await fixture();
      await writeFile(alpha, `${jsonl(...launch('alpha', 'child'))}${'x'.repeat(1025)}\n`);
      const boundedStorage: LocalHistoryStorage = {
        ...storage,
        readLines: (filePath, visit, limits) =>
          storage.readLines(filePath, visit, filePath === alpha ? { ...limits, maxLineBytes: 1024 } : limits),
      };
      expect(launchEvidenceOf(await run(boundedStorage), 'alpha')?.complete).toBe(false);
    });

    test('a launch past the record budget makes the capture partial, the same on a warm scan', async () => {
      const { directory, reads, run } = await fixture();
      const long = path.join(directory, 'long.jsonl');
      const filler = `${JSON.stringify({ type: 'system', timestamp: '2026-04-25T08:00:01.000Z' })}\n`;
      await writeFile(
        long,
        `${jsonl(assistant('long'))}${filler.repeat(MAX_CLAUDE_RECORDS)}${jsonl(...launch('long', 'child'))}`,
      );
      const cold = await run();
      expect(launchEvidenceOf(cold, 'long')).toEqual({ complete: false, edges: [], parentSourceSessionId: 'long' });
      reads.clear();
      const warm = await run();
      expect(reads.size).toBe(0);
      expect(launchEvidenceOf(warm, 'long')).toEqual(launchEvidenceOf(cold, 'long'));
    });

    test('an undated record makes the capture partial', async () => {
      const { alpha, run } = await fixture();
      const undated = {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', id: 'launch-undated', name: 'Agent', input: {} }] },
      };
      await writeFile(alpha, jsonl(...launch('alpha', 'child'), undated));
      const evidence = launchEvidenceOf(await run(), 'alpha');
      expect(evidence?.complete).toBe(false);
      expect(evidence?.edges.map(({ launchKey }) => launchKey)).toEqual(['launch-alpha-child']);
    });

    test('a launch call without a call id makes the capture partial', async () => {
      const { alpha, run } = await fixture();
      const event = assistant('unkeyed');
      const unkeyed = {
        ...event,
        message: { ...event.message, content: [{ type: 'tool_use', name: 'Agent', input: {} }] },
      };
      await writeFile(alpha, jsonl(...launch('alpha', 'child'), unkeyed));
      const evidence = launchEvidenceOf(await run(), 'alpha');
      expect(evidence?.complete).toBe(false);
      expect(evidence?.edges.map(({ launchKey }) => launchKey)).toEqual(['launch-alpha-child']);
    });

    test('a copy that wins for usage never hides an edge another copy of the session holds', async () => {
      const { directory, run } = await fixture();
      // Both copies tie on tokens and end time (the extra record streams the same message id at the
      // same instant), so the shorter copy wins the usage rows by its path alone.
      const shorter = path.join(directory, 'first-parent', 'subagents', 'agent-shared.jsonl');
      const longer = path.join(directory, 'second-parent', 'subagents', 'agent-shared.jsonl');
      const call = assistant('shared-call');
      const message = {
        ...call,
        message: {
          ...call.message,
          content: [{ type: 'tool_use', id: 'message-shared', name: 'SendMessage', input: { to: 'peer' } }],
        },
      };
      for (const [copy, records] of [
        [shorter, [call]],
        [longer, [call, message]],
      ] as const) {
        await mkdir(path.dirname(copy), { recursive: true });
        await writeFile(copy, jsonl(...records));
      }
      const result = await run();
      expect(result.rows.filter((row) => row.source?.sourceSessionId === 'agent-shared')).toMatchObject([
        { tokIn: 10, tokOut: 5, tokCr: 2, tokCw: 1 },
      ]);
      expect(launchEvidenceOf(result, 'agent-shared')).toEqual({
        complete: true,
        edges: [
          {
            childSourceSessionId: 'agent-peer',
            evidence: 'claude-tool-call',
            kind: 'message',
            launchKey: 'message-shared',
            occurredAt: '2026-04-25T08:00:00.000Z',
            parentSourceSessionId: 'agent-shared',
          },
        ],
        parentSourceSessionId: 'agent-shared',
      });
    });

    test('evidence of a session stays partial when any of its copies is partial', async () => {
      const { directory, run } = await fixture();
      const fuller = path.join(directory, 'first-parent', 'subagents', 'agent-shared.jsonl');
      const shorter = path.join(directory, 'second-parent', 'subagents', 'agent-shared.jsonl');
      await mkdir(path.dirname(fuller), { recursive: true });
      await mkdir(path.dirname(shorter), { recursive: true });
      await writeFile(fuller, jsonl(...launch('agent-shared', 'child'), assistant('later', 1000)));
      await writeFile(shorter, `${jsonl(...launch('agent-shared', 'child'))}{incomplete\n`);
      const evidence = launchEvidenceOf(await run(), 'agent-shared');
      expect(evidence?.complete).toBe(false);
      expect(evidence?.edges.map(({ launchKey }) => launchKey)).toEqual(['launch-agent-shared-child']);
    });

    test('a session withheld for an unreadable copy keeps the launches of its readable copies, partial', async () => {
      const { directory, run } = await fixture();
      const unreadable = path.join(directory, 'first-parent', 'subagents', 'agent-shared.jsonl');
      const readable = path.join(directory, 'second-parent', 'subagents', 'agent-shared.jsonl');
      await mkdir(path.dirname(unreadable), { recursive: true });
      await mkdir(path.dirname(readable), { recursive: true });
      await writeFile(unreadable, damaged(...launch('agent-shared', 'child')));
      await writeFile(readable, jsonl(...launch('agent-shared', 'child'), ...launch('agent-shared', 'other')));
      const result = await run();
      expect(result.rows.filter((row) => row.source?.sourceSessionId === 'agent-shared')).toEqual([]);
      const evidence = launchEvidenceOf(result, 'agent-shared');
      expect(evidence?.complete).toBe(false);
      expect(evidence?.edges.map(({ launchKey }) => launchKey)).toEqual([
        'launch-agent-shared-child',
        'launch-agent-shared-other',
      ]);
    });
  });

  test('caches observations even when their transcript has no usage row', async () => {
    const { cachePath, directory, reads, run } = await fixture();
    const observationOnly = path.join(directory, 'observation-only.jsonl');
    await writeFile(
      observationOnly,
      jsonl({
        type: 'system',
        timestamp: '2026-04-25T08:00:00.000Z',
        message: { content: [skillCall('standalone-skill')] },
      }),
    );
    const cold = await run();
    expect(cold.rows).toHaveLength(2);
    expect(cold.observations).toHaveLength(3);
    const entry = record((await readCache(cachePath)).files[observationOnly]);
    expect(entry.rows).toEqual([]);
    expect(entry.observations).toHaveLength(1);
    reads.clear();
    expect(await run()).toEqual(cold);
    expect(reads.size).toBe(0);
  });

  test('preserves rejection, truncation and oversized-line state across warm and mixed scans', async () => {
    const { alpha, beta, cachePath, reads, run, storage } = await fixture();
    await appendFile(
      alpha,
      `${jsonl({
        ...assistant('invalid-metric'),
        message: { id: 'invalid-metric', usage: { input_tokens: -1 } },
      })}{incomplete\n${'x'.repeat(1025)}\n`,
    );
    const betaRecord = assistant('beta');
    await writeFile(
      beta,
      jsonl({
        ...betaRecord,
        message: {
          ...betaRecord.message,
          content: Array.from({ length: MAX_SKILL_OBSERVATIONS_PER_SESSION + 1 }, (_, index) =>
            skillCall(`skill-${index}`),
          ),
        },
      }),
    );
    const boundedStorage: LocalHistoryStorage = {
      ...storage,
      readLines: (filePath, visit, limits) =>
        storage.readLines(filePath, visit, filePath === alpha ? { ...limits, maxLineBytes: 1024 } : limits),
    };
    const cold = await run(boundedStorage);
    expect(cold.observationCompleteness.invocation).toEqual({ rejected: 1, truncated: true });
    expect(cold.warnings).toHaveLength(4);
    const cache = await readCache(cachePath);
    expect(cache.files[alpha]).toMatchObject({
      rejectedMetricRecords: 1,
      rejectedObservations: 1,
      oversizedLines: 1,
      observationsTruncated: false,
    });
    expect(record(cache.files[beta]).observationsTruncated).toBe(true);
    reads.clear();
    expect(await run(boundedStorage)).toEqual(cold);
    expect(reads.size).toBe(0);
    await appendFile(alpha, '{another-incomplete\n');
    const metadata = await stat(alpha);
    await utimes(alpha, new Date(), new Date(metadata.mtimeMs + 2000));
    const mixed = await run(boundedStorage);
    expect(reads).toEqual(new Map([[alpha, 1]]));
    expect(mixed.observationCompleteness.invocation).toEqual({ rejected: 2, truncated: true });
    await rm(cachePath);
    expect(await run(boundedStorage)).toEqual(mixed);
  });

  test('skips an unreadable history file with one counted warning and keeps the other sessions', async () => {
    const { alpha, beta, cachePath, run } = await fixture();
    await writeFile(beta, damaged(assistant('beta', 20)));
    const result = await run();
    expect(result.rows.map((row) => row.source?.sourceSessionId)).toEqual(['alpha']);
    expect(result.warnings[0]).toMatchObject({ operation: 'unreadableHistoryFile', path: beta, rejectedRecords: 1 });
    expect(result.warnings.filter(({ operation }) => operation === 'unreadableHistoryFile')).toHaveLength(1);
    expect(result.observationCompleteness.invocation.rejected).toBeGreaterThanOrEqual(1);
    expect(result.retiredSourceSessionIds).toEqual([]);
    expect(Object.keys((await readCache(cachePath)).files)).toEqual([alpha]);
  });

  test('retries an unreadable history file on the next pass instead of caching its failure', async () => {
    const { beta, reads, run } = await fixture();
    await writeFile(beta, damaged(assistant('beta', 20)));
    expect((await run()).rows.map((row) => row.source?.sourceSessionId)).toEqual(['alpha']);
    await writeFile(beta, jsonl(assistant('beta', 20)));
    reads.clear();
    const repaired = await run();
    expect(reads).toEqual(new Map([[beta, 1]]));
    expect(repaired.rows.map((row) => row.source?.sourceSessionId).sort()).toEqual(['alpha', 'beta']);
    expect(repaired.warnings.map(({ operation }) => operation)).not.toContain('unreadableHistoryFile');
  });

  test('never replaces an unreadable history file by a prompt-history fallback row', async () => {
    const { beta, home, run } = await fixture();
    await writeFile(beta, damaged(assistant('beta', 20)));
    await writeFile(
      path.join(home, '.claude', 'history.jsonl'),
      jsonl({ sessionId: 'beta', display: 'Build the report', timestamp: 1_750_000_000_000 }),
    );
    const result = await run();
    expect(result.rows.filter((row) => row.source?.sourceSessionId === 'beta')).toEqual([]);
    expect(result.rows.some((row) => row.usageUnavailable)).toBe(false);
  });

  test('declares no retirement for a session whose other copy could not be read', async () => {
    const { directory, run } = await fixture();
    const first = path.join(directory, 'first-parent', 'subagents', 'agent-shared.jsonl');
    const second = path.join(directory, 'second-parent', 'subagents', 'agent-shared.jsonl');
    for (const copy of [first, second]) {
      await mkdir(path.dirname(copy), { recursive: true });
      await writeFile(copy, jsonl(...housekeeping('agent-shared')));
    }
    expect((await run()).retiredSourceSessionIds).toEqual(['agent-shared']);
    await writeFile(first, damaged(...housekeeping('agent-shared')));
    const result = await run();
    expect(result.retiredSourceSessionIds).toEqual([]);
    expect(result.warnings[0]).toMatchObject({ operation: 'unreadableHistoryFile', rejectedRecords: 1 });
    expect(result.warnings[0]).not.toHaveProperty('withheldSessions');
  });

  test('withholds a session whose fuller copy could not be read rather than emit its shorter copy', async () => {
    const { directory, run } = await fixture();
    const fuller = path.join(directory, 'first-parent', 'subagents', 'agent-shared.jsonl');
    const shorter = path.join(directory, 'second-parent', 'subagents', 'agent-shared.jsonl');
    await mkdir(path.dirname(fuller), { recursive: true });
    await mkdir(path.dirname(shorter), { recursive: true });
    await writeFile(fuller, jsonl(assistant('first', 100), assistant('second', 1000)));
    await writeFile(shorter, jsonl(assistant('first', 100)));
    const shared = (rows: Awaited<ReturnType<typeof run>>['rows']) =>
      rows.filter((row) => row.source?.sourceSessionId === 'agent-shared');
    expect(shared((await run()).rows)).toMatchObject([{ tokIn: 1100 }]);
    await writeFile(fuller, damaged(assistant('first', 100), assistant('second', 1000)));
    const result = await run();
    expect(shared(result.rows)).toEqual([]);
    expect(result.retiredSourceSessionIds).toEqual([]);
    expect(result.rows.map((row) => row.source?.sourceSessionId).sort()).toEqual(['alpha', 'beta']);
    expect(result.warnings[0]).toMatchObject({
      operation: 'unreadableHistoryFile',
      rejectedRecords: 1,
      withheldSessions: 1,
    });
    expect(result.warnings[0]?.message).toContain('1 session(s) with a copy among them were held back');
  });

  test('keeps a lower-bound row and one counted warning for a history file over the record budget', async () => {
    const { directory, reads, run } = await fixture();
    const long = path.join(directory, 'long.jsonl');
    const filler = `${JSON.stringify({ type: 'system', timestamp: '2026-04-25T08:00:01.000Z' })}\n`;
    await writeFile(long, `${jsonl(assistant('long'))}${filler.repeat(MAX_CLAUDE_RECORDS)}`);
    const cold = await run();
    expect(cold.rows.find((row) => row.source?.sourceSessionId === 'long')).toMatchObject({ partial: true, tokIn: 10 });
    expect(cold.warnings.map(({ operation }) => operation)).toEqual([
      'historyRecordBudget',
      'skillObservationTruncated',
    ]);
    expect(cold.warnings[0]).toMatchObject({ harness: 'claude', rejectedRecords: 1 });
    expect(cold.retiredSourceSessionIds).toEqual([]);
    reads.clear();
    const warm = await run();
    expect(reads.size).toBe(0);
    expect(warm.warnings).toEqual(cold.warnings);
    expect(warm.rows).toEqual(cold.rows);
  });

  test('names the record types it does not know in one counted warning, last', async () => {
    const { cachePath, directory, reads, run } = await fixture();
    const future = path.join(directory, 'future.jsonl');
    const unknown = { type: 'future-kind', sessionId: 'future' };
    await writeFile(future, `${jsonl(assistant('future'), unknown, unknown)}{"cut\n`);
    const cold = await run();
    expect(cold.warnings.map(({ operation }) => operation)).toEqual([
      'skillObservationValidation',
      'unrecognizedRecordType',
    ]);
    expect(cold.warnings.at(-1)).toMatchObject({ harness: 'claude', rejectedRecords: 2 });
    expect(cold.warnings.at(-1)?.message).toContain('future-kind');
    expect(cold.rows.find((row) => row.source?.sourceSessionId === 'future')).toMatchObject({ tokIn: 10 });
    expect(record((await readCache(cachePath)).files[future])).toMatchObject({
      unrecognizedRecords: 2,
      unrecognizedTypes: ['future-kind'],
    });
    reads.clear();
    const warm = await run();
    expect(reads.size).toBe(0);
    expect(warm.warnings).toEqual(cold.warnings);
  });

  describe('past the file budget', () => {
    const runWith = (storage: LocalHistoryStorage, maxFiles: number) =>
      Effect.runPromise(
        collectClaudeResultWith({ maxFiles }).pipe(Effect.provideService(LocalHistoryStorage, storage)),
      );
    const sessionIds = (rows: readonly { source?: { sourceSessionId?: string | null } }[]) =>
      rows.map((row) => row.source?.sourceSessionId).sort();

    test('reads the most recently changed history files and says how many it left out', async () => {
      const { alpha, beta, directory, storage } = await fixture();
      const gamma = path.join(directory, 'gamma.jsonl');
      await writeFile(gamma, jsonl(assistant('gamma', 30)));
      await ageInOrder(alpha, beta, gamma);
      const result = await runWith(storage, 2);
      expect(sessionIds(result.rows)).toEqual(['beta', 'gamma']);
      expect(result.warnings.filter(({ operation }) => operation === 'historyFileBudget')).toEqual([
        expect.objectContaining({ harness: 'claude', rejectedRecords: 1 }),
      ]);
      expect(result.warnings[0]?.operation).toBe('historyFileBudget');
      expect(result.observationCompleteness.invocation.rejected).toBeGreaterThanOrEqual(1);
      expect(sessionIds((await runWith(storage, 3)).rows)).toEqual(['alpha', 'beta', 'gamma']);
    });

    test('emits no prompt-history fallback row while files are left out', async () => {
      const { alpha, beta, directory, home, storage } = await fixture();
      const gamma = path.join(directory, 'gamma.jsonl');
      await writeFile(gamma, jsonl(assistant('gamma', 30)));
      await ageInOrder(alpha, beta, gamma);
      await writeFile(
        path.join(home, '.claude', 'history.jsonl'),
        jsonl({ sessionId: 'alpha', display: 'Build the report', timestamp: 1_750_000_000_000 }),
      );
      const result = await runWith(storage, 2);
      expect(sessionIds(result.rows)).toEqual(['beta', 'gamma']);
      expect(result.rows.some((row) => row.usageUnavailable)).toBe(false);
    });

    test('declares no retirement while files are left out', async () => {
      const { alpha, beta, directory, storage } = await fixture();
      const omitted = path.join(directory, 'first-parent', 'subagents', 'agent-idle.jsonl');
      const kept = path.join(directory, 'second-parent', 'subagents', 'agent-idle.jsonl');
      for (const copy of [omitted, kept]) {
        await mkdir(path.dirname(copy), { recursive: true });
        await writeFile(copy, jsonl(...housekeeping('agent-idle')));
      }
      await ageInOrder(omitted, alpha, beta, kept);
      expect((await runWith(storage, 4)).retiredSourceSessionIds).toEqual(['agent-idle']);
      const result = await runWith(storage, 3);
      expect(result.retiredSourceSessionIds).toEqual([]);
      expect(result.warnings[0]).toMatchObject({ operation: 'historyFileBudget', rejectedRecords: 1 });
      expect(result.warnings[0]).not.toHaveProperty('withheldSessions');
    });

    test('withholds a session whose fuller copy was left out rather than emit its shorter copy', async () => {
      const { alpha, beta, directory, storage } = await fixture();
      const fuller = path.join(directory, 'first-parent', 'subagents', 'agent-shared.jsonl');
      const shorter = path.join(directory, 'second-parent', 'subagents', 'agent-shared.jsonl');
      await mkdir(path.dirname(fuller), { recursive: true });
      await mkdir(path.dirname(shorter), { recursive: true });
      await writeFile(fuller, jsonl(assistant('first', 100), assistant('second', 1000)));
      await writeFile(shorter, jsonl(assistant('first', 100)));
      await ageInOrder(fuller, alpha, beta, shorter);
      const shared = (rows: Awaited<ReturnType<typeof runWith>>['rows']) =>
        rows.filter((row) => row.source?.sourceSessionId === 'agent-shared');
      expect(shared((await runWith(storage, 4)).rows)).toMatchObject([{ tokIn: 1100 }]);
      const cut = await runWith(storage, 3);
      expect(shared(cut.rows)).toEqual([]);
      expect(sessionIds(cut.rows)).toEqual(['alpha', 'beta']);
      expect(cut.retiredSourceSessionIds).toEqual([]);
      expect(cut.warnings[0]).toMatchObject({
        operation: 'historyFileBudget',
        rejectedRecords: 1,
        withheldSessions: 1,
      });
      expect(cut.warnings[0]?.message).toContain('1 session(s) with a copy among them were held back');
    });

    test('a session withheld for a copy left out keeps the launches of its read copies, partial', async () => {
      const { alpha, beta, directory, storage } = await fixture();
      const omitted = path.join(directory, 'first-parent', 'subagents', 'agent-shared.jsonl');
      const kept = path.join(directory, 'second-parent', 'subagents', 'agent-shared.jsonl');
      await mkdir(path.dirname(omitted), { recursive: true });
      await mkdir(path.dirname(kept), { recursive: true });
      await writeFile(omitted, jsonl(...launch('agent-shared', 'child')));
      await writeFile(kept, jsonl(...launch('agent-shared', 'child'), ...launch('agent-shared', 'other')));
      await ageInOrder(omitted, alpha, beta, kept);
      const cut = await runWith(storage, 3);
      expect(sessionIds(cut.rows)).toEqual(['alpha', 'beta']);
      const evidence = cut.launchEvidence?.find(
        ({ parentSourceSessionId }) => parentSourceSessionId === 'agent-shared',
      );
      expect(evidence?.complete).toBe(false);
      expect(evidence?.edges.map(({ launchKey }) => launchKey)).toEqual([
        'launch-agent-shared-child',
        'launch-agent-shared-other',
      ]);
    });
  });
});
