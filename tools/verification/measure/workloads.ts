import type { HttpRequest } from '../replay/action';
import { procedureRequest } from '../replay/procedures';
import { INNER } from '../sandbox/environment';
import type { Fixture } from '../sandbox/fixture';
import type { Sandbox } from '../sandbox/sandbox';
import {
  claudeTranscript,
  codexTool,
  codexToolInUse,
  engineRequest,
  machineFiles,
  type SyntheticSession,
} from '../scenarios/synthetic';
import { type EngineRunOptions, measureEngine, measureProgram, runProgram, sendTo, startServer } from './engine-run';
import type { Instrument, Reading } from './reading';

export const AT = '2026-07-15T10:00:00.000Z';
/** An engine that is started again is started later, or what it learns would be older than what it knows. */
const REOPENED_AT = '2026-07-15T10:10:00.000Z';
const RESETS_AT = '2026-07-15T13:00:00.000Z';
const NEWEST_MS = Date.UTC(2026, 6, 15, 9);
const TEN_MINUTES_MS = 600_000;
const READINGS = 100;
const QUOTA_WRITES = 50;
const REWRITTEN = 100;
const SECOND_MS = 1000;
const BUN = [INNER.bun, '--no-env-file'];
const ENGINE: readonly Instrument[] = ['events', 'kernel', 'samples'];
const PROBED: readonly Instrument[] = [...ENGINE, 'probes'];
/** A program that has no events of its own. */
const PROGRAM: readonly Instrument[] = ['kernel', 'samples'];

/** What is on a machine: how many Sessions, by the tool that wrote them, and a provider that is signed in. */
export interface Machine {
  /** One file each. The reference reads 50,000 of them at most. */
  readonly claude: number;
  /** All in one database. */
  readonly openCode: number;
  /** Whether each reading of the quota says something new. */
  readonly quota: 'moving' | 'still';
}

export interface Workload {
  /** The reference cannot do it: every run of it is refused with this code, and only a port may do better. */
  readonly failsWith?: string;
  readonly id: string;
  /** Mostly waiting, so its repetitions may run side by side. Every other workload has the machine for itself. */
  readonly isWaiting?: true;
  readonly machine: Machine;
  readonly memoryBytes: number;
  /** How long it may keep the runner waiting for one answer. */
  readonly patienceMs?: number;
  /** What a run consists of, in order, and the instruments that each part of it needs. */
  readonly phases: Readonly<Record<string, readonly Instrument[]>>;
  readonly run: (sandbox: Sandbox, options: EngineRunOptions) => Promise<readonly Reading[]>;
  /** What it measures, for whoever reads the results. */
  readonly statement: string;
}

