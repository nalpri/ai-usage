import path from 'node:path';
import type { JsonValue } from '../digest';
import type { Row } from './projections';
import { MACHINE } from './synthetic';

/** The writers of the reference that make the stores of Work, by the file that holds each. */
export const WRITERS = {
  applyWorkThreadCommand: 'work-thread-commands',
  attachDeclaredWorkThreadSessions: 'work-thread-seeding',
  importCheckoutStatusObservations: 'work-fact-store',
  importClaudeDesktopSessions: 'claude-desktop-session-store',
  importCodexWorkObservations: 'codex-work-store',
  importJiraIssueObservations: 'work-fact-store',
  importPullRequestObservations: 'work-fact-store',
  publishServedReportRevision: 'served-report-store',
  reconcileWorkBranches: 'work-thread-branches',
  recordJiraIntake: 'work-thread-jira-intake',
  recordWorkFactRun: 'work-fact-store',
  satisfyWaits: 'work-thread-waits',
  seedWorkThreads: 'work-thread-seeding',
} as const;

/** One call of such a writer. */
export interface Write {
  /** The first identifiers that it draws. Those after them are numbered as they come. */
  readonly draws: readonly string[];
  readonly input: Row;
  readonly writer: keyof typeof WRITERS;
}

const write = (writer: keyof typeof WRITERS, input: Row, draws: readonly string[] = []): Write => ({
  draws,
  input,
  writer,
});

export const numbered = (family: number, number: number): string =>
  `${family}0000000-0000-4000-8000-${String(number).padStart(12, '0')}`;

/** A moment of July 2026. */
export const july = (day: number, time = '09:00'): string =>
  new Date(`2026-07-${String(day).padStart(2, '0')}T${time}:00.000Z`).toISOString();

/** Another machine, of which this one holds what somebody brought from there. */
export const OTHER = numbered(1, 2);
export const REPOSITORY = 'github.com/example/shop';

export const taskId = (number: number): string => numbered(7, number);
export const pullKey = (number: number): string => `${REPOSITORY}#${number}`;
export const issueKey = (key: string): string => `jira:default/${key}`;
export const branchKey = (name: string): string => `branch:${REPOSITORY}@${name}`;
export const sessionId = (number: number): string => numbered(5, number);
export const sessionKey = (harness: string, number: number, machine: string = MACHINE.id): string =>
  `session:${machine}/${harness}/${sessionId(number)}`;

const KINDS = [
  ['jira:', 'jira-issue'],
  ['session:', 'session'],
  ['branch:', 'branch'],
] as const;
const linkOf = (key: string): { readonly key: string; readonly kind: string } => ({
  key,
  kind: KINDS.find(([start]) => key.startsWith(start))?.[1] ?? 'pull-request',
});

/** What somebody did with a task, and when. */
export interface Change {
  readonly at: string;
  readonly command: Row;
}

export const ended = (at: string, reason: string | null = null, expectedRevision = 1): Change => ({
  at,
  command: {
    acknowledgedRemainders: [],
    expectedRevision,
    op: 'set-follow-state',
    reason,
    to: 'done',
    waitingFor: null,
  },
});
export const followedAgain = (at: string, expectedRevision: number): Change => ({
  at,
  command: {
    acknowledgedRemainders: [],
    expectedRevision,
    op: 'set-follow-state',
    reason: null,
    to: 'following',
    waitingFor: null,
  },
});
export const waits = (at: string, waitingFor: string, on: Row | null = null, expectedRevision = 1): Change => ({
  at,
  command: {
    acknowledgedRemainders: [],
    expectedRevision,
    op: 'set-follow-state',
    reason: null,
    to: 'waiting',
    waitingFor,
    waitingOn: on,
  },
});
export const noted = (at: string, note: string): Change => ({ at, command: { note, op: 'set-note' } });
export const renamed = (at: string, title: string): Change => ({ at, command: { op: 'rename', title } });
export const linked = (at: string, key: string): Change => ({ at, command: { ...linkOf(key), op: 'link' } });
export const takenAway = (at: string, session: string): Change => ({
  at,
  command: { key: session, op: 'detach-session' },
});
/** The identifier of the link is the one that its creation drew. */
export const detached = (at: string, linkId: string): Change => ({ at, command: { linkId, op: 'detach-link' } });

export interface Task {
  readonly changes?: readonly Change[];
  readonly createdAt?: string;
  readonly intent?: 'analysis' | 'change' | 'review';
  readonly links?: readonly string[];
  readonly machine?: string;
  readonly number: number;
  readonly objective?: string;
  /** It was not made by hand, but of the first of its links. */
  readonly of?: 'jira-issue' | 'pull-request';
  readonly project?: string;
  readonly title: string;
}

