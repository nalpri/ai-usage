import { describe, expect, test } from 'bun:test';
import { canonicalInstantFromDate } from './canonical-instant';
import {
  assembleWorkJournal,
  isWorkJournalWorker,
  isWrittenNow,
  summarizeWorkJournalPullRequests,
  unreadWorkJournalSources,
  WORK_JOURNAL_NOW_WINDOW_MS,
  type WorkJournalDesktopFact,
  type WorkJournalSourceReads,
  type WorkJournalTerminalFact,
  type WorkJournalTranscriptFact,
  workJournalCustomTitle,
  workJournalDesktopLiveness,
  workJournalLastRecordAt,
  workJournalLastWrite,
  workJournalProjectName,
  workJournalRegistryCliSessionIds,
  workJournalResume,
  workJournalStatus,
  workJournalSubAgentMeta,
  workJournalTranscriptHead,
  workJournalTranscriptWrittenAt,
} from './work-journal';

const NOW = Date.parse('2026-12-11T12:00:00.000Z');
const MINUTE = 60_000;
const DAY = 86_400_000;

const transcript = (overrides: Partial<WorkJournalTranscriptFact> = {}): WorkJournalTranscriptFact => ({
  latestSubAgentWrittenAt: null,
  recentSubAgents: [],
  writtenAt: NOW - 10 * MINUTE,
  ...overrides,
});

const desktop = (overrides: Partial<WorkJournalDesktopFact> = {}): WorkJournalDesktopFact => ({
  archived: false,
  cliSessionId: '11111111-2222-4333-8444-555555555555',
  commonDir: '/home/operator/src/ai-usage/.git',
  cwd: '/home/operator/src/ai-usage/.claude/worktrees/feature',
  desktopSessionId: 'local_one',
  lastTurnAt: null,
  needsAction: null,
  pullRequests: [],
  registryActivityAt: NOW - 30 * MINUTE,
  statusDetail: null,
  title: 'Port the journal',
  transcript: transcript(),
  ...overrides,
});

const terminal = (overrides: Partial<WorkJournalTerminalFact> = {}): WorkJournalTerminalFact => ({
  cliSessionId: '0123456789abcdef',
  customTitle: null,
  cwd: '/home/operator/src/nixos',
  firstPrompt: 'Rebuild the flake',
  transcript: transcript(),
  ...overrides,
});

const reads = (
  desktopFacts: readonly WorkJournalDesktopFact[],
  terminalFacts: readonly WorkJournalTerminalFact[] = [],
): WorkJournalSourceReads => ({
  claudeDesktop: { facts: desktopFacts, outcome: 'read', skipped: [] },
  claudeTerminal: { facts: terminalFacts, outcome: 'read', skipped: [] },
  codex: { message: 'Not read in this version.', outcome: 'not-read' },
  opencode: { message: 'Not read in this version.', outcome: 'not-read' },
});

describe('the Now window', () => {
  test('a transcript written just under three minutes ago is written now; at three minutes it is not', () => {
    const justInside = workJournalLastWrite(
      transcript({ writtenAt: NOW - WORK_JOURNAL_NOW_WINDOW_MS + 1 }),
      null,
      null,
    );
    const atBoundary = workJournalLastWrite(transcript({ writtenAt: NOW - WORK_JOURNAL_NOW_WINDOW_MS }), null, null);
    if (justInside === null || atBoundary === null) {
      throw new Error('A transcript always dates its session.');
    }
    expect(isWrittenNow(justInside, NOW)).toBe(true);
    expect(isWrittenNow(atBoundary, NOW)).toBe(false);
  });

  test('a sub-agent write dates the session and puts it in Now', () => {
    const lastWrite = workJournalLastWrite(
      transcript({ latestSubAgentWrittenAt: NOW - MINUTE, writtenAt: NOW - 20 * MINUTE }),
      null,
      null,
    );
    expect(lastWrite).toEqual({ at: NOW - MINUTE, fromFile: true, source: 'sub-agent transcript' });
  });

  test('a turn edge or the registry date a session without a transcript but never put it in Now', () => {
    const turn = workJournalLastWrite(null, NOW - 1000, NOW - 500);
    const registry = workJournalLastWrite(null, null, NOW - 500);
    expect(turn).toEqual({ at: NOW - 1000, fromFile: false, source: 'last turn' });
    expect(registry).toEqual({ at: NOW - 500, fromFile: false, source: 'app registry' });
    if (turn === null || registry === null) {
      throw new Error('Expected dates.');
    }
    expect(isWrittenNow(turn, NOW)).toBe(false);
    expect(isWrittenNow(registry, NOW)).toBe(false);
    expect(workJournalLastWrite(null, null, null)).toBeNull();
  });

  test('the registry activity never outranks the transcript, even when it is newer', () => {
    const [entry] = assembleWorkJournal(
      reads([desktop({ registryActivityAt: NOW - 1000, transcript: transcript({ writtenAt: NOW - 2 * DAY }) })]),
      NOW,
    ).entries;
    expect(entry?.lastWriteSource).toBe('transcript');
    expect(entry?.lastWriteAt).toBe(canonicalInstantFromDate(new Date(NOW - 2 * DAY)));
  });
});

