import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { WorkJournalSourceRead, WorkJournalSourceReads } from '@ai-usage/report-core/work-journal';
import { Effect } from 'effect';
import { createLocalHistoryStorage, LocalHistoryStorage } from './local-history';
import { readWorkJournalSources, readWorkJournalSourcesAt, type WorkJournalReadBounds } from './work-journal-sources';

const datedLine = (at: number, text = '') => ({ text, timestamp: new Date(at).toISOString(), type: 'assistant' });

const NOW = Date.parse('2026-12-11T12:00:00.000Z');
const MINUTE = 60_000;
const SLUG = '-home-operator-src-ai-usage';
const REPOSITORY = '/home/operator/src/ai-usage';

interface RegistryEntry {
  readonly cliSessionId: string;
  readonly isArchived?: boolean;
  readonly lastActivityAt: number;
  readonly lastAssistantCliSessionId?: string;
  readonly postTurnSummary?: { status_category: string; status_detail: string; needs_action: string };
  readonly prs?: readonly { prNumber: number; repo: string; host: string; state: string; url: string }[];
  readonly sessionId: string;
  readonly title: string;
}

interface SubAgentEntry {
  readonly agentType: string;
  readonly description: string;
  /** The time of the transcript's one dated record; without it the file carries no dated record. */
  readonly lastRecordAt?: number;
  readonly name: string;
  readonly writtenAt: number;
}

/** A disposable harness home, written file by file with explicit modification times. */
class JournalHomeBuilder {
  readonly home: string;

  constructor(home: string) {
    this.home = home;
  }

  private async write(file: string, content: string, mtimeMs: number): Promise<string> {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, content);
    const seconds = mtimeMs / 1000;
    await utimes(file, seconds, seconds);
    return file;
  }

  private registryDirectory(): string {
    return path.join(this.home, '.config', 'Claude', 'claude-code-sessions', 'account-1', 'org-1');
  }

  async registry(entry: RegistryEntry): Promise<this> {
    const document = {
      createdAt: entry.lastActivityAt - 60 * MINUTE,
      cwd: `${REPOSITORY}/.claude/worktrees/journal`,
      gitAnchors: [{ commonDir: `${REPOSITORY}/.git` }],
      isArchived: entry.isArchived ?? false,
      lastTurnEdgeAt: entry.lastActivityAt,
      ...entry,
    };
    await this.write(
      path.join(this.registryDirectory(), `local_${entry.sessionId}.json`),
      JSON.stringify(document),
      entry.lastActivityAt,
    );
    return this;
  }

  async rawRegistryFile(name: string, content: string): Promise<this> {
    await this.write(path.join(this.registryDirectory(), name), content, NOW);
    return this;
  }

  async transcript(id: string, lines: readonly unknown[], writtenAt: number, slug = SLUG): Promise<this> {
    await this.write(
      path.join(this.home, '.claude', 'projects', slug, `${id}.jsonl`),
      `${lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')}\n`,
      writtenAt,
    );
    return this;
  }

  async subAgent(sessionId: string, agent: SubAgentEntry): Promise<this> {
    const directory = path.join(this.home, '.claude', 'projects', SLUG, sessionId, 'subagents');
    const record = agent.lastRecordAt === undefined ? {} : datedLine(agent.lastRecordAt);
    await this.write(path.join(directory, `agent-${agent.name}.jsonl`), `${JSON.stringify(record)}\n`, agent.writtenAt);
    await this.write(
      path.join(directory, `agent-${agent.name}.meta.json`),
      JSON.stringify({ agentType: agent.agentType, description: agent.description }),
      agent.writtenAt,
    );
    return this;
  }

  async customTitle(sessionId: string, title: string): Promise<this> {
    await this.write(
      path.join(this.home, '.claude', 'projects', SLUG, sessionId, 'custom-title.json'),
      JSON.stringify({ customTitle: title }),
      NOW,
    );
    return this;
  }

  /** Sets a project directory's own modification time, after its files were written. */
  async projectDirectoryTime(slug: string, mtimeMs: number): Promise<this> {
    const seconds = mtimeMs / 1000;
    await utimes(path.join(this.home, '.claude', 'projects', slug), seconds, seconds);
    return this;
  }

  /** Replaces the registry directory with a regular file, so the registry cannot be listed. */
  async unlistableRegistry(): Promise<this> {
    await this.write(path.join(this.home, '.config', 'Claude', 'claude-code-sessions'), 'not a directory', NOW);
    return this;
  }
}

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { force: true, recursive: true })));
});