const LINKS_OF_ONE_TASK = 100;
export const linkOfTask = (ofTask: number, position: number): string =>
  numbered(8, ofTask * LINKS_OF_ONE_TASK + position);

/** A task, and then what was done with it. */
export const task = ({
  changes = [],
  createdAt = july(12),
  intent,
  links = [],
  machine = MACHINE.id,
  number,
  objective,
  of,
  project,
  title,
}: Task): Write[] => {
  const threadId = taskId(number);
  const command = (index: number, at: string, told: Row): Write =>
    write('applyWorkThreadCommand', {
      command: { commandId: numbered(4, number * LINKS_OF_ONE_TASK + index), ...told },
      machineId: machine,
      now: at,
    });
  const change = ({ at, command: told }: Change, index: number): Write => command(index + 1, at, { threadId, ...told });
  const named = { intent: intent ?? null, projectLabel: project ?? null, title };
  const draws = [threadId, ...links.map((_, index) => linkOfTask(number, index))];
  if (of === undefined) {
    const created = command(0, createdAt, {
      ...named,
      links: links.map(linkOf),
      objective: objective ?? null,
      op: 'create',
    });
    return [{ ...created, draws }, ...changes.map(change)];
  }
  const [origin = '', ...others] = links;
  const seed = { ...named, discoveredAt: createdAt, linkKind: of, origin: of, originKey: origin };
  return [
    write('seedWorkThreads', { machineId: machine, now: createdAt, seeds: [seed] }, draws.slice(0, 2)),
    ...[...others.map((key) => linked(createdAt, key)), ...changes].map(change),
  ];
};

/** A Session that says itself which request it worked on. */
export const declares = (session: string, request: number, at: string): Write =>
  write('attachDeclaredWorkThreadSessions', {
    declarations: [{ pullRequestKey: pullKey(request), sessionKey: session }],
    machineId: MACHINE.id,
    now: at,
  });

const ofTasks = (kept: number, at: string, command: Row): Write =>
  write('applyWorkThreadCommand', {
    command: {
      commandId: numbered(4, kept * LINKS_OF_ONE_TASK + LINKS_OF_ONE_TASK - 1),
      threadId: taskId(kept),
      ...command,
    },
    machineId: MACHINE.id,
    now: at,
  });

/** Tasks that nobody changed since they were made become one. */
export const combined = (kept: number, others: readonly number[], ticket: string, at: string): Write =>
  ofTasks(kept, at, {
    op: 'combine',
    participants: [kept, ...others].map((number) => ({ expectedRevision: 1, threadId: taskId(number) })),
    ticketKey: issueKey(ticket),
  });

export const separated = (kept: number, at: string): Write => ({
  ...ofTasks(kept, at, {
    commandId: numbered(4, kept * LINKS_OF_ONE_TASK + LINKS_OF_ONE_TASK - 2),
    expectedRevision: 2,
    op: 'separate',
  }),
});

/** What somebody did with a task that others were put into. */
export const together = (kept: number, { at, command }: Change): Write =>
  ofTasks(kept, at, { commandId: numbered(4, kept * LINKS_OF_ONE_TASK + LINKS_OF_ONE_TASK - 3), ...command });

/** Nobody wants to follow this ticket. */
export const dismissed = (number: number, key: string, at: string): Write =>
  write('applyWorkThreadCommand', {
    command: { commandId: numbered(4, number), dismissed: true, key: issueKey(key), op: 'dismiss-intake' },
    machineId: MACHINE.id,
    now: at,
  });

/** What GitHub said of an open request of ours that nothing keeps from being merged. */
export const pull = (number: number, change: Row = {}): Write => ({
  ...write('importPullRequestObservations', {
    observations: [
      {
        accountLabel: 'synthetic-owner',
        baseRef: 'main',
        checksRollup: 'success',
        closedAt: null,
        createdAt: july(10),
        crossRepository: false,
        discoveryRole: 'author',
        draft: false,
        headRef: `change-${number}`,
        history: { complete: true, items: [] },
        host: 'github.com',
        machineId: MACHINE.id,
        mergeStateStatus: 'CLEAN',
        mergeable: 'MERGEABLE',
        mergedAt: null,
        number,
        observedAt: july(15, '09:30'),
        outcome: 'observed',
        outcomeMessage: null,
        repository: 'example/shop',
        reviewDecision: null,
        state: 'OPEN',
        title: `Change ${number}`,
        unresolvedReviewThreads: 0,
        updatedAt: july(14),
        url: `https://${REPOSITORY}/pull/${number}`,
        ...change,
      },
    ],
  }),
});