describe('project names', () => {
  test('the parent of the git common directory names the project', () => {
    expect(workJournalProjectName('/anything', '/home/operator/src/ai-usage/.git')).toBe('ai-usage');
    expect(workJournalProjectName('/anything', '/home/operator/src/ai-usage/.git/')).toBe('ai-usage');
  });

  test('without a common directory, the path before a Claude worktree, else the directory itself', () => {
    expect(workJournalProjectName('/home/operator/src/nixos/.claude/worktrees/x', null)).toBe('nixos');
    expect(workJournalProjectName('/home/operator/src/pixdesignsystem', null)).toBe('pixdesignsystem');
    expect(workJournalProjectName('', null)).toBeNull();
    expect(workJournalProjectName('/', null)).toBeNull();
  });
});

describe('workers', () => {
  test('a first prompt opening with "You are " or a markdown H1, without a custom title, is a worker', () => {
    expect(isWorkJournalWorker(null, 'You are implementing one scoped change')).toBe(true);
    expect(isWorkJournalWorker(null, '# Implementer')).toBe(true);
  });

  test('ordinary operator prompts are never taken for briefs', () => {
    for (const [brief, prompt] of [
      ['# Read the plan', 'Read the failing test and fix it'],
      ['You are a worker. Task: port it', 'Task: port the reader'],
      ['# Context', 'Context: the CI is red'],
      ['You are a reviewer', '**Urgent** fix the build'],
      ['# Untitled brief', '(untitled) session notes'],
      ['# Heading brief', '## A second-level heading'],
    ] as const) {
      expect(isWorkJournalWorker(null, brief), brief).toBe(true);
      expect(isWorkJournalWorker(null, prompt), prompt).toBe(false);
    }
  });

  test('a titled session, a plain prompt or no prompt is the operator’s', () => {
    expect(isWorkJournalWorker('My title', 'You are a reviewer')).toBe(false);
    expect(isWorkJournalWorker(null, 'Fix the flaky test')).toBe(false);
    expect(isWorkJournalWorker(null, null)).toBe(false);
  });

  test('workers are kept apart from the operator’s sessions and counted', () => {
    const journal = assembleWorkJournal(
      reads([desktop()], [terminal({ cliSessionId: 'worker-1', firstPrompt: 'You are a worker' }), terminal()]),
      NOW,
    );
    expect(journal.entries.map((entry) => entry.id)).toEqual([
      'claude-desktop:local_one',
      'claude-terminal:0123456789abcdef',
    ]);
    expect(journal.workers.map((entry) => entry.id)).toEqual(['claude-terminal:worker-1']);
  });
});

describe('pull requests and status', () => {
  test('open ones are listed with their link, merged and other ones counted', () => {
    expect(
      summarizeWorkJournalPullRequests([
        { number: 12, state: 'OPEN', url: 'https://github.com/o/r/pull/12' },
        { number: 9, state: 'merged', url: 'https://github.com/o/r/pull/9' },
        { number: 8, state: 'MERGED', url: null },
        { number: 7, state: 'CLOSED', url: null },
        { number: 13, state: 'OPEN', url: 'javascript:alert(1)' },
      ]),
    ).toEqual({
      merged: [
        { number: 9, url: 'https://github.com/o/r/pull/9' },
        { number: 8, url: null },
      ],
      open: [
        { number: 12, url: 'https://github.com/o/r/pull/12' },
        { number: 13, url: null },
      ],
      other: 1,
    });
  });

  test('a pending action wins over the status detail; blank text says nothing', () => {
    expect(workJournalStatus('Review the PR', 'Done')).toEqual({ kind: 'your-move', text: 'Review the PR' });
    expect(workJournalStatus('  ', 'Done')).toEqual({ kind: 'detail', text: 'Done' });
    expect(workJournalStatus(null, ' ')).toBeNull();
  });
});