const newHome = async (): Promise<JournalHomeBuilder> => {
  const home = await mkdtemp(path.join(tmpdir(), 'work-journal-'));
  homes.push(home);
  return new JournalHomeBuilder(home);
};

const read = (builder: JournalHomeBuilder, bounds: Partial<WorkJournalReadBounds> = {}) =>
  Effect.runPromise(
    readWorkJournalSources({ bounds, now: NOW }).pipe(
      Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(builder.home)),
    ),
  );

const factsOf = <Fact>(source: WorkJournalSourceRead<Fact>): readonly Fact[] => {
  if (source.outcome !== 'read') {
    throw new Error(`Expected a read source, got ${source.outcome}: ${source.message}`);
  }
  return source.facts;
};

const userLine = (text: string) => ({ cwd: REPOSITORY, message: { content: text }, type: 'user' });

describe('readWorkJournalSources', () => {
  test('an empty home reads every Claude source as empty and says Codex and OpenCode are not read', async () => {
    const reads: WorkJournalSourceReads = await read(await newHome());
    expect(reads.claudeDesktop).toEqual({ facts: [], outcome: 'read', skipped: [] });
    expect(reads.claudeTerminal).toEqual({ facts: [], outcome: 'read', skipped: [] });
    expect(reads.codex.outcome).toBe('not-read');
    expect(reads.opencode.outcome).toBe('not-read');
  });

  test('a registry session takes its transcript time, its status, its pull requests and its recent sub-agents', async () => {
    const builder = await newHome();
    await builder.registry({
      cliSessionId: 'cli-old',
      lastActivityAt: NOW - 30 * MINUTE,
      lastAssistantCliSessionId: 'cli-new',
      postTurnSummary: { needs_action: 'Approve the merge', status_category: 'review_ready', status_detail: 'Ready' },
      prs: [{ host: 'github.com', prNumber: 7, repo: 'o/r', state: 'OPEN', url: 'https://github.com/o/r/pull/7' }],
      sessionId: 'one',
      title: 'Port the journal',
    });
    await builder.transcript('cli-old', [userLine('old')], NOW - 50 * MINUTE);
    await builder.transcript('cli-new', [userLine('new')], NOW - 20 * MINUTE);
    await builder.subAgent('cli-new', {
      agentType: 'implementer',
      description: 'Write the reader',
      name: 'a1',
      writtenAt: NOW - MINUTE,
    });
    await builder.subAgent('cli-new', {
      agentType: 'Explore',
      description: 'Old search',
      name: 'a2',
      writtenAt: NOW - 10 * MINUTE,
    });

    const reads = await read(builder);
    expect(factsOf(reads.claudeDesktop)).toEqual([
      {
        archived: false,
        cliSessionId: 'cli-new',
        commonDir: `${REPOSITORY}/.git`,
        cwd: `${REPOSITORY}/.claude/worktrees/journal`,
        desktopSessionId: 'one',
        lastTurnAt: NOW - 30 * MINUTE,
        needsAction: 'Approve the merge',
        pullRequests: [{ number: 7, state: 'OPEN', url: 'https://github.com/o/r/pull/7' }],
        registryActivityAt: NOW - 30 * MINUTE,
        statusDetail: 'Ready',
        title: 'Port the journal',
        transcript: {
          latestSubAgentWrittenAt: NOW - MINUTE,
          recentSubAgents: [{ agentType: 'implementer', description: 'Write the reader', writtenAt: NOW - MINUTE }],
          writtenAt: NOW - 20 * MINUTE,
        },
      },
    ]);
    // Both CLI sessions belong to the Desktop session: neither is listed again as a terminal session.
    expect(factsOf(reads.claudeTerminal)).toEqual([]);
  });

  test('a malformed or unparsable registry file is counted for its source and the rest still answers', async () => {
    const builder = await newHome();
    await builder.registry({ cliSessionId: 'cli-1', lastActivityAt: NOW - MINUTE, sessionId: 'one', title: 'Kept' });
    await builder.rawRegistryFile('local_broken.json', '{ not json');
    await builder.rawRegistryFile('local_shapeless.json', JSON.stringify({ title: 'no identity' }));
    await builder.transcript('terminal-1', [userLine('Rebuild the flake')], NOW - 5 * MINUTE);

    const reads = await read(builder);
    if (reads.claudeDesktop.outcome !== 'read') {
      throw new Error('The registry should still be read.');
    }
    expect(reads.claudeDesktop.facts.map((fact) => fact.title)).toEqual(['Kept']);
    expect(reads.claudeDesktop.skipped).toEqual(
      expect.arrayContaining([
        { count: 1, reason: 'invalid-json' },
        { count: 1, reason: 'rejected-format' },
      ]),
    );
    expect(factsOf(reads.claudeTerminal).map((fact) => fact.firstPrompt)).toEqual(['Rebuild the flake']);
  });

  test('a registry that cannot be listed is a typed failure for that source only', async () => {
    const builder = await newHome();
    await builder.unlistableRegistry();
    await builder.transcript('terminal-1', [userLine('Still here')], NOW - MINUTE);

    const reads = await read(builder);
    expect(reads.claudeDesktop).toEqual({
      message: 'Listing the Claude Desktop registry failed.',
      outcome: 'failed',
    });
    expect(factsOf(reads.claudeTerminal).map((fact) => fact.firstPrompt)).toEqual(['Still here']);
  });

  test('terminal sessions take their custom title, skip old transcripts, and read only a bounded head', async () => {
    const builder = await newHome();
    const padding = { padding: 'x'.repeat(400), type: 'system' };
    await builder.transcript('titled', [userLine('ignored')], NOW - MINUTE);
    await builder.customTitle('titled', 'My named session');
    await builder.transcript('large', [padding, userLine('Beyond the head')], NOW - 2 * MINUTE);
    await builder.transcript('small', [userLine('Inside the head')], NOW - 3 * MINUTE);
    await builder.transcript('stale', [userLine('Four days old')], NOW - 4 * 86_400_000);

    const reads = await read(builder, { transcriptHeadBytes: 256 });
    expect(
      factsOf(reads.claudeTerminal).map((fact) => [fact.cliSessionId, fact.customTitle, fact.firstPrompt]),
    ).toEqual([
      ['titled', 'My named session', 'ignored'],
      ['large', null, null],
      ['small', null, 'Inside the head'],
    ]);
  });

  test('more terminal sessions than the bound are cut, newest kept, and the cut is counted', async () => {
    const builder = await newHome();
    for (const index of [1, 2, 3]) {
      await builder.transcript(`t${index}`, [userLine(`Session ${index}`)], NOW - index * MINUTE);
    }
    const reads = await read(builder, { maxTerminalSessions: 2 });
    if (reads.claudeTerminal.outcome !== 'read') {
      throw new Error('Expected a read.');
    }
    expect(reads.claudeTerminal.facts.map((fact) => fact.cliSessionId)).toEqual(['t1', 't2']);
    expect(reads.claudeTerminal.skipped).toEqual([{ count: 1, reason: 'truncated' }]);
  });
});