/** A read that came to nothing says nothing of what it wanted to read. */
export const failedPull = (number: number, outcome: string, change: Row = {}): Write =>
  pull(number, {
    accountLabel: null,
    baseRef: null,
    checksRollup: null,
    closedAt: null,
    createdAt: null,
    discoveryRole: null,
    draft: null,
    headRef: null,
    history: null,
    mergeStateStatus: null,
    mergeable: null,
    outcome,
    state: null,
    title: null,
    unresolvedReviewThreads: null,
    updatedAt: null,
    url: null,
    ...change,
  });

/** What came of a request, in the order in which GitHub tells it. */
export const milestones = (...items: readonly (readonly [at: string, kind: string, actor?: string])[]): Row => ({
  complete: true,
  items: items.map(([at, kind, actor = null]) => ({ actor, at, kind })),
});
export const merged = (at: string): Row => ({
  closedAt: at,
  mergeStateStatus: 'UNKNOWN',
  mergeable: 'UNKNOWN',
  mergedAt: at,
  state: 'MERGED',
  updatedAt: at,
});
export const closed = (at: string): Row => ({ closedAt: at, state: 'CLOSED', updatedAt: at });

export const issue = (key: string, change: Row = {}): Write =>
  write('importJiraIssueObservations', {
    observations: [
      {
        assigneeLabel: 'Synthetic Owner',
        commentCount: 0,
        comments: [],
        key,
        machineId: MACHINE.id,
        observedAt: july(15, '09:20'),
        outcome: 'observed',
        outcomeMessage: null,
        parentKey: null,
        sprint: null,
        status: 'In Progress',
        statusCategory: 'in-progress',
        summary: `Ticket ${key}`,
        updatedAt: july(13),
        ...change,
      },
    ],
  });

/** A checkout that holds nothing of its own. */
export const checkout = (checkoutPath: string, change: Row = {}): Write =>
  write('importCheckoutStatusObservations', {
    observations: [
      {
        ahead: 0,
        behind: 0,
        branch: 'main',
        checkoutPath,
        dirty: false,
        headSha: 'a'.repeat(40),
        lastCommitAt: july(12),
        machineId: MACHINE.id,
        modifiedCount: 0,
        observedAt: july(15, '09:40'),
        outcome: 'observed',
        stagedCount: 0,
        untrackedCount: 0,
        upstream: 'origin/main',
        ...change,
      },
    ],
  });

export const failedCheckout = (checkoutPath: string, outcome: string, observedAt: string): Write =>
  checkout(checkoutPath, {
    ahead: null,
    behind: null,
    branch: null,
    dirty: null,
    headSha: null,
    lastCommitAt: null,
    modifiedCount: null,
    observedAt,
    outcome,
    stagedCount: null,
    untrackedCount: null,
    upstream: null,
  });

/** One look of a source at everything it reads. */
export const sourceRun = (sourceId: string, change: Row = {}): Write =>
  write('recordWorkFactRun', {
    disabled: false,
    failed: 0,
    machineId: MACHINE.id,
    message: null,
    observed: 1,
    outcomeCode: null,
    ranAt: july(15, '09:40'),
    sourceId,
    ...change,
  });

/** The tickets that Jira says are ours. One it said before, and does not say any more, is not. */
export const assigned = (at: string, keys: readonly string[], change: Row = {}): Write =>
  write('recordJiraIntake', { complete: true, keys, machineId: MACHINE.id, now: at, ...change });

/** What a source told ends the waits for it. */
export const waitsSatisfied = (kind: string, linkKeys: readonly string[], told: readonly Write[], now: string): Write =>
  write('satisfyWaits', {
    jiraIssues: told.flatMap(({ input }) => input.observations as JsonValue[]),
    kind,
    linkKeys,
    machineId: MACHINE.id,
    now,
  });

const HARNESSES = {
  claude: { harness: 'Claude Code', model: 'claude-sonnet-4-5-20250929', provider: 'Claude API' },
  codex: { harness: 'Codex', model: 'gpt-5.3-codex', provider: 'Codex API' },
  opencode: { harness: 'OpenCode', model: 'gpt-5.3-codex', provider: 'OpenAI API' },
} as const;

const TOKENS = { tokCr: 400, tokCw: 0, tokIn: 600, tokOut: 100 };
const NO_TOKENS = { freshTokens: 0, tokCr: 0, tokCw: 0, tokIn: 0, tokOut: 0, tokenTotal: 0 };
const USED = { ...TOKENS, freshTokens: 700, tokenTotal: 1100 };
const PRICE = { costApprox: 0.002_52, costKnown: true };
const NO_PRICE = { costApprox: 0, costKnown: false };
const segments = (model: string, price: Row): Row => ({ modelSegments: [{ ...TOKENS, ...price, model }] });