describe('assembly', () => {
  test('archived sessions and sessions older than the window are left out', () => {
    const journal = assembleWorkJournal(
      reads([
        desktop({ archived: true, desktopSessionId: 'archived' }),
        desktop({ desktopSessionId: 'old', transcript: transcript({ writtenAt: NOW - 15 * DAY }) }),
        desktop({ desktopSessionId: 'kept', transcript: transcript({ writtenAt: NOW - 13 * DAY }) }),
      ]),
      NOW,
    );
    expect(journal.entries.map((entry) => entry.id)).toEqual(['claude-desktop:kept']);
  });

  test('terminal sessions are kept for three days only', () => {
    const journal = assembleWorkJournal(
      reads(
        [],
        [
          terminal({ cliSessionId: 'recent', transcript: transcript({ writtenAt: NOW - 2 * DAY }) }),
          terminal({ cliSessionId: 'stale', transcript: transcript({ writtenAt: NOW - 4 * DAY }) }),
        ],
      ),
      NOW,
    );
    expect(journal.entries.map((entry) => entry.id)).toEqual(['claude-terminal:recent']);
  });

  test('entries are newest first and carry the sub-agents written inside the window', () => {
    const journal = assembleWorkJournal(
      reads([
        desktop({ desktopSessionId: 'older', transcript: transcript({ writtenAt: NOW - 2 * MINUTE }) }),
        desktop({
          desktopSessionId: 'newer',
          transcript: transcript({
            latestSubAgentWrittenAt: NOW - 30_000,
            recentSubAgents: [
              { agentType: 'implementer', description: 'Write the reader', writtenAt: NOW - 30_000 },
              { agentType: null, description: null, writtenAt: NOW - 4 * MINUTE },
            ],
            writtenAt: NOW - 20 * MINUTE,
          }),
        }),
      ]),
      NOW,
    );
    expect(journal.entries.map((entry) => [entry.id, entry.writtenNow])).toEqual([
      ['claude-desktop:newer', true],
      ['claude-desktop:older', true],
    ]);
    expect(journal.entries[0]?.subAgents).toEqual([
      {
        agentType: 'implementer',
        description: 'Write the reader',
        writtenAt: canonicalInstantFromDate(new Date(NOW - 30_000)),
      },
    ]);
  });

  test('a failed source keeps its failure and the other sources still answer', () => {
    const journal = assembleWorkJournal(
      {
        ...reads([], [terminal()]),
        claudeDesktop: { message: 'The Claude Desktop registry could not be listed.', outcome: 'failed' },
      },
      NOW,
    );
    expect(journal.entries).toHaveLength(1);
    expect(journal.sources).toEqual([
      {
        key: 'claude-desktop',
        label: 'Claude Desktop',
        message: 'The Claude Desktop registry could not be listed.',
        outcome: 'failed',
      },
      {
        filesRead: 1,
        key: 'claude-terminal',
        label: 'Claude terminal',
        outcome: 'read',
        sessions: 1,
        skipped: [],
        windowDays: 3,
      },
      { key: 'codex', label: 'Codex', message: 'Not read in this version.', outcome: 'not-read' },
      { key: 'opencode', label: 'OpenCode', message: 'Not read in this version.', outcome: 'not-read' },
    ]);
  });

  test('terminal titles fall back from the custom title to the first prompt to the session id', () => {
    const journal = assembleWorkJournal(
      reads(
        [],
        [
          terminal({
            cliSessionId: 'aaaaaaaa-1',
            customTitle: 'Named',
            transcript: transcript({ writtenAt: NOW - 1 }),
          }),
          terminal({ cliSessionId: 'bbbbbbbb-2', transcript: transcript({ writtenAt: NOW - 2 }) }),
          terminal({ cliSessionId: 'cccccccc-3', firstPrompt: null, transcript: transcript({ writtenAt: NOW - 3 }) }),
        ],
      ),
      NOW,
    );
    expect(journal.entries.map((entry) => entry.title)).toEqual(['Named', 'Rebuild the flake', 'claude cccccccc']);
  });

  test('a source counts the files it read apart from the sessions inside its window', () => {
    const journal = assembleWorkJournal(
      reads([
        desktop({ desktopSessionId: 'kept' }),
        desktop({ desktopSessionId: 'old', transcript: transcript({ writtenAt: NOW - 20 * DAY }) }),
        desktop({ archived: true, desktopSessionId: 'archived' }),
      ]),
      NOW,
    );
    expect(journal.sources[0]).toMatchObject({ filesRead: 3, sessions: 1, windowDays: 14 });
  });

  test('a registry time outside the Date range never takes the Journal down; that fact is counted', () => {
    const journal = assembleWorkJournal(
      reads([
        desktop({ desktopSessionId: 'broken', lastTurnAt: 1e16, registryActivityAt: 1e16, transcript: null }),
        desktop({ desktopSessionId: 'kept' }),
      ]),
      NOW,
    );
    expect(journal.entries.map((entry) => entry.id)).toEqual(['claude-desktop:kept']);
    expect(journal.sources[0]).toMatchObject({ skipped: [{ count: 1, reason: 'rejected-format' }] });
  });

  test('a registry time in the future beyond the clock-skew allowance is ignored, not trusted', () => {
    const inFuture = Date.parse('2030-01-01T00:00:00.000Z');
    const [pinned] = assembleWorkJournal(
      reads([desktop({ lastTurnAt: inFuture, registryActivityAt: NOW - DAY, transcript: null })]),
      NOW,
    ).entries;
    expect(pinned?.lastWriteSource).toBe('app registry');
    expect(pinned?.lastWriteAt).toBe(canonicalInstantFromDate(new Date(NOW - DAY)));
    const [skewed] = assembleWorkJournal(
      reads([desktop({ lastTurnAt: NOW + 30_000, registryActivityAt: NOW - DAY, transcript: null })]),
      NOW,
    ).entries;
    expect(skewed?.lastWriteSource).toBe('last turn');
  });

  test('a session id too long for the contract leaves its fact out and counts it', () => {
    const journal = assembleWorkJournal(
      reads([desktop({ desktopSessionId: 'x'.repeat(512) }), desktop({ desktopSessionId: 'kept' })]),
      NOW,
    );
    expect(journal.entries.map((entry) => entry.id)).toEqual(['claude-desktop:kept']);
    expect(journal.sources[0]).toMatchObject({ skipped: [{ count: 1, reason: 'rejected-format' }] });
  });

  test('registry files sharing a session id keep the most recently written one and count the other', () => {
    const journal = assembleWorkJournal(
      reads([
        desktop({ title: 'Older copy', transcript: transcript({ writtenAt: NOW - 3 * DAY }) }),
        desktop({ title: 'Newer copy', transcript: transcript({ writtenAt: NOW - DAY }) }),
      ]),
      NOW,
    );
    expect(journal.entries.map((entry) => entry.title)).toEqual(['Newer copy']);
    expect(journal.sources[0]).toMatchObject({
      filesRead: 2,
      sessions: 1,
      skipped: [{ count: 1, reason: 'duplicate-session' }],
    });
  });

  test('counted skips add to the reader’s own skips of the same reason', () => {
    const journal = assembleWorkJournal(
      {
        ...reads([desktop({ desktopSessionId: 'y'.repeat(600) })]),
        claudeDesktop: {
          facts: [desktop({ desktopSessionId: 'y'.repeat(600) })],
          outcome: 'read',
          skipped: [{ count: 2, reason: 'rejected-format' }],
        },
      },
      NOW,
    );
    expect(journal.sources[0]).toMatchObject({ skipped: [{ count: 3, reason: 'rejected-format' }] });
  });

  test('an unread journal names why each source was not read', () => {
    const journal = assembleWorkJournal(unreadWorkJournalSources('The demo reads no local history.'), NOW);
    expect(journal.entries).toEqual([]);
    expect(journal.sources.every((source) => source.outcome === 'not-read')).toBe(true);
  });
});

