import { Database } from 'bun:sqlite';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { calculateAnalytics } from '@ai-usage/report-core/analytics';
import { createUsageMergeBundle } from '@ai-usage/report-core/merge-bundle';
import { serializeUsageRow } from '@ai-usage/report-core/report-data';
import {
  compactSessionVcsBranchObservations,
  normalizeSessionVcsRepository,
  type SessionVcsContext,
} from '@ai-usage/report-core/session-vcs';
import type { UsageRow, UsageRowSource, UsageRowWithOptionalSource } from '@ai-usage/report-core/types';
import { importLocalRows, publishServedReportRevision, updateUsageMachineLabel } from '@ai-usage/usage-store/testing';
import { runPromise } from 'effect/Effect';

const MINUTE_MS = 60 * 1000;
const HOUR = 60;
const DAY = 24 * HOUR;
export const LOCAL_MACHINE = { id: 'machine-one', label: 'Machine one' };
const OTHER_MACHINE = { id: 'machine-two', label: 'Machine two' };

/** More than the one page of a campaign that a browser asks for at first. */
export const STEPS = 160;
/** With the ones above and the ones that have a name, there are 5,000 Sessions. */
const ROUTINES = 4832;
/** One each hour, and none in the last three months, so only a long period has them. */
const FIRST_ROUTINE = 95 * DAY;
export const ROUTINE_CAMPAIGNS = ROUTINES;
export const NAMED_CAMPAIGNS = 4;

interface SessionOf {
  /** Before the report, in minutes, as every time here. */
  readonly begun: number;
  /** Of `example/atlas` on GitHub, one after the other. */
  readonly branches?: readonly string[];
  readonly harness: 'Claude Code' | 'Codex' | 'OpenCode';
  /** The one that a collector writes, when a history is to be found by it. */
  readonly harnessKey?: string;
  readonly id: string;
  readonly lasted?: number;
  readonly machine?: typeof LOCAL_MACHINE;
  readonly model: string;
  readonly name: string;
  readonly parent?: string;
  readonly project: string;
  /** The first Session of its campaign, when it is another one. */
  readonly root?: string;
  readonly tokens: number;
}

const HARNESS_KEYS = { 'Claude Code': 'claude-code', Codex: 'codex', OpenCode: 'opencode' } as const;
const PROVIDERS = { 'Claude Code': 'Anthropic', Codex: 'Codex API', OpenCode: 'Moonshot (OC)' } as const;

/** Claude Code writes the branches down. The repository is the one of the directory that the Session was in. */
const onBranches = (names: readonly string[]): SessionVcsContext => {
  const repository = normalizeSessionVcsRepository('git@github.com:example/atlas.git', 'local-derived');
  const { partial, spans } = compactSessionVcsBranchObservations(
    names.map((name) => ({ name, observedAt: null })),
    'harness-recorded',
    repository,
  );
  return { branches: spans, headCommit: null, partial, pullRequests: [], repository };
};

const sessionOf = (now: Date, session: SessionOf, change: Partial<UsageRow> = {}): UsageRowWithOptionalSource => {
  const { begun, harness, id, lasted = 30, machine = LOCAL_MACHINE, model, name, parent, project, tokens } = session;
  const at = (minutesAgo: number): Date => new Date(now.getTime() - minutesAgo * MINUTE_MS);
  const source: UsageRowSource = {
    harnessKey: session.harnessKey ?? HARNESS_KEYS[harness],
    machineId: machine.id,
    machineLabel: machine.label,
    ...(parent === undefined ? {} : { parentSourceSessionId: parent }),
    rootSourceSessionId: session.root ?? id,
    sourceSessionId: id,
    ...(session.branches === undefined ? {} : { vcs: onBranches(session.branches) }),
  };
  return {
    calls: 4,
    costActual: null,
    costApprox: tokens / 100_000,
    costKnown: true,
    date: at(begun),
    durationMs: lasted * MINUTE_MS,
    endDate: at(begun - lasted),
    harness,
    linesAdded: 12,
    linesDeleted: 3,
    model,
    name,
    project,
    provider: PROVIDERS[harness],
    source,
    tokCr: 0,
    tokCw: 0,
    tokIn: tokens - 1000,
    tokOut: 1000,
    tools: 6,
    turns: 2,
    ...change,
  };
};

