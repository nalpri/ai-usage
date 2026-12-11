import { rmSync } from 'node:fs';
import { mkdir, mkdtemp, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

/**
 * The e2e home of `work.journal`: a disposable harness home written once per process under the
 * system temporary directory, read by the production reader exactly as live mode reads the
 * operator's home. The e2e dev server runs with the operator's real `HOME`, so it never reads that
 * one: this fixture is its only Journal source. The live files are re-stamped at every read, so
 * "written N s ago" stays inside the Now window however long the suite has been running.
 */

export const WORK_JOURNAL_E2E_LIVE_TITLE = 'Fixture journal: port the reader';
export const WORK_JOURNAL_E2E_LIVE_ACTION = 'Approve the fixture merge';
export const WORK_JOURNAL_E2E_SUB_AGENT = 'Fixture sub-agent: write the tests';
export const WORK_JOURNAL_E2E_EARLIER_TITLE = 'Fixture journal: earlier review';
export const WORK_JOURNAL_E2E_EARLIER_DETAIL = 'Fixture review finished; nothing pending.';
export const WORK_JOURNAL_E2E_TERMINAL_PROMPT = 'Fixture terminal: rebuild the flake';
export const WORK_JOURNAL_E2E_PULL_REQUEST = 4242;

const LIVE_SESSION_ID = 'fixture-live';
const LIVE_CLI_ID = 'fixture-live-cli';
const EARLIER_CLI_ID = 'fixture-earlier-cli';
const MINUTE = 60_000;

interface FixtureHome {
  readonly home: string;
  /** Files whose modification time is set relative to each read, with their age. */
  readonly relative: readonly { readonly ageMs: number; readonly file: string }[];
}

const write = async (file: string, content: string): Promise<string> => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
};

const registryDocument = (fields: Record<string, unknown>) =>
  JSON.stringify({
    createdAt: Date.now() - 120 * MINUTE,
    isArchived: false,
    lastActivityAt: Date.now(),
    ...fields,
  });

const seed = async (): Promise<FixtureHome> => {
  const home = await mkdtemp(path.join(tmpdir(), 'ai-usage-journal-e2e-'));
  process.once('exit', () => rmSync(home, { force: true, recursive: true }));
  const repository = path.join(home, 'work', 'ai-usage');
  const registry = path.join(home, '.config', 'Claude', 'claude-code-sessions', 'account', 'org');
  const projects = path.join(home, '.claude', 'projects', '-work-ai-usage');
  await write(
    path.join(registry, `local_${LIVE_SESSION_ID}.json`),
    registryDocument({
      cliSessionId: LIVE_CLI_ID,
      cwd: path.join(repository, '.claude', 'worktrees', 'journal'),
      gitAnchors: [{ commonDir: path.join(repository, '.git') }],
      postTurnSummary: {
        needs_action: WORK_JOURNAL_E2E_LIVE_ACTION,
        status_category: 'review_ready',
        status_detail: 'Fixture reader ready.',
      },
      prs: [
        {
          host: 'github.com',
          prNumber: WORK_JOURNAL_E2E_PULL_REQUEST,
          repo: 'fixture/ai-usage',
          state: 'OPEN',
          url: `https://github.com/fixture/ai-usage/pull/${WORK_JOURNAL_E2E_PULL_REQUEST}`,
        },
        { host: 'github.com', prNumber: 4100, repo: 'fixture/ai-usage', state: 'MERGED', url: null },
      ],
      sessionId: LIVE_SESSION_ID,
      title: WORK_JOURNAL_E2E_LIVE_TITLE,
    }),
  );
  await write(
    path.join(registry, 'local_fixture-earlier.json'),
    registryDocument({
      cliSessionId: EARLIER_CLI_ID,
      cwd: path.join(home, 'work', 'nixos'),
      postTurnSummary: {
        needs_action: '',
        status_category: 'completed',
        status_detail: WORK_JOURNAL_E2E_EARLIER_DETAIL,
      },
      sessionId: 'fixture-earlier',
      title: WORK_JOURNAL_E2E_EARLIER_TITLE,
    }),
  );
  const userLine = (text: string) => JSON.stringify({ cwd: repository, message: { content: text }, type: 'user' });
  const liveTranscript = await write(path.join(projects, `${LIVE_CLI_ID}.jsonl`), `${userLine('Port it')}\n`);
  const earlierTranscript = await write(path.join(projects, `${EARLIER_CLI_ID}.jsonl`), `${userLine('Review')}\n`);
  const subAgents = path.join(projects, LIVE_CLI_ID, 'subagents');
  const subAgent = await write(path.join(subAgents, 'agent-fixture.jsonl'), '{}\n');
  await write(
    path.join(subAgents, 'agent-fixture.meta.json'),
    JSON.stringify({ agentType: 'implementer', description: WORK_JOURNAL_E2E_SUB_AGENT }),
  );
  const terminal = await write(
    path.join(projects, 'fixture-terminal.jsonl'),
    `${userLine(WORK_JOURNAL_E2E_TERMINAL_PROMPT)}\n`,
  );
  const worker = await write(
    path.join(projects, 'fixture-worker.jsonl'),
    `${userLine('You are a fixture worker launched by another session.')}\n`,
  );
  return {
    home,
    relative: [
      { ageMs: 40_000, file: liveTranscript },
      { ageMs: 20_000, file: subAgent },
      { ageMs: 5 * MINUTE, file: terminal },
      { ageMs: 6 * MINUTE, file: worker },
      { ageMs: 26 * 60 * MINUTE, file: earlierTranscript },
    ],
  };
};

/**
 * One shared seeding per process: concurrent and later reads wait on the same one. A seeding that
 * failed is forgotten, so the next read seeds again instead of failing for the life of the process.
 */
export const seedOnce = <Value>(load: () => Promise<Value>): (() => Promise<Value>) => {
  let pending: Promise<Value> | null = null;
  return () => {
    pending ??= load().catch((error: unknown) => {
      pending = null;
      throw error;
    });
    return pending;
  };
};

const fixtureHome = seedOnce(seed);

/** The fixture home, created on first use, with its files dated against `now`. */
export const e2eWorkJournalHome = async (now: number): Promise<string> => {
  const seeded = await fixtureHome();
  await Promise.all(
    seeded.relative.map(({ ageMs, file }) => {
      const seconds = (now - ageMs) / 1000;
      return utimes(file, seconds, seconds);
    }),
  );
  return seeded.home;
};