describe('bounded cuts keep the newest', () => {
  test('more sub-agents than the bound keep the one written now, whatever the listing order', async () => {
    // The live agent takes each name in turn: in any listing order, at most one turn lists it first.
    const names = ['alpha', 'bravo', 'charlie'];
    for (const live of names) {
      const builder = await newHome();
      await builder.transcript('busy', [userLine('Main session')], NOW - 30 * MINUTE);
      for (const [index, name] of names.entries()) {
        await builder.subAgent('busy', {
          agentType: 'Explore',
          description: name === live ? 'Live one' : `Old ${name}`,
          name,
          writtenAt: name === live ? NOW - 10_000 : NOW - (60 + index) * MINUTE,
        });
      }
      const reads = await read(builder, { maxSubAgentFiles: 1 });
      const [fact] = factsOf(reads.claudeTerminal);
      expect(fact?.transcript.latestSubAgentWrittenAt, live).toBe(NOW - 10_000);
      expect(fact?.transcript.recentSubAgents.map((agent) => agent.description)).toEqual(['Live one']);
      expect(reads.claudeTerminal).toMatchObject({ skipped: [{ count: 2, reason: 'truncated' }] });
    }
  });

  test('more transcripts than the bound keep the most recently written', async () => {
    const builder = await newHome();
    for (const index of [1, 2, 3, 4, 5]) {
      await builder.transcript(`old-${index}`, [userLine(`Old ${index}`)], NOW - (10 + index) * MINUTE);
    }
    await builder.transcript('newest', [userLine('Newest')], NOW - MINUTE);
    const reads = await read(builder, { maxTranscriptFiles: 1 });
    expect(factsOf(reads.claudeTerminal).map((fact) => fact.cliSessionId)).toEqual(['newest']);
  });

  test('more project directories than the bound keep the most recently modified', async () => {
    const builder = await newHome();
    for (const index of [1, 2, 3, 4]) {
      const slug = `-old-project-${index}`;
      await builder.transcript(`old-${index}`, [userLine(`Old ${index}`)], NOW - (10 + index) * MINUTE, slug);
      await builder.projectDirectoryTime(slug, NOW - (10 + index) * MINUTE);
    }
    await builder.transcript('fresh', [userLine('Fresh')], NOW - MINUTE, '-a-fresh-project');
    await builder.projectDirectoryTime('-a-fresh-project', NOW - MINUTE);
    const reads = await read(builder, { maxProjectDirectories: 1 });
    expect(factsOf(reads.claudeTerminal).map((fact) => fact.cliSessionId)).toEqual(['fresh']);
  });
});