/** What the transcript of a Session tells of what it used, of a model that the application prices or does not. */
const USAGES = {
  /** A fork whose tokens its root counts already. */
  'by its root': () => ({ ...NO_TOKENS, costApprox: 0, costKnown: true, usageUnavailable: true }),
  'in part': (model: string) => ({ ...USED, ...PRICE, ...segments(model, PRICE), partial: true }),
  nothing: () => ({ ...NO_TOKENS, ...NO_PRICE }),
  priced: (model: string) => ({ ...USED, ...PRICE, ...segments(model, PRICE) }),
  unknown: () => ({ ...NO_TOKENS, ...NO_PRICE, usageUnavailable: true }),
  unpriced: (model: string) => ({ ...USED, ...NO_PRICE, ...segments(model, NO_PRICE) }),
} as const;

export interface Session {
  /** The Session that began it. */
  readonly below?: number;
  /** The branches of the shop that it worked on. */
  readonly branches?: readonly string[];
  /** Sessions of Codex that this one of Claude began. */
  readonly delegates?: readonly number[];
  readonly endedAt: string | null;
  readonly harness?: keyof typeof HARNESSES;
  /** Its figures came in a file, as those of another machine always do. */
  readonly isBrought?: true;
  readonly launchMode?: 'exec' | 'interactive' | null;
  readonly machine?: string;
  readonly number: number;
  readonly origin?: 'classifier' | 'human' | 'subagent';
  readonly place?: string;
  /** The first Session of all those above it. */
  readonly root?: number;
  readonly startedAt: string;
  readonly title: string;
  readonly usage?: keyof typeof USAGES;
}

const SHOP = {
  host: 'github.com',
  ownerPath: 'Example/Shop',
  provenance: 'harness-recorded',
  webUrl: 'https://github.com/Example/Shop',
} as const;

const branchesOf = (names: readonly string[], startedAt: string): Row => ({
  vcs: {
    branches: names.map((name) => ({
      firstObservedAt: startedAt,
      lastObservedAt: startedAt,
      name,
      provenance: 'harness-recorded',
      webUrl: `${SHOP.webUrl}/tree/${name}`,
    })),
    headCommit: null,
    partial: false,
    pullRequests: [],
    repository: SHOP,
  },
});

/** A Session as the report has it, which worked 19 seconds of its time. */
const rowOf = (session: Session): Row => {
  const {
    below = null,
    branches = [],
    delegates = [],
    endedAt,
    harness = 'codex',
    machine = MACHINE.id,
    number,
    origin = below === null ? 'human' : 'subagent',
    place = '/work/repository',
    startedAt,
    title,
    usage = 'priced',
  } = session;
  const { model, ...labels } = HARNESSES[harness];
  const launchMode = session.launchMode === undefined ? 'interactive' : session.launchMode;
  const rawProject = path.posix.basename(place);
  return {
    ...labels,
    activeDate: endedAt ?? startedAt,
    calls: 1,
    costActual: null,
    date: startedAt,
    durationMs: 19_000,
    endDate: endedAt,
    lineDelta: null,
    linesAdded: null,
    linesDeleted: null,
    model,
    models: [model],
    name: title,
    origin,
    partial: false,
    project: `${rawProject} — ${MACHINE.label}`,
    projectGroupId: `source:${machine}|${place}`,
    projectSourceId: `${machine}|${place}`,
    rawProject,
    sessionLabel: title,
    source: {
      harnessKey: harness,
      ...(harness === 'codex' && launchMode !== null ? { launchMode } : {}),
      machineId: machine,
      machineLabel: machine === MACHINE.id ? MACHINE.label : 'other-machine',
      ...(below === null ? {} : { parentSourceSessionId: sessionId(below) }),
      rootSourceSessionId: sessionId(session.root ?? below ?? number),
      sourcePath: place,
      sourceSessionId: sessionId(number),
      ...(delegates.length === 0
        ? {}
        : { delegatedSessions: delegates.map((other) => ({ harness: 'codex', sourceSessionId: sessionId(other) })) }),
      ...(branches.length === 0 ? {} : branchesOf(branches, startedAt)),
    },
    subagent: origin === 'subagent',
    titleSource: 'first-prompt',
    tools: 0,
    turns: 1,
    usageUnavailable: false,
    ...USAGES[usage](model),
  };
};