/**
 * What a report made at `now` holds: a campaign of four Sessions on three levels with an automated review, one of two on
 * another machine, one whose counters are partial, one of many Sessions that is older than the period a page starts with,
 * and thousands that are much older, one alone in each campaign.
 */
export const staticSessions = (now: Date): readonly UsageRowWithOptionalSource[] => {
  const parser = { harness: 'Codex', model: 'gpt-5.4', project: 'atlas' } as const;
  const release = {
    harness: 'Claude Code',
    machine: OTHER_MACHINE,
    model: 'claude-opus-4-6',
    project: 'beacon',
  } as const;
  return [
    sessionOf(now, {
      ...parser,
      begun: 5 * HOUR,
      id: 'parser',
      lasted: 120,
      name: 'Rebuild the parser',
      tokens: 40_000,
    }),
    sessionOf(
      now,
      { ...parser, begun: 290, id: 'lexer', name: 'Write the lexer', parent: 'parser', root: 'parser', tokens: 20_000 },
      { origin: 'subagent', subagent: true },
    ),
    sessionOf(
      now,
      {
        ...parser,
        begun: 280,
        id: 'grammar',
        name: 'Write the grammar',
        parent: 'lexer',
        root: 'parser',
        tokens: 10_000,
      },
      { origin: 'subagent', subagent: true },
    ),
    sessionOf(
      now,
      { ...parser, begun: 250, id: 'review', name: 'Judge the change', parent: 'parser', root: 'parser', tokens: 5000 },
      { origin: 'classifier' },
    ),
    sessionOf(now, { ...release, begun: 3 * DAY, id: 'release', name: 'Plan the release', tokens: 60_000 }),
    sessionOf(
      now,
      {
        ...release,
        begun: 3 * DAY - 10,
        id: 'notes',
        name: 'Check the notes',
        parent: 'release',
        root: 'release',
        tokens: 30_000,
      },
      { origin: 'subagent', subagent: true },
    ),
    sessionOf(
      now,
      {
        begun: 12 * DAY,
        harness: 'OpenCode',
        id: 'logs',
        // The list dates it by its beginning and the activity by its end: one day at every hour of the day.
        lasted: 0,
        model: 'kimi-k2',
        name: 'Read the logs',
        project: 'atlas',
        tokens: 8000,
      },
      { partial: true },
    ),
    sessionOf(now, {
      ...parser,
      begun: 45 * DAY,
      id: 'migration',
      name: 'Move the store',
      project: 'cellar',
      tokens: 7000,
    }),
    ...Array.from({ length: STEPS }, (_, index) =>
      sessionOf(
        now,
        {
          ...parser,
          begun: 45 * DAY - (index + 1) * 10,
          id: `step-${index + 1}`,
          lasted: 5,
          name: `Step ${index + 1}`,
          parent: 'migration',
          project: 'cellar',
          root: 'migration',
          tokens: 3000,
        },
        { origin: 'subagent', subagent: true },
      ),
    ),
    ...Array.from({ length: ROUTINES }, (_, index) =>
      sessionOf(now, {
        begun: FIRST_ROUTINE + index * HOUR,
        harness: 'Codex',
        id: `routine-${index}`,
        model: 'gpt-5.4',
        name: `Routine ${String(index + 1).padStart(4, '0')}`,
        project: 'routine',
        tokens: 2000,
      }),
    ),
  ];
};

/** A campaign of two Sessions, each on a branch of its own at its end, and a Session of another machine. */
export const sessionsOnBranches = (now: Date): readonly UsageRowWithOptionalSource[] => {
  const about = { harness: 'Claude Code', model: 'claude-opus-4-6', project: 'atlas' } as const;
  return [
    sessionOf(now, {
      ...about,
      begun: 5 * HOUR,
      branches: ['main', 'parser'],
      id: 'parser',
      name: 'Rebuild the parser',
      tokens: 40_000,
    }),
    sessionOf(
      now,
      {
        ...about,
        begun: 290,
        branches: ['lexer'],
        id: 'lexer',
        name: 'Write the lexer',
        parent: 'parser',
        root: 'parser',
        tokens: 20_000,
      },
      { origin: 'subagent', subagent: true },
    ),
    sessionOf(now, {
      ...about,
      begun: 3 * DAY,
      branches: ['release'],
      id: 'release',
      machine: OTHER_MACHINE,
      name: 'Plan the release',
      tokens: 60_000,
    }),
  ];
};