describe('registry files the normalizer does not accept', () => {
  test('a parsed but rejected registry file still claims its CLI sessions from the terminal list', async () => {
    const builder = await newHome();
    await builder.rawRegistryFile(
      'local_future-format.json',
      JSON.stringify({ cliSessionId: 'claimed', lastAssistantCliSessionId: 'claimed-too', shape: 'v99' }),
    );
    await builder.transcript('claimed', [userLine('Desktop session')], NOW - MINUTE);
    await builder.transcript('claimed-too', [userLine('Desktop session, resumed')], NOW - MINUTE);
    await builder.transcript('terminal', [userLine('Terminal session')], NOW - 2 * MINUTE);
    const reads = await read(builder);
    expect(reads.claudeDesktop).toMatchObject({ skipped: [{ count: 1, reason: 'rejected-format' }] });
    expect(factsOf(reads.claudeTerminal).map((fact) => fact.cliSessionId)).toEqual(['terminal']);
  });

  test('a registry file whose JSON cannot be read leaves its transcript shown as a terminal session', async () => {
    const builder = await newHome();
    await builder.rawRegistryFile('local_cut.json', '{ "cliSessionId": "orphaned", "title": ');
    await builder.transcript('orphaned', [userLine('Desktop session, unclaimed')], NOW - MINUTE);
    const reads = await read(builder);
    expect(reads.claudeDesktop).toMatchObject({ skipped: [{ count: 1, reason: 'invalid-json' }] });
    expect(factsOf(reads.claudeTerminal).map((fact) => fact.cliSessionId)).toEqual(['orphaned']);
  });
});

describe('the CLI session a Desktop session resumes', () => {
  test('without any transcript it is the registry’s latest CLI session', async () => {
    const builder = await newHome();
    await builder.registry({
      cliSessionId: 'cli-first',
      lastActivityAt: NOW - 30 * MINUTE,
      lastAssistantCliSessionId: 'cli-latest',
      sessionId: 'one',
      title: 'No transcript',
    });
    const [fact] = factsOf((await read(builder)).claudeDesktop);
    expect(fact).toMatchObject({ cliSessionId: 'cli-latest', transcript: null });
  });

  test('with transcripts it is the one written last', async () => {
    const builder = await newHome();
    await builder.registry({
      cliSessionId: 'cli-first',
      lastActivityAt: NOW - 30 * MINUTE,
      lastAssistantCliSessionId: 'cli-latest',
      sessionId: 'one',
      title: 'Two transcripts',
    });
    await builder.transcript('cli-first', [userLine('first')], NOW - 5 * MINUTE);
    await builder.transcript('cli-latest', [userLine('latest')], NOW - 50 * MINUTE);
    const [fact] = factsOf((await read(builder)).claudeDesktop);
    expect(fact?.cliSessionId).toBe('cli-first');
  });

  test('with transcripts written at the same time it is the registry’s latest CLI session', async () => {
    const builder = await newHome();
    await builder.registry({
      cliSessionId: 'cli-first',
      lastActivityAt: NOW - 30 * MINUTE,
      lastAssistantCliSessionId: 'cli-latest',
      sessionId: 'one',
      title: 'Rewritten together',
    });
    await builder.transcript('cli-first', [userLine('first')], NOW - 5 * MINUTE);
    await builder.transcript('cli-latest', [userLine('latest')], NOW - 5 * MINUTE);
    const [fact] = factsOf((await read(builder)).claudeDesktop);
    expect(fact?.cliSessionId).toBe('cli-latest');
  });
});