describe('raw harness files', () => {
  test('the registry liveness fields are narrowed, never trusted', () => {
    expect(
      workJournalDesktopLiveness({
        gitAnchors: [{ commonDir: '/r/.git' }],
        lastAssistantCliSessionId: 'cli-2',
        lastTurnEdgeAt: 1_700_000_000_000,
      }),
    ).toEqual({ commonDir: '/r/.git', lastAssistantCliSessionId: 'cli-2', lastTurnAt: 1_700_000_000_000 });
    expect(workJournalDesktopLiveness({ gitAnchors: 'x', lastTurnEdgeAt: 'nope' })).toEqual({
      commonDir: null,
      lastAssistantCliSessionId: null,
      lastTurnAt: null,
    });
    expect(workJournalDesktopLiveness(null).commonDir).toBeNull();
    expect(workJournalDesktopLiveness({ lastTurnEdgeAt: '2026-12-11T11:00:00.000Z' }).lastTurnAt).toBe(
      Date.parse('2026-12-11T11:00:00.000Z'),
    );
    expect(workJournalDesktopLiveness({ lastTurnEdgeAt: 1e16 }).lastTurnAt).toBeNull();
    expect(workJournalDesktopLiveness({ lastTurnEdgeAt: '+275760-09-14T00:00:00.000Z' }).lastTurnAt).toBeNull();
  });

  test('the CLI session ids of a registry file are read even when the rest of it is not understood', () => {
    expect(workJournalRegistryCliSessionIds({ cliSessionId: 'cli-1', lastAssistantCliSessionId: 'cli-2' })).toEqual([
      'cli-1',
      'cli-2',
    ]);
    expect(workJournalRegistryCliSessionIds({ cliSessionId: 3, lastAssistantCliSessionId: ' ' })).toEqual([]);
    expect(workJournalRegistryCliSessionIds({ cliSessionId: 'z'.repeat(513) })).toEqual([]);
    expect(workJournalRegistryCliSessionIds('nope')).toEqual([]);
  });

  test('sub-agent metadata and custom titles', () => {
    expect(workJournalSubAgentMeta({ agentType: 'Explore', description: 'Find the reader' })).toEqual({
      agentType: 'Explore',
      description: 'Find the reader',
    });
    expect(workJournalSubAgentMeta([1])).toEqual({ agentType: null, description: null });
    expect(workJournalCustomTitle({ customTitle: 'Mine' })).toBe('Mine');
    expect(workJournalCustomTitle({ customTitle: 3 })).toBeNull();
  });

  test('the transcript head skips meta, sidechain and wrapped prompts and strips reminders', () => {
    const lines = [
      JSON.stringify({ cwd: '/home/operator/src/ai-usage', type: 'system' }),
      JSON.stringify({ isMeta: true, message: { content: 'meta' }, type: 'user' }),
      JSON.stringify({ isSidechain: true, message: { content: 'side' }, type: 'user' }),
      JSON.stringify({ message: { content: '<command-name>/clear</command-name>' }, type: 'user' }),
      'not json',
      JSON.stringify({
        message: {
          content: [
            { text: '<system-reminder>ignore</system-reminder>  Fix   the', type: 'text' },
            { text: 'test', type: 'text' },
          ],
        },
        type: 'user',
      }),
    ];
    expect(workJournalTranscriptHead(lines.join('\n'), true)).toEqual({
      cwd: '/home/operator/src/ai-usage',
      firstPrompt: 'Fix the test',
      malformedLines: 1,
    });
  });

  test('a cut head drops its partial last line without counting it as malformed', () => {
    const head = `${JSON.stringify({ cwd: '/w', type: 'system' })}\n{"type":"user","message":{"content":"half`;
    expect(workJournalTranscriptHead(head, false)).toEqual({ cwd: '/w', firstPrompt: null, malformedLines: 0 });
  });
});