/** A Session of Codex, and one of Claude Code with the agent that it launched. The histories of all three can be written. */
export const sessionsWithHistories = (now: Date): readonly UsageRowWithOptionalSource[] => {
  const release = {
    harness: 'Claude Code',
    harnessKey: 'claude',
    model: 'claude-opus-4-6',
    project: 'beacon',
  } as const;
  return [
    sessionOf(
      now,
      {
        begun: 5 * HOUR,
        harness: 'Codex',
        id: 'parser',
        lasted: 8,
        model: 'gpt-5.4',
        name: 'Rebuild the parser',
        project: 'atlas',
        tokens: 4000,
      },
      // Codex does not write down how many there were.
      { calls: 1 },
    ),
    sessionOf(now, { ...release, begun: 3 * HOUR, id: 'release', lasted: 8, name: 'Plan the release', tokens: 4000 }),
    sessionOf(
      now,
      {
        ...release,
        begun: 170,
        id: 'agent-notes',
        lasted: 1,
        name: 'Check the notes',
        parent: 'release',
        root: 'release',
        tokens: 2000,
      },
      { origin: 'subagent', subagent: true },
    ),
  ];
};

/** Makes the store when it is not there. */
export const createStore = async (dbPath: string, now: Date): Promise<void> => {
  await mkdir(path.dirname(dbPath), { mode: 0o700, recursive: true });
  await runPromise(updateUsageMachineLabel({ dbPath, machine: LOCAL_MACHINE, updatedAt: now }));
};

/** Gives the store a version that no application of today reads. */
export const upgradeStore = (dbPath: string): void => {
  const store = new Database(dbPath);
  store.run('PRAGMA user_version = 1000');
  store.close(true);
};

/** Stores Sessions as a collector does. The engine makes its report of them. */
export const storeSessions = async (
  dbPath: string,
  now: Date,
  sessions: readonly UsageRowWithOptionalSource[],
): Promise<void> => {
  await createStore(dbPath, now);
  await runPromise(importLocalRows({ dbPath, importedAt: now, machine: LOCAL_MACHINE, rows: [...sessions] }));
};

/** The file that another machine gives of two Sessions. */
export const fileOfAnotherMachine = (now: Date): Buffer => {
  const about = {
    harness: 'Claude Code',
    machine: OTHER_MACHINE,
    model: 'claude-opus-4-6',
    project: 'beacon',
  } as const;
  const rows = [
    sessionOf(now, { ...about, begun: 3 * HOUR, id: 'notes', name: 'Write the release notes', tokens: 30_000 }),
    sessionOf(now, { ...about, begun: 2 * HOUR, id: 'tag', name: 'Tag the release', tokens: 10_000 }),
  ];
  return Buffer.from(JSON.stringify(createUsageMergeBundle({ generatedAt: now, machine: OTHER_MACHINE, rows })));
};

interface Publication {
  readonly dbPath: string;
  /** Once another revision is current, this one is read until then. */
  readonly expiresAt?: Date;
  readonly now: Date;
  readonly revision: string;
  readonly sessions: readonly UsageRowWithOptionalSource[];
}

/** Publishes a report as the engine does, into the store that is there or a new one. */
export const publishReport = async ({ dbPath, expiresAt, now, revision, sessions }: Publication): Promise<void> => {
  await createStore(dbPath, now);
  const rows = sessions.map(serializeUsageRow);
  await runPromise(
    publishServedReportRevision({
      assemble: () => ({
        // Another revision has another one, or it would only be the same report again.
        configFingerprint: new Bun.CryptoHasher('sha256').update(revision).digest('hex'),
        generatedAt: now.toISOString(),
        projectAliases: [],
        projectGroupConfigs: [],
        rows,
        sourceAuthorities: rows.map((row) =>
          row.source?.machineId === LOCAL_MACHINE.id ? 'local-observed' : 'portable-opaque',
        ),
        support: {
          analytics: {
            ...calculateAnalytics([...sessions], now.getTime()),
            byHarness: [],
            byModel: [],
            byProvider: [],
          },
          filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
          generatedAt: now.toISOString(),
          omittedRows: 0,
          timeZone: 'Europe/Paris',
        },
      }),
      dbPath,
      ...(expiresAt === undefined ? {} : { expiresAt: expiresAt.getTime() }),
      now: now.getTime(),
      revision,
    }),
  );
};
