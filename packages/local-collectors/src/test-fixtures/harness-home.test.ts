import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { access, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalHistoryStorage, LocalHistoryStorage } from '@ai-usage/local-machine/local-history';
import { appendCodexRootUsage, seedHarnessHome } from '@ai-usage/local-machine/testing/harness-home';
import { Effect } from 'effect';
import { readCodexUsageSessionsResult } from '../codex-history';

const temporaryHomes: string[] = [];

const makeHome = async (): Promise<string> => {
  const home = await mkdtemp(join(tmpdir(), 'ai-usage-harness-home-'));
  temporaryHomes.push(home);
  return home;
};

afterEach(async () => {
  for (const home of temporaryHomes.splice(0)) {
    await rm(home, { recursive: true, force: true });
  }
});

const integrityCheck = (databasePath: string): string => {
  const database = new Database(databasePath, { readonly: true });
  try {
    return database.query<{ integrity_check: string }, []>('PRAGMA integrity_check').get()?.integrity_check ?? '';
  } finally {
    database.close();
  }
};

const pathExists = async (filePath: string): Promise<boolean> => {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
};

describe('seedHarnessHome', () => {
  test('seeds stable real files for every harness', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home);

    expect(fixture.ids).toEqual({
      claude: 'claude-fixture-025',
      codexChild: 'codex-child-025',
      codexRoot: 'codex-root-025',
      cursor: 'cursor-fixture-025',
      opencode: 'opencode-fixture-025',
    });
    expect(fixture.seededHarnesses).toEqual(['claude', 'codex', 'opencode', 'cursor']);
    expect(await stat(fixture.paths.codexRootRollout)).toBeDefined();
    expect(await stat(fixture.paths.claudeRootTranscript)).toBeDefined();
    expect(await stat(fixture.paths.claudeSubagentTranscript)).toBeDefined();
    expect(integrityCheck(fixture.paths.opencodeDatabase)).toBe('ok');
    expect(integrityCheck(fixture.paths.cursorDatabase)).toBe('ok');
    expect(await pathExists(join(fixture.paths.repository, '.git'))).toBe(true);

    const claudeTranscript = await readFile(fixture.paths.claudeRootTranscript, 'utf8');
    expect(claudeTranscript).toContain('"subtype":"turn_duration"');
    expect(claudeTranscript).toContain('"type":"pr-link"');
    expect(claudeTranscript).toContain('"gitBranch":"fixture/topic"');
    expect(claudeTranscript.match(/"id":"claude-message-1"/g)).toHaveLength(2);

    const codexTranscript = await readFile(fixture.paths.codexRootRollout, 'utf8');
    expect(codexTranscript).toContain('"repository_url":"git@github.com:fixture/ai-usage.git"');
    expect(codexTranscript).toContain('"branch":"fixture/main"');
    expect(codexTranscript).toContain('"commit_hash":"0123456789abcdef0123456789abcdef01234567"');
  });

  test('honors a Codex-only subset without creating other artifacts', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['codex'] });

    expect(fixture.seededHarnesses).toEqual(['codex']);
    expect(await pathExists(join(home, '.claude'))).toBe(false);
    expect(await pathExists(fixture.paths.opencodeDatabase)).toBe(false);
    expect(await pathExists(fixture.paths.cursorDatabase)).toBe(false);
  });

  test('seeds 205 Codex sessions without changing the root scenario', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { codexSessionCount: 205, harnesses: ['codex'] });
    const { sessions } = await Effect.runPromise(
      readCodexUsageSessionsResult.pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))),
    );

    expect(sessions).toHaveLength(205);
    const root = sessions.find((session) => session.source.sourceSessionId === fixture.ids.codexRoot);
    expect(root).toMatchObject({ durationMs: 120_010, partial: true, turns: 3 });
    expect(root?.models).toEqual(['gpt-5.6-sol', 'gpt-5.6-terra']);
  });

  test('rejects appends when Codex was not seeded', async () => {
    const home = await makeHome();
    const fixture = await seedHarnessHome(home, { harnesses: ['claude'] });

    expect(appendCodexRootUsage(fixture)).rejects.toThrow('the codex harness was not seeded');
  });
});
