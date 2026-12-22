import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createUsageMergeBundle } from '@ai-usage/report-core/merge-bundle';
import type { ProviderQuotaObservation } from '@ai-usage/report-core/provider-quota';
import { createProviderStatusDataset } from '@ai-usage/report-core/provider-status';
import { createUsageSnapshot, type UsageMachine } from '@ai-usage/report-core/snapshot';
import type { SourcedRow } from '@ai-usage/report-core/types';
import { approximateApiCost, normalizeUsageRow } from '@ai-usage/report-core/usage-row';
import { queryCurrentServedLocalProjectSources, queryLocalMergeBundle } from '@ai-usage/usage-store/reader';
import {
  importClaudeDesktopSessions,
  importLocalRows,
  importPeerMergeBundle,
  importProviderQuotaBatch,
  initializeUsageStore,
  publishServedReportRevision,
  queryReportRows,
  USAGE_ROW_FRESHNESS_HEARTBEAT_MS,
  updateUsageMachineLabel,
  usageStorePath,
} from '@ai-usage/usage-store/testing';
import { Effect } from 'effect';
import {
  assembleMergedUsageReport,
  collectProjectSourcesFromSnapshots,
  createStoredReportCapture,
  parseGitConfigRemote,
  readStoredReportSourceFingerprint,
  type StoredReportCapture,
  toStoredReportPublicationCapture,
} from './index';

// The payload part of the capture production publishes.
const storedReportPayload = (request: Parameters<typeof createStoredReportCapture>[0]) =>
  createStoredReportCapture(request).pipe(Effect.map((capture) => capture.payload));

const defaultOptions = {
  limit: null,
  minTokens: 1,
  project: null,
  since: null,
  sort: 'date' as const,
};

const testMachine: UsageMachine = { id: 'machine-1', label: 'Test Machine' };

const makeSourcedRow = (input: {
  parentSessionId?: string;
  project: string;
  sessionId: string;
  sourcePath: string;
  tokens?: { cr: number; cw: number; in: number; out: number };
}): SourcedRow => ({
  ...normalizeUsageRow({
    calls: 1,
    cost: approximateApiCost,
    date: new Date('2026-01-01T00:00:00.000Z'),
    endDate: new Date('2026-01-01T00:01:00.000Z'),
    harness: 'Claude Code',
    model: 'claude-sonnet-4-6',
    name: input.sessionId,
    project: input.project,
    provider: 'Claude API',
    tokens: input.tokens ?? { cr: 0, cw: 0, in: 10, out: 5 },
  }),
  source: {
    harnessKey: 'claude',
    ...(input.parentSessionId === undefined ? {} : { parentSourceSessionId: input.parentSessionId }),
    sourcePath: input.sourcePath,
    sourceSessionId: input.sessionId,
  },
});

/** A Claude Desktop session observation as the collector normalizes it, for the title overlay tests. */
const desktopSession = (
  cliSessionId: string,
  title: string,
  { machineId = testMachine.id, priorCliSessionIds = [] as string[] } = {},
) => ({
  accountDirectory: 'account',
  archived: false,
  branch: null,
  cliSessionId,
  completedTurns: null,
  createdAt: '2026-01-01T08:00:00.000Z',
  cwd: '/work/local',
  declaredPullRequests: [],
  desktopSessionId: `local_${cliSessionId}`,
  effort: null,
  fileModifiedAt: '2026-01-01T08:01:00.000Z',
  filePath: `.config/Claude/claude-code-sessions/account/org/local_${cliSessionId}.json`,
  format: 'claude-desktop-session-v1',
  lastActivityAt: '2026-01-01T08:01:00.000Z',
  lastTurnReport: null,
  machineId,
  model: null,
  observedAt: '2026-01-01T08:02:00.000Z',
  openSuggestions: [],
  organizationDirectory: 'org',
  originCwd: null,
  priorCliSessionIds,
  resolvedSuggestions: {},
  sideSessionNotes: [],
  sourceBranch: null,
  spawnedFrom: null,
  title,
  titleSource: 'auto',
  turnSummary: null,
  unsupportedReason: null,
  worktreePath: null,
  wrapUpDescription: null,
  writtenBranches: [],
});

const QUOTA_FIRST_SIGHTING = '2026-07-30T08:00:00.000Z';
const QUOTA_CONFIRMATION = '2026-07-30T08:20:00.000Z';

const liveQuotaReading = (observedAt: string): ProviderQuotaObservation => ({
  accountScope: null,
  machineId: testMachine.id,
  machineLabel: testMachine.label,
  observedAt,
  plan: 'plus',
  providerGeneratedAt: null,
  providerKey: 'codex',
  providerLabel: 'Codex',
  source: { confidence: 'authoritative', key: 'codex-app-server', mode: 'poll' },
  state: 'ok',
  windows: [
    {
      blocked: false,
      group: '5h',
      id: 'codex:primary',
      label: '5h',
      limitSeconds: 18_000,
      remainingPercent: 75,
      resetsAt: '2026-07-30T12:00:00.000Z',
      scope: 'provider',
      usedPercent: 25,
    },
  ],
});