/** One call, ten minutes before the Session that was numbered one less. */
const sessionNumber = (index: number): SyntheticSession => ({
  at: new Date(NEWEST_MS - index * TEN_MINUTES_MS).toISOString(),
  id: `30000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  inputTokens: 100 + (index % 50),
  outputTokens: 10,
});

const placed = (home: string, files: Fixture['files']): Fixture['files'] =>
  Object.fromEntries(Object.entries(files).map(([file, content]) => [`${home}/${file}`, content]));

/** Paths are relative to the working directory, where the home of the implementation lies. */
const homeOf = ({ adapter }: Pick<EngineRunOptions, 'adapter'>): string =>
  adapter.places.home.slice(INNER.work.length + 1);

/** A machine with these transcripts and a provider that is signed in. */
export const machineWith = ({ claude, quota }: Machine, home: string): Fixture => ({
  files: placed(
    home,
    Object.assign(
      {},
      machineFiles,
      ...Array.from({ length: claude }, (_, index) => claudeTranscript(sessionNumber(index))),
    ) as Fixture['files'],
  ),
  id: `measure.${claude}-transcripts`,
  tools: { codex: quota === 'moving' ? codexToolInUse(RESETS_AT, READINGS) : codexTool(25, RESETS_AT) },
  version: 1,
});

export const requestTo = (sequence: number, command: Parameters<typeof engineRequest>[1]): HttpRequest => ({
  body: engineRequest(sequence, command),
  headers: {
    authorization: 'Bearer {token}',
    'content-type': 'application/json',
    'x-ai-usage-protocol-version': '5',
  },
  method: 'POST',
  path: '/v1/commands',
});

const COLLECT = { command: 'run-source', sourceId: 'claude.sessions' };
const READ_QUOTA = { command: 'collect-fresh-quota' };
const STATUS: HttpRequest = {
  headers: { authorization: 'Bearer {token}', 'x-ai-usage-protocol-version': '5' },
  method: 'GET',
  path: '/v1/status',
};
export const MANIFEST = procedureRequest('GET', { input: {}, procedure: 'report.revisionManifest' });

const seedOpenCode = async (sandbox: Sandbox, options: EngineRunOptions, sessions: number): Promise<void> => {
  const history = {
    file: `${options.adapter.places.home}/.local/share/opencode/opencode.db`,
    newestMs: NEWEST_MS,
    sessions,
    stepMs: TEN_MINUTES_MS / 10,
  };
  await runProgram(sandbox, {
    command: [...BUN, `${INNER.verifier}/seed-opencode.ts`],
    stdin: JSON.stringify(history),
    timeoutMs: options.patienceMs,
  });
};

/** Runs it once beforehand, so that what is measured starts from a valid report. */
const prepareReport = async (sandbox: Sandbox, options: EngineRunOptions): Promise<void> => {
  await measureEngine(sandbox, options, ({ phase }) => phase('preparation'));
};

const reopening = (options: EngineRunOptions): EngineRunOptions => ({
  ...options,
  clock: { ...options.clock, at: REOPENED_AT },
});

/** The same request answered once more, in lines that a transcript would gain. */
const nextAnswer = (session: SyntheticSession): string => {
  const { id } = session;
  const [transcript] = Object.values(claudeTranscript(session));
  return String(transcript?.content)
    .replaceAll(`msg_${id}`, `msg_${id}-2`)
    .replaceAll(`req_${id}`, `req_${id}-2`)
    .replaceAll(`${id}-u`, `${id}-v`)
    .replaceAll(`${id}-a`, `${id}-b`);
};

const transcriptPath = (session: SyntheticSession): string => Object.keys(claudeTranscript(session))[0] ?? '';

const appendTo = async (sandbox: Sandbox, options: EngineRunOptions, session: SyntheticSession): Promise<void> => {
  const file = `${options.adapter.places.home}/${transcriptPath(session)}`;
  const program = `require('node:fs').appendFileSync(${JSON.stringify(file)}, await Bun.stdin.text())`;
  await runProgram(sandbox, {
    command: [...BUN, '-e', program],
    stdin: nextAnswer(session),
    timeoutMs: options.patienceMs,
  });
};

/** Files of the same names with another identity and more in them, as a tool leaves them that rewrites its history. */
const rewrite = async (sandbox: Sandbox, options: EngineRunOptions, from: number): Promise<void> => {
  const sessions = Array.from({ length: REWRITTEN }, (_, index) => sessionNumber(from + index));
  const files = sessions.map((session): Fixture['files'] => {
    const [[file, transcript] = ['', { content: '' }]] = Object.entries(claudeTranscript(session));
    return { [file]: { ...transcript, content: `${transcript.content}${nextAnswer(session)}` } };
  });
  await sandbox.write(placed(homeOf(options), Object.assign({}, ...files) as Fixture['files']));
};

const resident: Workload = {
  machine: { claude: 16_000, openCode: 0, quota: 'still' },
  id: 'resident',
  isWaiting: true,
  memoryBytes: 4 * 2 ** 30,
  phases: {
    reopened: ENGINE,
    'idle for 1 s': ENGINE,
    'idle for 15 s': ENGINE,
    'idle for 60 s': ENGINE,
    'idle for 300 s': ENGINE,
    'the minute after': ENGINE,
  },
  run: async (sandbox, options) => {
    await prepareReport(sandbox, options);
    const { readings } = await measureEngine(sandbox, reopening(options), async ({ phase }) => {
      await phase('reopened');
      let waited = 0;
      for (const seconds of [1, 15, 60, 300]) {
        const wait = (seconds - waited) * SECOND_MS;
        await phase(`idle for ${seconds} s`, () => Bun.sleep(wait));
        waited = seconds;
      }
      await phase('the minute after', () => Bun.sleep(60 * SECOND_MS));
    });
    return readings;
  },
  statement: 'An engine that finds a valid report and is left alone for six minutes',
};

const incremental: Workload = {
  machine: { claude: 16_000, openCode: 0, quota: 'moving' },
  id: 'incremental',
  memoryBytes: 4 * 2 ** 30,
  phases: {
    'cold start': ENGINE,
    'unchanged pass': ENGINE,
    'small append': ENGINE,
    'rewritten history': ENGINE,
    'quota tick': ENGINE,
  },
  run: async (sandbox, options) => {
    const { readings } = await measureEngine(sandbox, options, async ({ phase, send }) => {
      await phase('cold start');
      await phase('unchanged pass', () => send([requestTo(1, COLLECT)]));
      await appendTo(sandbox, options, sessionNumber(0));
      await phase('small append', () => send([requestTo(2, COLLECT)]));
      await rewrite(sandbox, options, 1);
      await phase('rewritten history', () => send([requestTo(3, COLLECT)]));
      await phase('quota tick', () => send([requestTo(4, READ_QUOTA)]));
    });
    return readings;
  },
  statement: 'One collection at a time: nothing new, one more answer, 100 files written again, a new quota',
};

/** The reference publishes no report of more Sessions than this. It fails, and tries again for ever. */
const MOST_SESSIONS = 50_000;

const publicationOf = (sessions: number, memoryBytes: number): Workload => ({
  machine: { claude: 0, openCode: sessions, quota: 'still' },
  id: `publication-${sessions}`,
  memoryBytes,
  ...(sessions > MOST_SESSIONS ? { failsWith: 'measure.never-finished', patienceMs: 60_000 } : {}),
  phases: { 'cold start': ENGINE, 'quiet for 5 s': ENGINE, 'unchanged reopen': ENGINE },
  run: async (sandbox, options) => {
    const cold = await measureEngine(sandbox, options, async ({ phase }) => {
      await phase('cold start');
      await phase('quiet for 5 s', () => Bun.sleep(5 * SECOND_MS));
    });
    const again = await measureEngine(sandbox, reopening(options), ({ phase }) => phase('unchanged reopen'));
    return [...cold.readings, ...again.readings];
  },
  statement: `First collection and publication of ${sessions.toLocaleString('en-US')} Sessions, then the same store opened again`,
});

const quotaOnly: Workload = {
  machine: { claude: 1000, openCode: 0, quota: 'moving' },
  id: 'quota-only',
  memoryBytes: 2 * 2 ** 30,
  phases: {
    start: ENGINE,
    [`${QUOTA_WRITES} quota writes and reads`]: ENGINE,
    [`${QUOTA_WRITES} more while Sessions change`]: ENGINE,
  },
  run: async (sandbox, options) => {
    const { readings } = await measureEngine(sandbox, options, async ({ phase, send }) => {
      const web = startServer(sandbox, options.adapter.servers.web, options);
      await phase('start');
      await phase(`${QUOTA_WRITES} quota writes and reads`, async () => {
        for (let index = 1; index <= QUOTA_WRITES; index += 1) {
          await send([requestTo(index, READ_QUOTA)]);
          await send([MANIFEST], 'web');
        }
      });
      await phase(`${QUOTA_WRITES} more while Sessions change`, async () => {
        for (let index = 1; index <= QUOTA_WRITES; index += 1) {
          await appendTo(sandbox, options, sessionNumber(index));
          await send([
            requestTo(QUOTA_WRITES + 2 * index, COLLECT),
            requestTo(QUOTA_WRITES + 2 * index + 1, READ_QUOTA),
          ]);
          await send([MANIFEST], 'web');
        }
      });
      await web.signal('SIGTERM');
      await web.finished;
    });
    return readings;
  },
  statement: 'Fifty new quota readings, alone and then between fifty changes of a Session',
};

const responsiveness: Workload = {
  machine: { claude: 16_000, openCode: 0, quota: 'moving' },
  id: 'responsiveness',
  memoryBytes: 4 * 2 ** 30,
  phases: { start: ENGINE, 'nothing to do': PROBED, 'while it publishes': PROBED },
  run: async (sandbox, options) => {
    const { readings } = await measureEngine(sandbox, options, async ({ phase, probing, send }) => {
      const web = startServer(sandbox, options.adapter.servers.web, options);
      await phase('start');
      await send([MANIFEST], 'web');
      const both = (work: () => Promise<unknown>) => () =>
        probing('engine', STATUS, () => probing('web', MANIFEST, work));
      await phase(
        'nothing to do',
        both(() => Bun.sleep(3 * SECOND_MS)),
      );
      await phase(
        'while it publishes',
        both(() => send([requestTo(1, { command: 'publish' }), requestTo(2, READ_QUOTA)])),
      );
      await web.signal('SIGTERM');
      await web.finished;
    });
    return readings;
  },
  statement: 'How long the engine and a page keep a client waiting, at rest and while a report is written',
};

const surfaces: Workload = {
  machine: { claude: 16_000, openCode: 0, quota: 'moving' },
  id: 'surfaces',
  memoryBytes: 4 * 2 ** 30,
  phases: { 'page server until its first answer': PROGRAM, 'command line report': PROGRAM },
  run: async (sandbox, options) => {
    await prepareReport(sandbox, options);
    const { web } = options.adapter.servers;
    const readings: Reading[] = [];
    await measureEngine(sandbox, reopening(options), async ({ phase }) => {
      await phase('reopened');
      const server = startServer(sandbox, web, reopening(options));
      readings.push(
        await measureProgram(sandbox, 'page server until its first answer', server, () =>
          sendTo(sandbox, web, [MANIFEST], options.patienceMs),
        ),
      );
      await server.signal('SIGTERM');
      await server.finished;
      const command = [
        ...BUN,
        `${options.adapter.places.product}/apps/cli/src/main.ts`,
        'report',
        '--stored',
        '--json',
      ];
      const report = startServer(sandbox, { ...web, command }, reopening(options));
      readings.push(await measureProgram(sandbox, 'command line report', report));
    });
    return readings;
  },
  statement: 'The programs beside the engine: the page server and one report on the command line',
};

export const WORKLOADS: readonly Workload[] = [
  incremental,
  publicationOf(16_000, 4 * 2 ** 30),
  publicationOf(MOST_SESSIONS, 8 * 2 ** 30),
  publicationOf(160_000, 14 * 2 ** 30),
  quotaOnly,
  responsiveness,
  surfaces,
  resident,
];

/** What is on the machine before a workload starts. */
export const prepareMachine = async (
  sandbox: Sandbox,
  options: EngineRunOptions,
  { openCode }: Machine,
): Promise<void> => {
  if (openCode > 0) {
    await seedOpenCode(sandbox, options, openCode);
  }
};
