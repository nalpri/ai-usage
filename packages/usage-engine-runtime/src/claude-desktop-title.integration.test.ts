import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { createStoredReportCapture, toStoredReportPublicationCapture } from '@ai-usage/report-data';
import { queryReportRows } from '@ai-usage/usage-store/reader';
import { publishServedReportRevision, usageStorePath } from '@ai-usage/usage-store/testing';
import { exportLocalMergeBundle, updateUsageMachineLabel } from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import { createScheduledSourceRegistry, type SourceRunContext } from './source-adapters';
import { isolatedSourceOptions } from './source-test-fixtures';

/**
 * Plan 155, packet B (ADR 0050, amended 2026-12-06), end to end: a Claude Session the collector names
 * after its id takes the title Claude Desktop gave it in the served revision, and the first
 * publication after the upgrade applies titles that were already stored.
 */
const machine = { id: 'machine-a', label: 'Machine A' };
const context: SourceRunContext = { reportProgress: () => Effect.void };
const SESSION_ID = '1a2b3c4d-0000-4000-8000-000000000155';
const DESKTOP_TITLE = 'Fixture: desktop title';
const CONFIG_FINGERPRINT_INPUT = {};

const writeClaudeTranscript = (home: string): void => {
  const directory = path.join(home, '.claude', 'projects', '-work-fixture');
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    path.join(directory, `${SESSION_ID}.jsonl`),
    `${JSON.stringify({
      cwd: '/work/fixture',
      message: {
        content: [],
        id: 'message-1',
        model: 'claude-sonnet-4-6',
        usage: { cache_creation_input_tokens: 0, cache_read_input_tokens: 0, input_tokens: 10, output_tokens: 5 },
      },
      requestId: 'request-1',
      sessionId: SESSION_ID,
      timestamp: '2026-10-20T09:00:00.000Z',
      type: 'assistant',
    })}\n`,
  );
};

const writeDesktopRegistry = (home: string): void => {
  const directory = path.join(home, '.config', 'Claude', 'claude-code-sessions', 'account-a', 'org-a');
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    path.join(directory, 'local_fixture.json'),
    JSON.stringify({
      cliSessionId: SESSION_ID,
      createdAt: Date.UTC(2026, 9, 20, 9),
      cwd: '/work/fixture',
      isArchived: false,
      lastActivityAt: Date.UTC(2026, 9, 20, 10),
      sessionId: 'local_fixture',
      title: DESKTOP_TITLE,
      titleSource: 'auto',
    }),
  );
};

const publish = (dbPath: string, now: number, revision: string) =>
  Effect.runPromise(
    publishServedReportRevision({
      assemble: async () => {
        const capture = await Effect.runPromise(
          createStoredReportCapture({
            config: CONFIG_FINGERPRINT_INPUT,
            dbPath,
            generatedAt: new Date(now),
            harness: null,
            includeCursor: true,
            machine,
            options: { limit: null, minTokens: 1, project: null, since: null, sort: 'date' },
          }),
        );
        return toStoredReportPublicationCapture(capture, 'c'.repeat(64));
      },
      dbPath,
      now,
      revision,
      ttlMs: 3_600_000,
      unchangedConfigFingerprint: 'c'.repeat(64),
    }),
  );

const servedTitles = (dbPath: string, revision: string) => {
  const db = new Database(dbPath, { readonly: true });
  try {
    return (
      db.query('SELECT source_row_json FROM served_report_rows WHERE revision = ?').all(revision) as {
        source_row_json: string;
      }[]
    ).map(({ source_row_json }) => {
      const row = JSON.parse(source_row_json) as { name: string; sessionLabel: string; titleSource: string };
      return { name: row.name, sessionLabel: row.sessionLabel, titleSource: row.titleSource };
    });
  } finally {
    db.close(true);
  }
};

describe('Claude Desktop titles in the served revision', () => {
  let home = '';

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  test('names a collected id-titled Claude Session after an upgrade, without reassembling twice', async () => {
    home = mkdtempSync(path.join(tmpdir(), 'plan155-desktop-title-'));
    const dbPath = usageStorePath(home);
    writeClaudeTranscript(home);
    const registry = await Effect.runPromise(
      createScheduledSourceRegistry({
        ...isolatedSourceOptions,
        machine,
        now: () => new Date('2026-10-20T12:00:00.000Z'),
      }).pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))),
    );
    await Effect.runPromise(updateUsageMachineLabel({ dbPath, machine }));
    await Effect.runPromise(registry.get('claude.sessions')?.run(context) ?? Effect.die('missing source'));

    // The collector named the Session after its id, under the display label of its harness.
    const collected = await Effect.runPromise(queryReportRows({ dbPath }));
    expect(
      collected.rows.map(({ harness, name, source, titleSource }) => ({
        harness,
        key: source.harnessKey,
        name,
        titleSource,
      })),
    ).toEqual([{ harness: 'Claude Code', key: 'claude', name: 'claude 1a2b3c4d', titleSource: 'id' }]);

    // The revision an engine before this change published, then its Desktop import: that engine
    // never advanced the generation for a Desktop row and wrote projection schema 17.
    expect(await publish(dbPath, 1000, 'revision-before')).toMatchObject({ changed: true });
    writeDesktopRegistry(home);
    await Effect.runPromise(registry.get('claude.desktop-sessions')?.run(context) ?? Effect.die('missing source'));
    const db = new Database(dbPath);
    db.query("UPDATE usage_store_metadata SET value = value - 1 WHERE key = 'generation'").run();
    db.query('UPDATE served_report_revisions SET projection_schema_version = 17').run();
    db.close(true);
    expect(servedTitles(dbPath, 'revision-before')).toEqual([
      { name: 'claude 1a2b3c4d', sessionLabel: 'claude 1a2b3c4d', titleSource: 'id' },
    ]);

    // Same generations, same config: only the projection version forces the reassembly.
    expect(await publish(dbPath, 2000, 'revision-after')).toMatchObject({ changed: true, renewed: false });
    expect(servedTitles(dbPath, 'revision-after')).toEqual([
      { name: DESKTOP_TITLE, sessionLabel: DESKTOP_TITLE, titleSource: 'desktop' },
    ]);
    expect(await publish(dbPath, 3000, 'revision-again')).toMatchObject({ changed: false });

    // The stored row and the merge bundle keep the collector's name.
    const bundle = await Effect.runPromise(exportLocalMergeBundle({ dbPath, machine }));
    expect(bundle.rows.map(({ name, titleSource }) => ({ name, titleSource }))).toEqual([
      { name: 'claude 1a2b3c4d', titleSource: 'id' },
    ]);
    expect(JSON.stringify(await Effect.runPromise(queryReportRows({ dbPath })))).not.toContain(DESKTOP_TITLE);
  });
});
