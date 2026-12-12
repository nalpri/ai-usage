import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { collectClaudeDesktopSessions } from '@ai-usage/local-collectors/claude-desktop-sessions';
import { LocalHistoryError } from '@ai-usage/local-machine/errors';
import {
  createLocalHistoryStorage,
  LocalHistoryStorage,
  type LocalHistoryStorage as LocalHistoryStorageService,
} from '@ai-usage/local-machine/local-history';
import { collectionSourceDefinitions, sourceControlBounds } from '@ai-usage/report-core/source-control';
import { Effect } from 'effect';
import { type SanitizableSourceWarning, sanitizeSourceWarnings } from './source-warnings';

describe('source warning publication boundary', () => {
  test('dates historical metric uncertainty without promoting recent, unknown or future dates to history', () => {
    const now = new Date('2026-10-06T12:00:00.000Z');
    const metric = { operation: 'metricValidation', affectedSessions: 13, rejectedRecords: 14 };
    const warnings = sanitizeSourceWarnings(
      'Codex sessions',
      [
        { ...metric, lastObservedAt: '2026-09-08T08:22:09.743Z' },
        { ...metric, lastObservedAt: '2026-10-06T08:22:09.743Z' },
        { ...metric, lastObservedAt: '2026-10-08T08:22:09.743Z' },
        { ...metric, lastObservedAt: 'private-invalid-timestamp' },
        metric,
      ],
      now,
    );
    expect(warnings.map(({ code }) => code)).toEqual([
      'historicalMetricValidation',
      ...Array.from({ length: 4 }, () => 'metricValidation'),
    ]);
    expect(warnings[0]?.message).toContain('13 historical sessions');
    expect(warnings[0]?.message).toContain('2026-09-08');
    expect(warnings[0]?.message).toContain('No metric anomalies in the last 7 days');
    expect(JSON.stringify(warnings)).not.toContain('private-invalid-timestamp');
  });

  test('publishes validated singular and plural counts without local diagnostic text', () => {
    const privateWarning = {
      message: 'Rejected value token=secret from /home/operator/history.db',
      operation: 'metric validation\n',
      path: '/home/operator/history.db',
      rejectedRecords: 1,
      sql: 'SELECT private_value FROM history',
    };
    const warnings = sanitizeSourceWarnings('Codex sessions', [
      privateWarning,
      { operation: 'metricValidation', rejectedRecords: 2 },
    ]);

    expect(warnings).toEqual([
      {
        code: 'metric-validation-',
        message: 'Codex sessions rejected 1 local record as incomplete or malformed.',
      },
      {
        code: 'metricValidation',
        message: 'Codex sessions rejected 2 local records as incomplete or malformed.',
      },
    ]);
    expect(JSON.stringify(warnings)).not.toContain('/home/operator');
    expect(JSON.stringify(warnings)).not.toContain('token=secret');
    expect(JSON.stringify(warnings)).not.toContain('SELECT');
  });

  test('uses the generic fallback for absent or untrusted rejected-record counts', () => {
    const warnings = sanitizeSourceWarnings('RTK savings', [
      { operation: '', rejectedRecords: 0 },
      { operation: 'metricValidation', rejectedRecords: 1_000_001 },
      { operation: 'metricValidation', rejectedRecords: Number.POSITIVE_INFINITY },
      { operation: 'metricValidation' },
    ]);

    expect(warnings[0]?.code).toBe('collector-warning');
    expect(warnings.map((warning) => warning.message)).toEqual(
      Array.from({ length: 4 }, () => 'RTK savings completed with an incomplete or rejected local record.'),
    );
  });

  test('names a failed read-back of the stored Desktop sessions instead of a rejected record', () => {
    const warnings = sanitizeSourceWarnings('Claude Desktop sessions', [
      { operation: 'claudeDesktopSessions.wakeReadFailed' },
      ...Array.from({ length: sourceControlBounds.maxWarningsPerSource }, () => ({ operation: 'metricValidation' })),
    ]);

    expect(warnings[0]).toEqual({
      code: 'claudeDesktopSessions.wakeReadFailed',
      message:
        'Claude Desktop sessions could not be read back after the import; every work fact producer was asked to read them itself.',
    });
    expect(sanitizeSourceWarnings('Codex sessions', [{ operation: 'constructor' }])[0]?.message).toBe(
      'Codex sessions completed with an incomplete or rejected local record.',
    );
  });

  describe('code-owned sentences', () => {
    const privatePath = '/private/x.jsonl';
    const privateSql = 'SELECT secret_column FROM private_table';
    const privateMessage = `Local detail ${privatePath} ${privateSql}`;
    const local = { message: privateMessage, path: privatePath, sql: privateSql };
    const counted = (operation: string) => ({ ...local, operation, rejectedRecords: 3 });
    const lineage = (operation: string) => ({ ...local, affectedSessions: 3, operation });
    const uncounted = (operation: string) => ({ ...local, operation });
    const cases: readonly {
      readonly expected: string;
      readonly warning: SanitizableSourceWarning & {
        readonly message: string;
        readonly operation: string;
        readonly path: string;
        readonly sql: string;
      };
    }[] = [
      {
        expected:
          'Codex sessions could not read 3 history file(s); their sessions are missing from this pass. 2 session(s) were held back and keep their stored rows.',
        warning: { ...counted('unreadableHistoryFile'), withheldSessions: 2 },
      },
      {
        expected:
          'Codex sessions read its most recently changed history files; 3 older file(s) were left out this pass and their sessions keep their stored rows. 2 session(s) were held back and keep their stored rows.',
        warning: { ...counted('historyFileBudget'), withheldSessions: 2 },
      },
      {
        expected: 'Codex sessions: 3 history file(s) exceed the record budget; their sessions are lower bounds.',
        warning: counted('historyRecordBudget'),
      },
      {
        expected: 'Codex sessions dropped 3 oversized history record(s); the affected sessions are lower bounds.',
        warning: counted('oversizedHistoryLine'),
      },
      {
        expected: 'Codex sessions dropped 3 unreadable history record(s); the affected sessions are lower bounds.',
        warning: counted('malformedHistoryLine'),
      },
      {
        expected: 'Codex sessions held back 3 child session(s) until their parent history can be read.',
        warning: counted('deferredUsageOwnership'),
      },
      {
        expected:
          'Codex sessions ignored 3 history record(s) of a type or layout it does not recognize; nothing collected depends on them.',
        warning: counted('unrecognizedRecordType'),
      },
      {
        expected: 'Codex sessions rejected 3 malformed skill observation record(s); usage is unaffected.',
        warning: counted('skillObservationValidation'),
      },
      {
        expected: 'Codex sessions read only part of the skill observations; their count is a lower bound.',
        warning: uncounted('skillObservationTruncated'),
      },
      {
        expected: 'Codex sessions could not list one history directory; the sessions there are missing from this pass.',
        warning: uncounted('unlistedHistoryDirectory'),
      },
      {
        expected:
          'Codex sessions could not read its collection cache, so this pass read all its history again; usage is unaffected.',
        warning: uncounted('collectionCache.unreadable'),
      },
      {
        expected:
          'Codex sessions could not save its collection cache, so a later pass may read the same history again; usage is unaffected.',
        warning: uncounted('collectionCache.unwritable'),
      },
      {
        expected:
          'Codex sessions did not save its collection cache because it is over the cache size bound, so a later pass may read the same history again; usage is unaffected.',
        warning: uncounted('collectionCache.oversize'),
      },
      {
        expected:
          'Codex sessions could not read its thread metadata; parent, model, origin and title are missing this pass.',
        warning: uncounted('codex.threadMetadata'),
      },
      {
        expected:
          'Codex sessions could not read its thread metadata; parent, model, origin and title are missing this pass.',
        warning: uncounted('opencode.threadMetadata'),
      },
      {
        expected: 'Codex sessions both collected and retired 3 session(s) in one pass; they stay active.',
        warning: counted('rowRetirement.emittedAndRetired'),
      },
      {
        expected: 'The usage store refused to retire 3 Codex sessions session(s); they stay active.',
        warning: counted('rowRetirement.storeRefused'),
      },
      {
        expected: 'The usage store refused 3 Codex sessions row replacement(s); the older rows stay active.',
        warning: counted('rowSupersession.storeRefused'),
      },
      {
        expected: 'The usage store refused 3 Codex sessions record(s); they are missing from this pass.',
        warning: counted('claudeDesktopSessions.storeRefused'),
      },
      {
        expected:
          'Codex sessions: the usage store refused the launch evidence of 3 session(s); it was not stored this pass and usage is unaffected.',
        warning: counted('launchEvidence.storeRefused'),
      },
      {
        expected:
          'Codex sessions did not record the source turns of 3 row(s) above the per-row turn bound; an older export row holding those turns may count them a second time.',
        warning: counted('cursorCsv.sourceTurnsSkipped'),
      },
      {
        expected: 'Codex sessions: 3 session(s) have incomplete launch evidence; related sessions may be unlinked.',
        warning: lineage('claude.lineage-partial'),
      },
      {
        expected:
          'Codex sessions: 3 session link(s) name a session absent from collected history; related work may be missing.',
        warning: lineage('claude.lineage-unresolved'),
      },
      {
        expected: 'Codex sessions: 3 session(s) have conflicting lineage evidence; no ambiguous parent is added.',
        warning: lineage('claude.lineage-conflict'),
      },
      {
        expected:
          "Codex sessions history may be deleted by Claude Code's transcript retention; check cleanupPeriodDays in its settings.",
        warning: uncounted('claude.settings'),
      },
      {
        expected: 'Codex sessions read only part of the workspace storage; some sessions carry no project.',
        warning: uncounted('cursor.workspaceStorage'),
      },
      {
        expected: 'Codex sessions: a configured usage export path does not exist.',
        warning: uncounted('cursorCsv.input'),
      },
      {
        expected: 'Codex sessions did not reconcile the usage export because the Cursor database could not be read.',
        warning: uncounted('cursorCsv.deferred'),
      },
      {
        expected: 'Codex sessions skipped replacing export rows this pass; the older rows stay active.',
        warning: uncounted('cursorCsv.supersessionSkipped'),
      },
      {
        expected: 'Codex sessions kept 3 session file(s) with fields cut to the Work attention bounds.',
        warning: counted('claudeDesktopSessions.clamped'),
      },
      {
        expected: 'Codex sessions did not read 3 session file(s) larger than the file size bound.',
        warning: counted('claudeDesktopSessions.oversized'),
      },
      {
        expected: 'Codex sessions did not read 3 registry item(s) that are not regular files.',
        warning: counted('claudeDesktopSessions.notRegularFile'),
      },
      {
        expected: 'Codex sessions rejected 3 session file(s) that are not valid JSON.',
        warning: counted('claudeDesktopSessions.invalidJson'),
      },
      {
        expected: 'Codex sessions could not read 3 session file(s) or their modification time this pass.',
        warning: counted('claudeDesktopSessions.unreadable'),
      },
      {
        expected: 'Codex sessions rejected 3 session file(s) that are not a valid session record.',
        warning: counted('claudeDesktopSessions.rejectedFormat'),
      },
      {
        expected:
          'Codex sessions read only part of the session registry; some session files may not have been read this pass.',
        warning: uncounted('claudeDesktopSessions.truncated'),
      },
    ];

    for (const { expected, warning } of cases) {
      test(`publishes the ${warning.operation} sentence without path, SQL or local message text`, () => {
        const [published] = sanitizeSourceWarnings('Codex sessions', [warning]);

        expect(published).toEqual({ code: warning.operation, message: expected });
        const serialized = JSON.stringify(published);
        for (const detail of [privatePath, privateSql, privateMessage, 'secret_column']) {
          expect(serialized).not.toContain(detail);
        }
      });
    }

    test('publishes the withheld part only for a validated session count', () => {
      for (const withheldSessions of [-1, 1.5, 0, 1_000_001, Number.NaN]) {
        const published = sanitizeSourceWarnings('Claude sessions', [
          { operation: 'unreadableHistoryFile', rejectedRecords: 1, withheldSessions },
          { operation: 'historyFileBudget', rejectedRecords: 4, withheldSessions },
        ]).map(({ message }) => message);

        expect(published).toEqual([
          'Claude sessions could not read 1 history file(s); their sessions are missing from this pass.',
          'Claude sessions read its most recently changed history files; 4 older file(s) were left out this pass and their sessions keep their stored rows.',
        ]);
      }
    });

    test('keeps the generic fallback for a code outside the table or a sentence without its valid count', () => {
      const published = (
        [
          { operation: 'readFileMetadata', rejectedRecords: 2 },
          { operation: 'readFileMetadata' },
          { operation: 'historyFileBudget', rejectedRecords: 0, withheldSessions: 3 },
          { operation: 'rowRetirement.storeRefused', rejectedRecords: 1_000_001 },
          { operation: 'claude.lineage-partial', affectedSessions: 1.5 },
          { operation: 'claude.lineage-conflict', rejectedRecords: 2 },
          { operation: 'threadMetadata' },
        ] satisfies SanitizableSourceWarning[]
      ).map((warning) => sanitizeSourceWarnings('Codex sessions', [warning])[0]?.message);

      expect(published).toEqual([
        'Codex sessions rejected 2 local records as incomplete or malformed.',
        'Codex sessions completed with an incomplete or rejected local record.',
        'Codex sessions completed with an incomplete or rejected local record.',
        'Codex sessions completed with an incomplete or rejected local record.',
        'Codex sessions completed with an incomplete or rejected local record.',
        'Codex sessions rejected 2 local records as incomplete or malformed.',
        'Codex sessions completed with an incomplete or rejected local record.',
      ]);
    });

    test('fits every sentence in the published message bound with the longest label and seven-digit counts', () => {
      const longestLabel = collectionSourceDefinitions
        .map(({ label }) => label)
        .reduce((longest, label) => (label.length > longest.length ? label : longest));
      for (const { warning } of cases) {
        const [published] = sanitizeSourceWarnings(longestLabel, [
          {
            ...warning,
            ...('rejectedRecords' in warning ? { rejectedRecords: 1_000_000 } : {}),
            ...('affectedSessions' in warning ? { affectedSessions: 1_000_000 } : {}),
            ...('withheldSessions' in warning ? { withheldSessions: 1_000_000 } : {}),
          },
        ]);

        expect(published?.message).toContain(longestLabel);
        expect(published?.message?.length ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(
          sourceControlBounds.maxMessageLength,
        );
      }
    });
  });

  describe('refused launch evidence and skipped source turns say what happened, with or without a count', () => {
    const table: readonly {
      readonly expected: string;
      readonly label: string;
      readonly warning: SanitizableSourceWarning;
    }[] = [
      {
        expected:
          'Claude sessions: the usage store refused the launch evidence of 1 session(s); it was not stored this pass and usage is unaffected.',
        label: 'Claude sessions',
        warning: { operation: 'launchEvidence.storeRefused', rejectedRecords: 1 },
      },
      {
        expected:
          'Claude sessions: the usage store refused the launch evidence of some session(s); it was not stored this pass and usage is unaffected.',
        label: 'Claude sessions',
        warning: { operation: 'launchEvidence.storeRefused' },
      },
      {
        expected:
          'Claude sessions: the usage store refused the launch evidence of some session(s); it was not stored this pass and usage is unaffected.',
        label: 'Claude sessions',
        warning: { operation: 'launchEvidence.storeRefused', rejectedRecords: 1_000_001 },
      },
      {
        expected:
          'Cursor sessions did not record the source turns of 2 row(s) above the per-row turn bound; an older export row holding those turns may count them a second time.',
        label: 'Cursor sessions',
        warning: { operation: 'cursorCsv.sourceTurnsSkipped', rejectedRecords: 2 },
      },
      {
        expected:
          'Cursor sessions did not record the source turns of some row(s) above the per-row turn bound; an older export row holding those turns may count them a second time.',
        label: 'Cursor sessions',
        warning: { operation: 'cursorCsv.sourceTurnsSkipped' },
      },
      {
        expected:
          'Cursor sessions did not record the source turns of some row(s) above the per-row turn bound; an older export row holding those turns may count them a second time.',
        label: 'Cursor sessions',
        warning: { operation: 'cursorCsv.sourceTurnsSkipped', rejectedRecords: 0 },
      },
    ];

    for (const { expected, label, warning } of table) {
      test(`publishes the ${warning.operation} sentence for rejectedRecords ${String(warning.rejectedRecords)}`, () => {
        const [published] = sanitizeSourceWarnings(label, [warning]);
        const [fallback] = sanitizeSourceWarnings(label, [{ ...warning, operation: 'codeOutsideTheTable' }]);

        expect(published).toEqual({ code: warning.operation ?? '', message: expected });
        expect(published?.message).not.toBe(fallback?.message);
      });
    }

    test('publishes a launch evidence refusal that follows a full set of collector warnings', () => {
      const collectorWarnings = Array.from({ length: sourceControlBounds.maxWarningsPerSource }, (_, index) => ({
        operation: 'malformedHistoryLine',
        rejectedRecords: index + 1,
      }));
      for (const refusal of [
        { operation: 'launchEvidence.storeRefused', rejectedRecords: 4 },
        { operation: 'launchEvidence.storeRefused' },
      ]) {
        const published = sanitizeSourceWarnings('Claude sessions', [...collectorWarnings, refusal]);

        expect(published).toHaveLength(sourceControlBounds.maxWarningsPerSource);
        expect(published[0]?.code).toBe('launchEvidence.storeRefused');
      }
    });
  });

  describe('engine-added warnings before the cap', () => {
    const collectorWarnings = Array.from({ length: sourceControlBounds.maxWarningsPerSource }, (_, index) => ({
      operation: index % 2 === 0 ? 'malformedHistoryLine' : 'oversizedHistoryLine',
      rejectedRecords: index + 1,
    }));

    test('publishes a store refusal that follows a full set of collector warnings', () => {
      const published = sanitizeSourceWarnings('Codex sessions', [
        ...collectorWarnings,
        { operation: 'rowRetirement.storeRefused', rejectedRecords: 5 },
      ]);

      expect(published).toHaveLength(sourceControlBounds.maxWarningsPerSource);
      expect(published[0]).toEqual({
        code: 'rowRetirement.storeRefused',
        message: 'The usage store refused to retire 5 Codex sessions session(s); they stay active.',
      });
      expect(published.slice(1).map(({ message }) => message)).toEqual(
        collectorWarnings
          .slice(0, -1)
          .map((warning) => sanitizeSourceWarnings('Codex sessions', [warning])[0]?.message),
      );
    });

    test('publishes the retention warning that follows a full set of collector warnings', () => {
      const published = sanitizeSourceWarnings('Claude sessions', [
        ...collectorWarnings,
        { operation: 'claude.settings' },
      ]);

      expect(published.map(({ code }) => code)).toContain('claude.settings');
    });

    test('keeps the order of the engine warnings among themselves and of the collector warnings among theirs', () => {
      const published = sanitizeSourceWarnings('Claude Desktop sessions', [
        { operation: 'malformedHistoryLine', rejectedRecords: 1 },
        { operation: 'claudeDesktopSessions.wakeReadFailed' },
        { operation: 'oversizedHistoryLine', rejectedRecords: 1 },
        { operation: 'claude.settings' },
        { operation: 'rowRetirement.emittedAndRetired', rejectedRecords: 1 },
        { operation: 'unreadableHistoryFile', rejectedRecords: 1 },
        { operation: 'rowSupersession.storeRefused', rejectedRecords: 1 },
        { operation: 'claudeDesktopSessions.storeRefused', rejectedRecords: 1 },
        { operation: 'rowRetirement.storeRefused', rejectedRecords: 1 },
      ]);

      expect(published.map(({ code }) => code)).toEqual([
        'claudeDesktopSessions.wakeReadFailed',
        'claude.settings',
        'rowRetirement.emittedAndRetired',
        'rowSupersession.storeRefused',
        'claudeDesktopSessions.storeRefused',
        'rowRetirement.storeRefused',
        'malformedHistoryLine',
        'oversizedHistoryLine',
      ]);
    });
  });

  describe('Claude Desktop registry sentences through the collector seam', () => {
    const label = 'Claude Desktop sessions';
    const temporaryHomes: string[] = [];
    const registryOf = (home: string) => join(home, '.config', 'Claude', 'claude-code-sessions');
    const session = (id: string) => ({
      cliSessionId: `cli-${id}`,
      createdAt: Date.UTC(2026, 9, 18, 12),
      cwd: '/fixture/work',
      isArchived: false,
      lastActivityAt: Date.UTC(2026, 9, 19, 12),
      sessionId: `local_${id}`,
      title: `Fixture ${id}`,
    });

    afterEach(async () => {
      await Promise.all(temporaryHomes.splice(0).map((home) => rm(home, { force: true, recursive: true })));
    });

    const seedRegistry = async (files: Readonly<Record<string, unknown>>): Promise<string> => {
      const home = await mkdtemp(join(tmpdir(), 'source-warnings-desktop-'));
      temporaryHomes.push(home);
      for (const [relativePath, value] of Object.entries(files)) {
        const filePath = join(registryOf(home), relativePath);
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, typeof value === 'string' ? value : JSON.stringify(value));
      }
      return home;
    };

    const collect = (
      storage: LocalHistoryStorageService,
      options: Partial<Parameters<typeof collectClaudeDesktopSessions>[0]> = {},
    ) =>
      Effect.runPromise(
        collectClaudeDesktopSessions({ machineId: 'machine-fixture', ...options }).pipe(
          Effect.provideService(LocalHistoryStorage, storage),
        ),
      );

    const published = (warnings: readonly SanitizableSourceWarning[], code: string) =>
      sanitizeSourceWarnings(label, warnings).find((warning) => warning.code === code)?.message;

    const truncatedSentence = `${label} read only part of the session registry; some session files may not have been read this pass.`;

    test('says part of the registry was read when the file bound stops the scan', async () => {
      const home = await seedRegistry({
        'account-a/org-a/local_one.json': session('one'),
        'account-b/org-b/local_two.json': session('two'),
      });
      const collection = await collect(createLocalHistoryStorage(home), { maximumFiles: 1 });

      expect(collection.observations.map((observation) => observation.desktopSessionId)).toEqual(['local_one']);
      expect(published(collection.warnings, 'claudeDesktopSessions.truncated')).toBe(truncatedSentence);
    });

    test('says the same when one directory cannot be listed and the later ones are still read', async () => {
      const home = await seedRegistry({
        'account-a/org-a/local_one.json': session('one'),
        'account-b/org-b/local_two.json': session('two'),
      });
      const storage = createLocalHistoryStorage(home);
      const unlistable = join(registryOf(home), 'account-a');
      const collection = await collect({
        ...storage,
        readDir: (directory) =>
          directory === unlistable
            ? Effect.fail(new LocalHistoryError({ cause: new Error('denied'), operation: 'readDir', path: directory }))
            : storage.readDir(directory),
      });

      expect(collection.completeness.truncated).toBe(true);
      expect(collection.observations.map((observation) => observation.desktopSessionId)).toEqual(['local_two']);
      expect(published(collection.warnings, 'claudeDesktopSessions.truncated')).toBe(truncatedSentence);
    });

    test('does not claim a file was missed when the directory that cannot be listed is empty', async () => {
      const home = await seedRegistry({ 'account-b/org-b/local_two.json': session('two') });
      const unlistable = join(registryOf(home), 'account-a');
      await mkdir(unlistable, { recursive: true });
      const storage = createLocalHistoryStorage(home);
      const collection = await collect({
        ...storage,
        readDir: (directory) =>
          directory === unlistable
            ? Effect.fail(new LocalHistoryError({ cause: new Error('denied'), operation: 'readDir', path: directory }))
            : storage.readDir(directory),
      });

      expect(collection.completeness.truncated).toBe(true);
      expect(collection.observations.map((observation) => observation.desktopSessionId)).toEqual(['local_two']);
      expect(published(collection.warnings, 'claudeDesktopSessions.truncated')).toBe(truncatedSentence);
    });

    test('counts a file without a usable modification time with the files that could not be read', async () => {
      const home = await seedRegistry({ 'account-a/org-a/local_one.json': session('one') });
      const storage = createLocalHistoryStorage(home);
      const readFileMetadata = storage.readFileMetadata.bind(storage);
      const collection = await collect({
        ...storage,
        readFileMetadata: (filePath) =>
          readFileMetadata(filePath).pipe(Effect.map((metadata) => ({ ...metadata, mtimeMs: Number.NaN }))),
      });

      expect(published(collection.warnings, 'claudeDesktopSessions.unreadable')).toBe(
        `${label} could not read 1 session file(s) or their modification time this pass.`,
      );
    });

    test('names every rejected file shape as not a valid session record', async () => {
      const { title: _title, ...withoutTitle } = session('two');
      const home = await seedRegistry({
        'account-a/org-a/local_one.json': [],
        'account-a/org-a/local_two.json': withoutTitle,
      });
      const collection = await collect(createLocalHistoryStorage(home));

      expect(published(collection.warnings, 'claudeDesktopSessions.rejectedFormat')).toBe(
        `${label} rejected 2 session file(s) that are not a valid session record.`,
      );
    });
  });

  test('caps warning count and code length at the source-control boundary', () => {
    const warnings = sanitizeSourceWarnings(
      'Cursor sessions',
      Array.from({ length: sourceControlBounds.maxWarningsPerSource + 2 }, () => ({
        operation: 'x'.repeat(80),
      })),
    );

    expect(warnings).toHaveLength(sourceControlBounds.maxWarningsPerSource);
    expect(warnings[0]?.code).toBe('x'.repeat(64));
  });
});