export const report = (sessions: readonly Session[], generatedAt = july(15)): Write =>
  write('publishServedReportRevision', {
    generatedAt,
    revision: numbered(3, 1),
    rows: sessions.map(rowOf),
    sourceAuthorities: sessions.map(({ isBrought, machine }) =>
      isBrought === true || machine !== undefined ? 'portable-opaque' : 'local-observed',
    ),
  });

/** What the report says of the branches that its Sessions worked on. */
export const branchesRead = (now = july(15)): Write => write('reconcileWorkBranches', { machineId: MACHINE.id, now });

/** What Codex asked in a Session, and whether anybody answered. */
export interface CodexRequest {
  readonly acknowledgedAt?: string;
  readonly answeredAt?: string;
  readonly askedAt: string;
  /** The question has no name, as in the first versions. */
  readonly isUnnamed?: true;
  /** What was asked in one call, where that is not the text alone. */
  readonly questions?: readonly Row[];
  readonly rejectedAt?: string;
  readonly text?: string;
  readonly tool?: 'request_user_input_async';
}
export interface CodexTranscript {
  readonly change?: Row;
  readonly lastEventAt: string;
  readonly number: number;
  readonly requests?: readonly CodexRequest[];
}

const transcriptOf = ({ change = {}, lastEventAt, number, requests = [] }: CodexTranscript): Row => ({
  forkedFromId: null,
  format: 'codex-work-v1',
  lastEventAt,
  latestUserMessageAt: null,
  omittedRequests: 0,
  originator: null,
  rejectedRecords: 0,
  requests: requests.map(
    (
      { acknowledgedAt = null, answeredAt = null, askedAt, isUnnamed, questions, rejectedAt = null, text = '', tool },
      index,
    ) => ({
      acknowledgedAt,
      askedAt,
      callId: `call-${index + 1}`,
      questions: questions ?? [
        { answeredAt, id: isUnnamed === true ? null : `question-${index + 1}`, text, textTruncated: false },
      ],
      rejectedAt,
      tool: tool ?? 'request_user_input',
    }),
  ),
  source: 'cli',
  sourceSessionId: sessionId(number),
  threadSource: null,
  ...change,
});

/** One look at the transcripts of Codex, which read all of them. */
export const codexRead = (observedAt: string, transcripts: readonly CodexTranscript[]): Write[] =>
  (['start', 'observations', 'complete'] as const).map((phase) =>
    write('importCodexWorkObservations', {
      collection: { id: `collection-${observedAt}`, phase },
      machineId: MACHINE.id,
      observations: phase === 'observations' ? transcripts.map(transcriptOf) : [],
      observedAt,
    }),
  );

/** A Session as Claude Desktop keeps it beside its transcript. */
export interface DesktopSession {
  /** What it asked of its owner at the end, if anything, and the name of that turn. */
  readonly asks?: { readonly name: string; readonly text: string | null };
  readonly change?: Row;
  readonly lastActivityAt: string;
  readonly number: number;
  readonly place: string;
  /** The Session of Claude Code that it shows, unless it has the number of the file. */
  readonly shows?: number;
  readonly title: string;
}

export const desktopId = (number: number): string => `local_${numbered(6, number)}`;

const desktopFile = (observedAt: string, session: DesktopSession): Row => {
  const { asks, change = {}, lastActivityAt, number, place, shows = number, title } = session;
  const turnSummary =
    asks === undefined
      ? null
      : {
          detail: 'Synthetic state of a turn',
          needsAction: asks.text,
          status: asks.text === null ? 'completed' : 'blocked',
          summarizesUuid: asks.name,
        };
  return {
    accountDirectory: 'account',
    archived: false,
    cliSessionId: sessionId(shows),
    createdAt: july(1),
    cwd: place,
    desktopSessionId: desktopId(number),
    fileModifiedAt: lastActivityAt,
    filePath: `/synthetic/${desktopId(number)}.json`,
    format: 'claude-desktop-session-v1',
    lastActivityAt,
    machineId: MACHINE.id,
    observedAt,
    organizationDirectory: 'organization',
    resolvedSuggestions: {},
    title,
    titleSource: 'auto',
    turnSummary,
    writtenBranches: [],
    ...change,
  };
};

/** One look at the files of Claude Desktop, which read all of them. */
export const desktopRead = (observedAt: string, sessions: readonly DesktopSession[]): Write =>
  write('importClaudeDesktopSessions', {
    collectedAt: observedAt,
    completeness: {
      filesParsed: sessions.length,
      filesSeen: sessions.length,
      rejected: 0,
      truncated: false,
      unsupported: 0,
    },
    machineId: MACHINE.id,
    observations: sessions.map((session) => desktopFile(observedAt, session)),
  });