describe('the last dated record of a transcript tail', () => {
  const dated = (at: number): string => JSON.stringify({ timestamp: new Date(at).toISOString(), type: 'assistant' });

  test('the last record that carries a timestamp dates the tail, past undated records after it', () => {
    const tail = [dated(NOW - 2 * DAY), dated(NOW - DAY), JSON.stringify({ type: 'custom-title' }), ''].join('\n');
    expect(workJournalLastRecordAt(tail, true)).toBe(NOW - DAY);
  });

  test('a cut tail does not read its partial first line', () => {
    const undated = JSON.stringify({ type: 'summary' });
    expect(workJournalLastRecordAt(`${dated(NOW - MINUTE)}\n${undated}\n`, true)).toBe(NOW - MINUTE);
    expect(workJournalLastRecordAt(`${dated(NOW - MINUTE)}\n${undated}\n`, false)).toBeNull();
  });

  test('a last line still being written is passed over', () => {
    expect(workJournalLastRecordAt(`${dated(NOW - MINUTE)}\n{"timestamp":"2026-12-11T11:59`, true)).toBe(NOW - MINUTE);
  });

  test('a tail without a valid timestamp has no last record', () => {
    const tail = [JSON.stringify({ timestamp: 'not a time' }), JSON.stringify({ timestamp: 1e16 }), '[]'].join('\n');
    expect(workJournalLastRecordAt(tail, true)).toBeNull();
    expect(workJournalLastRecordAt('', true)).toBeNull();
  });
});