describe('files whose modification time was rewritten', () => {
  const DAY = 24 * 60 * MINUTE;

  test('a transcript modified a minute ago is dated by its last record, nine days old', async () => {
    const builder = await newHome();
    await builder.registry({ cliSessionId: 'touched', lastActivityAt: NOW - 9 * DAY, sessionId: 'one', title: 'Old' });
    await builder.transcript('touched', [userLine('Old work'), datedLine(NOW - 9 * DAY)], NOW - MINUTE);
    await builder.transcript('terminal', [userLine('Terminal work'), datedLine(NOW - 2 * DAY)], NOW - MINUTE);

    const reads = await read(builder);
    expect(factsOf(reads.claudeDesktop).map((fact) => fact.transcript?.writtenAt)).toEqual([NOW - 9 * DAY]);
    expect(factsOf(reads.claudeTerminal).map((fact) => fact.transcript.writtenAt)).toEqual([NOW - 2 * DAY]);
  });

  test('a sub-agent file modified now whose last record is two days old is not a recent sub-agent', async () => {
    const builder = await newHome();
    await builder.transcript('busy', [userLine('Main session'), datedLine(NOW - 30 * MINUTE)], NOW - 30 * MINUTE);
    const agent = { agentType: 'Explore', writtenAt: NOW - 10_000 };
    await builder.subAgent('busy', { ...agent, description: 'Touched', lastRecordAt: NOW - 2 * DAY, name: 'old' });
    await builder.subAgent('busy', { ...agent, description: 'Live', lastRecordAt: NOW - 20_000, name: 'live' });

    const [fact] = factsOf((await read(builder)).claudeTerminal);
    expect(fact?.transcript).toEqual({
      latestSubAgentWrittenAt: NOW - 20_000,
      recentSubAgents: [{ agentType: 'Explore', description: 'Live', writtenAt: NOW - 20_000 }],
      writtenAt: NOW - 30 * MINUTE,
    });
  });

  test('more sub-agents modified now than the bound are cut, and the cut is counted', async () => {
    const builder = await newHome();
    await builder.transcript('busy', [userLine('Main session')], NOW - 30 * MINUTE);
    for (const name of ['a', 'b', 'c']) {
      await builder.subAgent('busy', { agentType: 'Explore', description: name, name, writtenAt: NOW - 10_000 });
    }
    const reads = await read(builder, { maxRecentSubAgents: 2 });
    expect(factsOf(reads.claudeTerminal)[0]?.transcript.recentSubAgents).toHaveLength(2);
    expect(reads.claudeTerminal).toMatchObject({ skipped: [{ count: 1, reason: 'truncated' }] });
  });

  test('a bounded tail that starts inside a multi-byte character still reads the last record', async () => {
    // Each `é` is two bytes: of two consecutive tail sizes, one starts in the middle of a character.
    for (const transcriptTailBytes of [200, 201]) {
      const builder = await newHome();
      const lines = [userLine('Accents'), datedLine(NOW - 3 * DAY, 'é'.repeat(400)), datedLine(NOW - DAY)];
      await builder.transcript('accents', lines, NOW - MINUTE);
      const reads = await read(builder, { transcriptTailBytes });
      expect(factsOf(reads.claudeTerminal)[0]?.transcript.writtenAt, String(transcriptTailBytes)).toBe(NOW - DAY);
      expect(reads.claudeTerminal).toMatchObject({ skipped: [] });
    }
  });
});

describe('readWorkJournalSourcesAt', () => {
  test('reads a home directory through its own hardened storage', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'work-journal-at-'));
    try {
      const reads = await readWorkJournalSourcesAt(home, { now: Date.parse('2026-12-11T12:00:00.000Z') });
      expect(reads.claudeDesktop).toEqual({ facts: [], outcome: 'read', skipped: [] });
      expect(reads.codex.outcome).toBe('not-read');
    } finally {
      await rm(home, { force: true, recursive: true });
    }
  });

  test('an aborted signal rejects instead of answering', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(readWorkJournalSourcesAt('/nonexistent', { now: 0, signal: controller.signal })).rejects.toThrow();
  });
});