describe('stored reporting', () => {
  test('keeps source authority aligned with filtered stored report rows', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan052-reporting-authority-'));
    try {
      const dbPath = usageStorePath(home);
      await Effect.runPromise(
        importLocalRows({
          dbPath,
          importedAt: new Date('2026-01-01T10:00:00.000Z'),
          machine: testMachine,
          rows: [makeSourcedRow({ project: 'local-project', sessionId: 'local-session', sourcePath: '/work/local' })],
        }),
      );
      await Effect.runPromise(
        importPeerMergeBundle({
          bundle: createUsageMergeBundle({
            machine: { id: 'peer-machine', label: 'Peer Machine' },
            rows: [makeSourcedRow({ project: 'peer-project', sessionId: 'peer-session', sourcePath: '/work/peer' })],
          }),
          dbPath,
          importedAt: new Date('2026-01-01T11:00:00.000Z'),
          localMachineId: testMachine.id,
        }),
      );

      const capture = await Effect.runPromise(
        createStoredReportCapture({
          config: {},
          dbPath,
          generatedAt: new Date('2026-01-01T00:00:00.000Z'),
          harness: null,
          includeCursor: false,
          machine: testMachine,
          options: defaultOptions,
        }),
      );

      expect(
        Object.fromEntries(
          capture.payload.rows.map((row, index) => [row.source?.sourceSessionId, capture.rowSourceAuthorities[index]]),
        ),
      ).toEqual({
        'local-session': 'local-observed',
        'peer-session': 'portable-opaque',
      });
      expect(Object.hasOwn(capture.payload, 'rowSourceAuthorities')).toBe(false);
      const publication = toStoredReportPublicationCapture(capture, 'c'.repeat(64));
      expect(publication.rows).toEqual(capture.payload.rows);
      expect(publication.sourceAuthorities).toEqual(capture.rowSourceAuthorities);
      expect(publication.support.machineFreshness).toEqual(capture.machineFreshness);
      expect(Object.hasOwn(publication.support, 'rows')).toBe(false);
      expect(Object.hasOwn(publication.support, 'tableRows')).toBe(false);
      expect(capture.machineFreshness.kind).toBe('available');
      if (capture.machineFreshness.kind !== 'available') {
        throw new Error('Stored report capture must include available machine freshness.');
      }
      expect(capture.machineFreshness.observedAt).toBe(capture.payload.generatedAt);
      expect(capture.machineFreshness.omittedMachines).toBe(0);
      expect(capture.machineFreshness.skippedRows).toBe(0);
      expect(
        Object.fromEntries(
          capture.machineFreshness.machines.map(({ id, label, lastSeenAt }) => [id, { label, lastSeenAt }]),
        ),
      ).toEqual({
        'peer-machine': { label: 'Peer Machine', lastSeenAt: '2026-01-01T11:00:00.000Z' },
        [testMachine.id]: { label: testMachine.label, lastSeenAt: '2026-01-01T10:00:00.000Z' },
      });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('renews after clock and field order changes but republishes when source authority changes', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'reporting-publication-'));
    try {
      const dbPath = usageStorePath(home);
      const now = Date.parse('2026-01-01T10:00:00.000Z');
      await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: testMachine, updatedAt: new Date(now) }));
      await Effect.runPromise(
        importLocalRows({
          dbPath,
          importedAt: new Date(now),
          machine: testMachine,
          rows: [makeSourcedRow({ project: 'fixture', sessionId: 'session', sourcePath: '/work/fixture' })],
        }),
      );
      const { configFingerprint } = await Effect.runPromise(readStoredReportSourceFingerprint({ config: {}, dbPath }));
      const captureAt = (time: number) =>
        Effect.runPromise(
          createStoredReportCapture({
            config: {},
            dbPath,
            generatedAt: new Date(time),
            harness: null,
            includeCursor: true,
            includeFacets: true,
            machine: testMachine,
            options: defaultOptions,
          }),
        );
      // Force assembly so renewal compares the private digests even when store generations match.
      const publish = (revision: string, capture: StoredReportCapture) =>
        Effect.runPromise(
          publishServedReportRevision({
            assemble: () => toStoredReportPublicationCapture(capture, configFingerprint),
            dbPath,
            now: Date.parse(capture.payload.generatedAt),
            revision,
            ttlMs: 120_000,
          }),
        );
      const first = await publish('local', await captureAt(now));
      expect((await Effect.runPromise(queryCurrentServedLocalProjectSources({ dbPath, now }))).sources).toHaveLength(1);

      // The generation check can skip assembly altogether when the configuration also matches.
      const unchanged = await Effect.runPromise(
        publishServedReportRevision({
          assemble: () => {
            throw new Error('Unchanged generations and configuration must skip assembly.');
          },
          dbPath,
          now: now + 1,
          revision: 'unchanged',
          unchangedConfigFingerprint: configFingerprint,
        }),
      );
      expect(unchanged).toMatchObject({ changed: false, renewed: false, manifest: { revision: 'local' } });

      const later = await captureAt(now + 60_000);
      const rows = later.payload.rows.map(({ tokenTotal, ...row }) => ({ tokenTotal, ...row }));
      expect(JSON.stringify(rows)).not.toBe(JSON.stringify(later.payload.rows));
      const reordered = { ...later, payload: { ...later.payload, rows } };
      expect(await publish('unused', reordered)).toMatchObject({
        changed: false,
        renewed: true,
        manifest: { revision: 'local', generatedAt: first.manifest.generatedAt, expiresAt: now + 180_000 },
      });

      const portable = await publish('portable', { ...reordered, rowSourceAuthorities: ['portable-opaque'] });
      expect(portable).toMatchObject({
        changed: true,
        renewed: false,
        manifest: { revision: 'portable', captureFingerprint: first.manifest.captureFingerprint },
      });
      expect(await Effect.runPromise(queryCurrentServedLocalProjectSources({ dbPath, now: now + 60_000 }))).toEqual({
        revision: 'portable',
        sources: [],
      });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('names an id-titled Claude Session with its Desktop title in the capture, never in the merge bundle', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan155-reporting-desktop-title-'));
    try {
      const dbPath = usageStorePath(home);
      const idTitled = (sessionId: string) => ({
        ...makeSourcedRow({ project: 'local-project', sessionId, sourcePath: '/work/local' }),
        name: `claude ${sessionId.slice(0, 8)}`,
        titleSource: 'id' as const,
      });
      const aiTitled = {
        ...makeSourcedRow({ project: 'local-project', sessionId: 'cli-ai-titled', sourcePath: '/work/local' }),
        name: 'Fixture: transcript title',
        titleSource: 'ai' as const,
      };
      await Effect.runPromise(
        importLocalRows({
          dbPath,
          importedAt: new Date('2026-01-01T10:00:00.000Z'),
          machine: testMachine,
          rows: [idTitled('cli-desktop-titled'), idTitled('cli-untitled'), aiTitled],
        }),
      );
      await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: testMachine }));
      await Effect.runPromise(
        importClaudeDesktopSessions({
          completeness: { filesParsed: 2, filesSeen: 2, rejected: 0, truncated: false, unsupported: 0 },
          dbPath,
          machineId: testMachine.id,
          observations: [
            desktopSession('cli-desktop-titled', 'Fixture: desktop title'),
            desktopSession('cli-ai-titled', 'Fixture: ignored desktop title'),
          ],
        }),
      );

      const capture = await Effect.runPromise(
        createStoredReportCapture({
          config: {},
          dbPath,
          generatedAt: new Date('2026-01-01T12:00:00.000Z'),
          harness: null,
          includeCursor: false,
          machine: testMachine,
          options: defaultOptions,
        }),
      );
      const served = Object.fromEntries(
        capture.payload.rows.map((row) => [
          row.source?.sourceSessionId,
          { name: row.name, sessionLabel: row.sessionLabel, titleSource: row.titleSource },
        ]),
      );
      expect(served).toEqual({
        'cli-ai-titled': {
          name: 'Fixture: transcript title',
          sessionLabel: 'Fixture: transcript title',
          titleSource: 'ai',
        },
        'cli-desktop-titled': {
          name: 'Fixture: desktop title',
          sessionLabel: 'Fixture: desktop title',
          titleSource: 'desktop',
        },
        'cli-untitled': { name: 'claude cli-unti', sessionLabel: 'claude cli-unti', titleSource: 'id' },
      });

      const bundle = await Effect.runPromise(queryLocalMergeBundle({ dbPath }));
      const bundled = bundle.rows.find((row) => row.source?.sourceSessionId === 'cli-desktop-titled');
      expect(bundled).toMatchObject({ name: 'claude cli-desk', titleSource: 'id' });
      expect(JSON.stringify(bundle)).not.toContain('Fixture: desktop title');
      const stored = await Effect.runPromise(queryReportRows({ dbPath }));
      expect(JSON.stringify(stored)).not.toContain('Fixture: desktop title');
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('counts a Desktop row the title read refuses in the capture, and only then', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan155-reporting-desktop-title-refused-'));
    try {
      const dbPath = usageStorePath(home);
      await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: testMachine }));
      await Effect.runPromise(
        importClaudeDesktopSessions({
          completeness: { filesParsed: 2, filesSeen: 2, rejected: 0, truncated: false, unsupported: 0 },
          dbPath,
          machineId: testMachine.id,
          observations: [
            desktopSession('cli-kept', 'Fixture: kept'),
            desktopSession('cli-corrupt', 'Fixture: corrupt', { priorCliSessionIds: ['cli-corrupt-earlier'] }),
          ],
        }),
      );
      const capture = () =>
        Effect.runPromise(
          createStoredReportCapture({
            config: {},
            dbPath,
            generatedAt: new Date('2026-01-01T12:00:00.000Z'),
            harness: null,
            includeCursor: false,
            machine: testMachine,
            options: defaultOptions,
          }),
        );
      expect((await capture()).claudeDesktopTitlesSkipped).toBe(0);
      const { Database } = await import('bun:sqlite');
      const writable = new Database(dbPath);
      try {
        writable
          .query('UPDATE claude_desktop_sessions SET prior_cli_session_ids_json = ? WHERE desktop_session_id = ?')
          .run('not json', 'local_cli-corrupt');
      } finally {
        writable.close(true);
      }
      expect((await capture()).claudeDesktopTitlesSkipped).toBe(1);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('never gives a Session the Desktop title of another machine whose ids join to the same text', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'plan155-reporting-desktop-title-key-'));
    try {
      const dbPath = usageStorePath(home);
      const local: UsageMachine = { id: 'a', label: 'Local Machine' };
      // Machine `a` records a Desktop session whose prior CLI id is `b/c`; peer machine `a/b` has an
      // id-titled Claude Session `c`. Joined with a bare `/`, both read `a/b/c`.
      await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine: local }));
      await Effect.runPromise(
        importPeerMergeBundle({
          bundle: createUsageMergeBundle({
            machine: { id: 'a/b', label: 'Peer Machine' },
            rows: [
              {
                ...makeSourcedRow({ project: 'peer-project', sessionId: 'c', sourcePath: '/work/peer' }),
                name: 'claude c',
                titleSource: 'id' as const,
              },
            ],
          }),
          dbPath,
          importedAt: new Date('2026-01-01T11:00:00.000Z'),
          localMachineId: local.id,
        }),
      );
      await Effect.runPromise(
        importClaudeDesktopSessions({
          completeness: { filesParsed: 1, filesSeen: 1, rejected: 0, truncated: false, unsupported: 0 },
          dbPath,
          machineId: local.id,
          observations: [
            desktopSession('cli-local', 'Fixture: local desktop title', {
              machineId: local.id,
              priorCliSessionIds: ['b/c'],
            }),
          ],
        }),
      );

      const capture = await Effect.runPromise(
        createStoredReportCapture({
          config: {},
          dbPath,
          generatedAt: new Date('2026-01-01T12:00:00.000Z'),
          harness: null,
          includeCursor: false,
          machine: local,
          options: defaultOptions,
        }),
      );
      expect(
        capture.payload.rows.map((row) => ({
          machineId: row.source?.machineId,
          name: row.name,
          sessionId: row.source?.sourceSessionId,
          titleSource: row.titleSource,
        })),
      ).toEqual([{ machineId: 'a/b', name: 'claude c', sessionId: 'c', titleSource: 'id' }]);
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });

  test('reads an explicit engine database without creating home config', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'plan052-reporting-explicit-store-'));
    try {
      const dbPath = path.join(root, 'engine-state', 'usage.sqlite');
      await Effect.runPromise(importLocalRows({ dbPath, machine: testMachine, rows: [] }));

      const capture = await Effect.runPromise(
        createStoredReportCapture({
          config: {},
          dbPath,
          generatedAt: new Date('2026-01-01T00:00:00.000Z'),
          harness: null,
          includeCursor: false,
          machine: testMachine,
          options: defaultOptions,
        }),
      );
      const fingerprint = await Effect.runPromise(readStoredReportSourceFingerprint({ config: {}, dbPath }));

      expect(capture.payload.rows).toEqual([]);
      expect(fingerprint).toMatchObject({ machineFleetGeneration: 0, usageStoreGeneration: 0 });
      expect(Bun.file(path.join(root, '.config', 'ai-usage', 'machine.json')).size).toBe(0);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test('leaves retired dataset rows unread and unchanged across report reads and store reopen', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'plan052-reporting-cursor-dataset-'));
    try {
      const dbPath = usageStorePath(root);
      await Effect.runPromise(initializeUsageStore({ dbPath }));
      const { Database } = await import('bun:sqlite');
      const db = new Database(dbPath);
      // Even an opaque payload is not decoded: the retired data has no current reader.
      db.query('INSERT INTO collected_dataset_items VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        'cursor.commit-attribution',
        testMachine.id,
        'cursor.commit-attribution',
        1,
        'old-item',
        'old-hash',
        'opaque retired payload',
        'old-first',
        'old-last',
        'old-updated',
      );
      const before = db.query('SELECT * FROM collected_dataset_items').all();
      const schema = db.query('PRAGMA user_version').get();
      db.close();
      await Effect.runPromise(initializeUsageStore({ dbPath }));
      const payload = await Effect.runPromise(
        storedReportPayload({
          config: {},
          dbPath,
          generatedAt: new Date('2026-07-16T11:00:00.000Z'),
          harness: null,
          includeCursor: true,
          includeFacets: true,
          machine: testMachine,
          options: defaultOptions,
        }),
      );

      expect(payload.datasets?.cursorCommitAttribution).toBeUndefined();
      expect(payload.facets?.cursor).toBeUndefined();
      expect(payload.warnings ?? []).toHaveLength(0);
      const after = new Database(dbPath, { readonly: true });
      expect(after.query('SELECT * FROM collected_dataset_items').all()).toEqual(before);
      expect(after.query('PRAGMA user_version').get()).toEqual(schema);
      after.close();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test('dates a coalesced live quota reading in the published overview by its latest confirmation', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'reporting-provider-quota-confirmation-'));
    try {
      const dbPath = usageStorePath(root);
      await Effect.runPromise(importLocalRows({ dbPath, machine: testMachine, rows: [] }));
      const imports = await Effect.runPromise(
        Effect.forEach([QUOTA_FIRST_SIGHTING, QUOTA_CONFIRMATION], (observedAt, index) =>
          importProviderQuotaBatch({
            checkpointUpdates: [],
            dbPath,
            items: [{ observation: liveQuotaReading(observedAt), sourceEventKey: `live-${index}` }],
          }),
        ),
      );
      // The confirmation must merge into the first sighting's row, or there is nothing to date by it.
      expect(imports).toMatchObject([{ inserted: 1 }, { coalesced: 1, inserted: 0 }]);

      const capture = await Effect.runPromise(
        createStoredReportCapture({
          config: {},
          dbPath,
          generatedAt: new Date('2026-07-30T08:22:00.000Z'),
          harness: null,
          includeCursor: true,
          includeFacets: true,
          machine: testMachine,
          options: defaultOptions,
        }),
      );
      const publication = toStoredReportPublicationCapture(capture, 'c'.repeat(64));

      const expected = [{ generatedAt: QUOTA_CONFIRMATION, key: 'codex', source: 'live-api', state: 'ok' }];
      expect(capture.payload.datasets?.providerStatus?.providers).toMatchObject(expected);
      expect(publication.support.datasets?.providerStatus?.providers).toMatchObject(expected);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test('creates a report payload from stored rows without collecting local history', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'plan052-reporting-stored-'));
    try {
      const dbPath = usageStorePath(root);
      await Effect.runPromise(
        importPeerMergeBundle({
          bundle: createUsageMergeBundle({
            machine: { id: 'peer-machine', label: 'Peer Machine' },
            rows: [
              makeSourcedRow({ project: 'peer-project', sessionId: 'peer-parent', sourcePath: '/work/peer' }),
              makeSourcedRow({
                parentSessionId: 'peer-parent',
                project: 'peer-project',
                sessionId: 'peer-child',
                sourcePath: '/work/peer',
              }),
            ],
          }),
          dbPath,
          localMachineId: testMachine.id,
        }),
      );

      const payload = await Effect.runPromise(
        storedReportPayload({
          config: {},
          dbPath,
          generatedAt: new Date('2026-01-01T00:00:00.000Z'),
          harness: null,
          includeCursor: false,
          machine: testMachine,
          options: defaultOptions,
        }),
      );

      expect(payload.rows).toHaveLength(2);
      expect(payload.rows[0]?.project).toBe('peer-project — Peer Machine');
      expect(payload.rows[0]?.rawProject).toBe('peer-project');
      expect(payload.rows[0]?.source?.machineLabel).toBe('Peer Machine');
      expect(payload.rows.find((row) => row.name === 'peer-child')?.source?.rootSourceSessionId).toBe('peer-parent');
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  // Recorded once from the implementation before plan 144 packet C and pasted as a literal: the
  // config fingerprint is stored with each capture, so its canonical JSON (keys in code-unit order,
  // `undefined` members dropped) must not move. `delegation` is free-form, which lets the fixture
  // carry keys whose code-unit order differs from `localeCompare` order and an `undefined` member.
  test('keeps the literal config fingerprint', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'plan144-report-config-fingerprint-'));
    try {
      const dbPath = usageStorePath(root);
      await Effect.runPromise(initializeUsageStore({ dbPath }));
      const config = {
        delegation: { a: [2, { e: 'x', Z: null }], B: 1, skipped: undefined, é: 'golden \u{1F600}' },
        projectAliases: [{ match: ['/work/raw'], name: 'Raw Project' }],
        projectGroups: [],
      };
      const fingerprint = await Effect.runPromise(readStoredReportSourceFingerprint({ config, dbPath }));
      expect(fingerprint.configFingerprint).toBe('776ee7871b66ca50ebdced0dcb37c4a36afc5984382336b8241beda44d649c03');
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test('fingerprints the exact stored generation and semantic config', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'plan052-report-source-fingerprint-'));
    try {
      const dbPath = usageStorePath(root);
      await Effect.runPromise(initializeUsageStore({ dbPath }));
      const initialConfig = {
        projectAliases: [{ match: ['/work/raw'], name: 'Raw Project' }],
        projectGroups: [],
      };
      const reorderedConfig = {
        projectAliases: [{ name: 'Raw Project', match: ['/work/raw'] }],
        projectGroups: [],
      };
      const renamedConfig = {
        projectAliases: [{ match: ['/work/raw'], name: 'Renamed Project' }],
        projectGroups: [],
      };
      const readFingerprint = (config: typeof initialConfig) =>
        Effect.runPromise(readStoredReportSourceFingerprint({ config, dbPath }));
      const initial = await readFingerprint(initialConfig);

      expect(await readFingerprint(reorderedConfig)).toEqual(initial);

      const configChanged = await readFingerprint(renamedConfig);
      expect(configChanged.configFingerprint).not.toBe(initial.configFingerprint);
      expect(configChanged.machineFleetGeneration).toBe(initial.machineFleetGeneration);
      expect(configChanged.usageStoreGeneration).toBe(initial.usageStoreGeneration);

      const peerBundle = createUsageMergeBundle({
        machine: { id: 'peer-machine', label: 'Peer Machine' },
        rows: [makeSourcedRow({ project: 'peer-project', sessionId: 'peer-session', sourcePath: '/work/peer' })],
      });
      await Effect.runPromise(importPeerMergeBundle({ bundle: peerBundle, dbPath, localMachineId: testMachine.id }));
      const storeChanged = await readFingerprint(renamedConfig);
      expect(storeChanged.configFingerprint).toBe(configChanged.configFingerprint);
      expect(storeChanged.machineFleetGeneration).toBe(configChanged.machineFleetGeneration + 1);
      expect(storeChanged.usageStoreGeneration).toBe(configChanged.usageStoreGeneration + 1);

      // Re-importing the same bundle inside the freshness heartbeat window is a
      // no-op for both generations (ADR 0046).
      await Effect.runPromise(importPeerMergeBundle({ bundle: peerBundle, dbPath, localMachineId: testMachine.id }));
      expect(await readFingerprint(renamedConfig)).toEqual(storeChanged);

      // One heartbeat later the fleet freshness moves without a semantic change.
      await Effect.runPromise(
        importPeerMergeBundle({
          bundle: peerBundle,
          dbPath,
          importedAt: new Date(Date.now() + USAGE_ROW_FRESHNESS_HEARTBEAT_MS + 60_000),
          localMachineId: testMachine.id,
        }),
      );
      const fleetOnlyChanged = await readFingerprint(renamedConfig);
      expect(fleetOnlyChanged.machineFleetGeneration).toBe(storeChanged.machineFleetGeneration + 1);
      expect(fleetOnlyChanged.usageStoreGeneration).toBe(storeChanged.usageStoreGeneration);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  test('projects configured project groups as native report projects', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'plan052-reporting-project-groups-'));
    try {
      const dbPath = usageStorePath(root);
      const config = {
        projectGroups: [
          {
            id: 'meridian',
            name: 'meridian',
            sources: [
              { machineId: 'peer-a', sourcePath: '/work/meridian' },
              { machineId: 'peer-a', sourcePath: '/work/meridian2' },
              { machineId: 'peer-b', sourcePath: '/Users/example/meridian' },
              { machineId: 'peer-b', sourcePath: '/missing/meridian3' },
            ],
          },
        ],
      };
      await Effect.runPromise(
        importPeerMergeBundle({
          bundle: createUsageMergeBundle({
            machine: { id: 'peer-a', label: 'Machine A' },
            rows: [
              makeSourcedRow({ project: 'meridian', sessionId: 'a-meridian', sourcePath: '/work/meridian' }),
              makeSourcedRow({ project: 'meridian2', sessionId: 'a-meridian2', sourcePath: '/work/meridian2' }),
            ],
          }),
          dbPath,
          localMachineId: testMachine.id,
        }),
      );
      await Effect.runPromise(
        importPeerMergeBundle({
          bundle: createUsageMergeBundle({
            machine: { id: 'peer-b', label: 'Machine B' },
            rows: [
              makeSourcedRow({
                project: 'meridian',
                sessionId: 'b-meridian',
                sourcePath: '/Users/example/meridian',
              }),
            ],
          }),
          dbPath,
          localMachineId: testMachine.id,
        }),
      );

      const payload = await Effect.runPromise(
        storedReportPayload({
          config,
          dbPath,
          generatedAt: new Date('2026-01-01T00:00:00.000Z'),
          harness: null,
          includeCursor: false,
          includeFacets: true,
          machine: testMachine,
          options: defaultOptions,
        }),
      );

      expect(payload.rows).toHaveLength(3);
      expect(payload.rows.every((row) => row.project === 'meridian')).toBe(true);
      expect(payload.rows.map((row) => row.rawProject).sort()).toEqual(['meridian', 'meridian', 'meridian2']);
      expect(payload.projectGroups?.find((group) => group.id === 'group:meridian')).toMatchObject({
        grouped: true,
        name: 'meridian',
        sessions: 3,
      });
      expect(payload.projectGroups?.find((group) => group.id === 'group:meridian')?.sources).toHaveLength(3);
      expect(payload.projectGroupConfigs?.[0]?.name).toBe('meridian');
      expect(payload.warnings?.find((warning) => warning.reason === 'partial-group')).toMatchObject({
        groupId: 'meridian',
        operation: 'projectGrouping',
        selectors: [{ machineId: 'peer-b', sourcePath: '/missing/meridian3' }],
      });
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe('portable reporting', () => {
  test('matches the source list after interleaved replacements and reversed portable ties', () => {
    const source = { hostname: 'host-test', platform: 'linux' } as const;
    const generatedAt = new Date('2026-01-02T00:00:00.000Z');
    const row = (project: string) => makeSourcedRow({ project, sessionId: 'shared', sourcePath: '' });
    const anonymous = { ...row('anonymous'), source: { harnessKey: 'claude', sourceSessionId: null } };
    const initial = createUsageSnapshot({
      source,
      generatedAt: new Date('2026-01-01T00:00:00.000Z'),
      machine: testMachine,
      rows: [row('old'), anonymous, row('updated'), anonymous],
    });
    const peer = createUsageSnapshot({
      source,
      generatedAt,
      machine: { id: 'peer', label: 'Peer' },
      rows: [row('zeta')],
    });
    const candidate = (project: string) =>
      createUsageSnapshot({
        source,
        generatedAt,
        machine: testMachine,
        rows: [row(project)],
        datasets: { future: project },
      });
    const conflict = {
      key: 'machine-1|claude|shared',
      message: 'Duplicate source row differs; kept newest snapshot row',
      operation: 'mergeUsageSnapshots',
    };
    for (const [first, last] of [
      ['left', 'right'],
      ['right', 'left'],
    ] as const) {
      const request = {
        generatedAt,
        harness: null,
        includeCursor: false,
        snapshots: [initial, peer, candidate(first), candidate(last)],
      };
      const merged = assembleMergedUsageReport({ ...request, options: defaultOptions });
      const listed = collectProjectSourcesFromSnapshots(request);
      expect(merged.rows.map(({ project }) => project)).toEqual([
        `${last} — Test Machine`,
        'anonymous — Test Machine',
        'zeta — Peer',
      ]);
      expect(merged.duplicatesDropped).toBe(4);
      expect(merged.warnings).toEqual([conflict, conflict, conflict]);
      expect(merged.payload.warnings).toEqual(
        merged.warnings.map(() => ({
          operation: conflict.operation,
          message: `${conflict.message}: ${conflict.key}`,
        })),
      );
      expect(merged.payload.datasets).toEqual({ future: last });
      expect(listed.warnings).toEqual(merged.warnings);
      expect(listed.sources.map(({ project, machineId }) => [project, machineId])).toEqual([
        ['anonymous', 'machine-1'],
        [last, 'machine-1'],
        ['zeta', 'peer'],
      ]);
    }
  });

  test('surfaces provider status from remote snapshots', () => {
    const remoteStatus = createProviderStatusDataset(
      [
        {
          generatedAt: '2026-01-01T00:00:00.000Z',
          key: 'codex',
          label: 'Codex',
          machineId: 'peer-machine',
          machineLabel: 'Peer Machine',
          source: 'local-history',
          state: 'ok',
          windows: [],
        },
      ],
      new Date('2026-01-01T00:00:00.000Z'),
    );
    const snapshot = createUsageSnapshot({
      source: { hostname: 'host-test', platform: 'linux' },
      datasets: { providerStatus: remoteStatus },
      machine: { id: 'peer-machine', label: 'Peer Machine' },
      rows: [makeSourcedRow({ project: 'peer-project', sessionId: 'peer-parent', sourcePath: '/work/peer' })],
    });

    const result = assembleMergedUsageReport({
      generatedAt: new Date('2026-01-01T00:00:00.000Z'),
      harness: null,
      includeCursor: false,
      includeFacets: true,
      options: defaultOptions,
      snapshots: [snapshot],
    });

    expect(result.payload.datasets?.providerStatus?.providers[0]).toMatchObject({
      key: 'codex',
      machineId: 'peer-machine',
    });
  });

  test('keeps portable Claude worktree-looking paths opaque', () => {
    const parentPath = '/Users/example/projects/github/Meridian2';
    const snapshot = createUsageSnapshot({
      source: { hostname: 'host-test', platform: 'linux' },
      machine: testMachine,
      rows: [
        makeSourcedRow({
          project: 'agent-a15e8356ff54ade2a',
          sessionId: 'agent-session-1',
          sourcePath: `${parentPath}/.claude/worktrees/agent-a15e8356ff54ade2a`,
        }),
        makeSourcedRow({
          project: 'agent-a2017811a25de4a7c',
          sessionId: 'agent-session-2',
          sourcePath: `${parentPath}/.claude/worktrees/agent-a2017811a25de4a7c`,
        }),
      ],
    });

    const merged = assembleMergedUsageReport({
      generatedAt: new Date('2026-01-03T00:00:00.000Z'),
      harness: null,
      includeCursor: false,
      options: defaultOptions,
      snapshots: [snapshot],
    });

    expect(merged.rows).toHaveLength(2);
    expect(merged.rows.map((row) => row.project).sort()).toEqual([
      'agent-a15e8356ff54ade2a — Test Machine',
      'agent-a2017811a25de4a7c — Test Machine',
    ]);
    expect(merged.payload.projectGroups?.map((group) => group.sources[0]?.sourcePath).sort()).toEqual([
      `${parentPath}/.claude/worktrees/agent-a15e8356ff54ade2a`,
      `${parentPath}/.claude/worktrees/agent-a2017811a25de4a7c`,
    ]);
  });

  test('drops duplicate snapshots and applies injected aliases after merge', () => {
    const older = createUsageSnapshot({
      source: { hostname: 'host-test', platform: 'linux' },
      generatedAt: new Date('2026-01-01T00:00:00.000Z'),
      machine: testMachine,
      rows: [
        makeSourcedRow({ project: 'raw', sessionId: 'session-1', sourcePath: '/work/raw' }),
        makeSourcedRow({
          parentSessionId: 'session-1',
          project: 'raw-child',
          sessionId: 'session-2',
          sourcePath: '/work/raw',
        }),
      ],
    });
    const newer = createUsageSnapshot({
      source: { hostname: 'host-test', platform: 'linux' },
      generatedAt: new Date('2026-01-02T00:00:00.000Z'),
      machine: testMachine,
      rows: [
        makeSourcedRow({
          project: 'raw-newer',
          sessionId: 'session-1',
          sourcePath: '/work/raw',
          tokens: { cr: 0, cw: 0, in: 20, out: 10 },
        }),
        makeSourcedRow({
          parentSessionId: 'session-1',
          project: 'raw-child-newer',
          sessionId: 'session-2',
          sourcePath: '/work/raw',
          tokens: { cr: 0, cw: 0, in: 8, out: 4 },
        }),
      ],
    });

    const merged = assembleMergedUsageReport({
      generatedAt: new Date('2026-01-03T00:00:00.000Z'),
      harness: null,
      includeCursor: false,
      options: defaultOptions,
      projectAliases: [{ match: ['/work/raw'], name: 'Aliased Project' }],
      snapshots: [older, newer],
    });

    expect(merged.duplicatesDropped).toBe(2);
    expect(merged.warnings).toHaveLength(3);
    expect(merged.rows).toHaveLength(2);
    expect(merged.rows[0]?.project).toBe('Aliased Project');
    expect(merged.rows[0]?.rawProject).toBe('raw-newer');
    expect(merged.payload.warnings?.some((warning) => warning.reason === 'legacy-alias')).toBe(true);
    expect(merged.rows.find((row) => row.name === 'session-2')?.source.rootSourceSessionId).toBe('session-1');
  });

  test('assembles injected durable project groups without local services', () => {
    const snapshot = createUsageSnapshot({
      source: { hostname: 'host-test', platform: 'linux' },
      machine: testMachine,
      rows: [makeSourcedRow({ project: 'raw', sessionId: 'session-1', sourcePath: '/work/raw' })],
    });

    const merged = assembleMergedUsageReport({
      harness: null,
      includeCursor: false,
      options: defaultOptions,
      projectGroupConfigs: [{ id: 'group-a', name: 'Grouped', sources: [{ sourcePath: '/work/raw' }] }],
      snapshots: [snapshot],
    });

    expect(merged.rows[0]?.project).toBe('Grouped');
    expect(merged.payload.projectGroupConfigs?.[0]?.id).toBe('group-a');
  });

  test('does not inspect project metadata declared by portable snapshots', () => {
    const projectPath = '/portable/repository';
    const snapshot = createUsageSnapshot({
      source: { hostname: 'host-test', platform: 'linux' },
      machine: testMachine,
      rows: [
        makeSourcedRow({ project: 'repo', sessionId: 'session-1', sourcePath: projectPath }),
        makeSourcedRow({
          project: 'repo',
          sessionId: 'session-2',
          sourcePath: projectPath,
          tokens: { cr: 0, cw: 0, in: 4, out: 1 },
        }),
      ],
    });
    let gitReadCalls = 0;

    const result = collectProjectSourcesFromSnapshots({
      harness: null,
      includeCursor: false,
      includeGitRemote: true,
      readGitFile: () => {
        gitReadCalls++;
        return '[remote "origin"]\n  url = git@github.com:owner/repo.git\n';
      },
      snapshots: [snapshot],
    });

    expect(result.sources).toEqual([
      expect.objectContaining({
        gitRemote: '',
        harness: 'Claude Code',
        harnessKey: 'claude',
        machine: 'Test Machine',
        machineId: 'machine-1',
        project: 'repo',
        sessions: 2,
        sourcePath: projectPath,
        tokens: 20,
      }),
    ]);
    expect(gitReadCalls).toBe(0);
  });

  test('parses the origin remote from git config text', () => {
    expect(
      parseGitConfigRemote(`
[core]
  repositoryformatversion = 0
[remote "upstream"]
  url = https://github.com/other/repo.git
[remote "origin"]
  fetch = +refs/heads/*:refs/remotes/origin/*
  url = https://github.com/owner/repo.git
`),
    ).toBe('owner/repo');
  });
});