describe('when a transcript was last written', () => {
  test('a file modified long after its last record is dated by the record', () => {
    expect(workJournalTranscriptWrittenAt(NOW, NOW - 9 * DAY)).toBe(NOW - 9 * DAY);
  });

  test('without a dated record the file time stands', () => {
    expect(workJournalTranscriptWrittenAt(NOW - MINUTE, null)).toBe(NOW - MINUTE);
  });

  test('a record dated after the file itself is not believed, beyond a minute of clock skew', () => {
    expect(workJournalTranscriptWrittenAt(NOW - DAY, NOW)).toBe(NOW - DAY);
    expect(workJournalTranscriptWrittenAt(NOW - DAY, NOW - DAY + 30_000)).toBe(NOW - DAY + 30_000);
  });
});

describe('the command that resumes a session', () => {
  test('enters the directory, quoted, then resumes the CLI session', () => {
    expect(workJournalResume('abc-123', "/home/operator/it's here")).toEqual({
      cliSessionId: 'abc-123',
      command: "cd '/home/operator/it'\\''s here' && claude --resume abc-123",
      directory: "/home/operator/it's here",
    });
  });

  test('without a directory the command only resumes', () => {
    expect(workJournalResume('abc-123', null)).toEqual({
      cliSessionId: 'abc-123',
      command: 'claude --resume abc-123',
      directory: null,
    });
    expect(workJournalResume('abc-123', '  ')).toEqual({
      cliSessionId: 'abc-123',
      command: 'claude --resume abc-123',
      directory: null,
    });
  });

  test('a directory with a backslash or a control character is not entered: fish and POSIX shells read it differently', () => {
    const plain = { cliSessionId: 'abc-123', command: 'claude --resume abc-123', directory: null };
    for (const directory of ['/tmp/a\\', "/tmp/a\\'; touch /tmp/x; #", '/tmp/a\\\\b', '/tmp/a\nb', '/tmp/a\u0007b']) {
      expect(workJournalResume('abc-123', directory), JSON.stringify(directory)).toEqual(plain);
    }
  });

  test('the directory is used as recorded, spaces included', () => {
    expect(workJournalResume('abc-123', '/tmp/proj ')).toEqual({
      cliSessionId: 'abc-123',
      command: "cd '/tmp/proj ' && claude --resume abc-123",
      directory: '/tmp/proj ',
    });
  });

  test('an id that is not a plain identifier gives no command', () => {
    for (const id of [null, '', 'a b', '$(reboot)', "x'y", '-rf', 'a'.repeat(129)]) {
      expect(workJournalResume(id, '/home/operator'), String(id)).toBeNull();
    }
  });

  test('a directory beyond the bound is left out, not cut', () => {
    expect(workJournalResume('abc-123', `/${'d'.repeat(3000)}`)).toEqual({
      cliSessionId: 'abc-123',
      command: 'claude --resume abc-123',
      directory: null,
    });
  });

  test('a Desktop entry resumes its CLI session in its working directory, a terminal entry its own', () => {
    const journal = assembleWorkJournal(
      reads(
        [desktop({ cliSessionId: 'cli-desktop', cwd: '/home/operator/src/ai-usage' })],
        [terminal({ cliSessionId: 'cli-terminal', customTitle: 'Mine', cwd: null })],
      ),
      NOW,
    );
    expect(journal.entries.map((entry) => entry.resume)).toEqual([
      {
        cliSessionId: 'cli-desktop',
        command: "cd '/home/operator/src/ai-usage' && claude --resume cli-desktop",
        directory: '/home/operator/src/ai-usage',
      },
      { cliSessionId: 'cli-terminal', command: 'claude --resume cli-terminal', directory: null },
    ]);
  });

  test('a Desktop session whose CLI session is unknown has no resume command', () => {
    const journal = assembleWorkJournal(reads([desktop({ cliSessionId: null })], []), NOW);
    expect(journal.entries[0]?.resume).toBeNull();
  });
});
