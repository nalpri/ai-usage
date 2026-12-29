import path from 'node:path';
import { byCodeUnit, canonicalJson, type JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import type { Found } from '../sandbox/discovery';
import { type Clock, DEFAULT_LAYOUT, INNER, INTERRUPTED_LOG, type Layout } from '../sandbox/environment';
import type { RunningStep, Sandbox, StepResult } from '../sandbox/sandbox';
import type { World } from '../sandbox/world';
import { type HttpRequest, type InterruptionPoint, type ProductAction, valueAt } from './action';
import type { Alteration, Interruption } from './alterations';
import { comparedHeaders } from './headers';
import { asModule, type ConfigurationFile } from './installation';
import { framed, unframed } from './procedures';
import type { Response } from './rest';
import { performSteps } from './steps';
import { withoutTelemetry } from './telemetry';
import { assertEnvironment, converse } from './tool-server';
import { readWire } from './wire';

const ACTION_TIMEOUT_MS = 60_000;
const READY_TIMEOUT_MS = 20_000;
/** Longer than its waits: for the server to listen, to be idle, to answer and to be idle again. */
const PROBE_TIMEOUT_MS = 5 * READY_TIMEOUT_MS;
/** Longer than a probe waits: a slow host then ends the probe, which says so, and not the server. */
const SERVER_TIMEOUT_MS = 2 * ACTION_TIMEOUT_MS;
/** What a probe that starts the application itself needs beyond the time it gives it. */
const PROBE_MARGIN_MS = 10_000;
/** What a probe is given to notice that the server it asks is gone. It would otherwise wait for it to the end. */
const NOTICE_MS = 1000;
const DETAIL_LENGTH = 2000;
/**
 * What is left in one replay, which has one world, of the time for documents that are there to become right. Only one
 * that never does costs some of it, and only the time since it was there. A right one is waited for as long as it takes,
 * at each start of an engine.
 */
const publishingTime = new WeakMap<World, number>();
/**
 * What is left in one replay of the time for the end of a command. One that never comes is told as what the engine did,
 * and the replay goes on, so that all the time is given only once.
 */
const endingTime = new WeakMap<World, number>();
const AFTER_ONE_NEVER_ENDED_MS = 1000;
/** What the decoy prints holds both outputs of a command, each up to the limit of a step, as JSON spells them. */
const DECOY_LIMIT_BYTES = 64 * 1024 * 1024;

const ENGINE_HEADERS = { authorization: 'Bearer {token}', 'x-ai-usage-protocol-version': '5' };

/** A serving engine collects at start. It is idle once its status counts no source and no publication under way. */
const ENGINE_IDLE = {
  headers: ENGINE_HEADERS,
  path: '/v1/status',
  when: {
    readiness: 'ready',
    'sourceControl.publication.pendingDemand': false,
    'sourceControl.publication.queued': false,
    'sourceControl.publication.running': false,
    'sourceControl.queueDepth': 0,
    'sourceControl.runningCount': 0,
  },
};

export interface Moment {
  /** The scenario's name for the action. An implementation is not told it. */
  readonly action: string;
  readonly clock: Clock;
  /** The directory of its installation when the scenario configures one. Otherwise it is the product's own. */
  readonly installation?: string;
  readonly timeZone: string;
}

/** Where one implementation runs. Assigned by the harness, so none of it is a fact about the application. */
export interface Places extends Layout {
  readonly enginePort: number;
  readonly logs: string;
  readonly webPort: number;
}

/** How one implementation is invoked. The runner owns the sandbox, the inputs and every observation. */
export interface Adapter {
  /** The file it reads the configuration of its installation from. */
  readonly configuration: (configuration: JsonValue) => ConfigurationFile;
  readonly id: string;
  /** What lets it be killed at each point. Applied to the scenarios that ask for it, and to no other. */
  readonly interruptions: Readonly<Record<InterruptionPoint, Interruption>>;
  readonly perform: (sandbox: Sandbox, action: ProductAction, moment: Moment) => Promise<JsonValue>;
  readonly places: Places;
  readonly servers: { readonly engine: ServerPlan; readonly web: ServerPlan };
}

type Ended = Pick<StepResult, 'ending' | 'exitCode' | 'stderr' | 'stdout'>;

/** What a person or a script is told. Standard output belongs to the answer: a line of telemetry there is a fault. */
const describeProcess = ({ ending, exitCode, stderr, stdout }: Ended): Record<string, JsonValue> => ({
  ending,
  exitCode,
  stderr: withoutTelemetry(stderr).trim(),
  stdout: readWire(stdout),
});

/** A server answers on its port. Its standard output is a log. */
const describeServer = (result: Ended): Record<string, JsonValue> =>
  describeProcess({ ...result, stdout: withoutTelemetry(result.stdout) });

const probeFailed = (what: string, { ending, exitCode, stderr }: StepResult): VerificationRefusal =>
  new VerificationRefusal('replay.probe-failed', `${what} of the harness ended without a result.`, {
    detail: `${ending} ${exitCode}\n${stderr.slice(-DETAIL_LENGTH)}`,
  });

/** One server of an implementation: how it is started, where it answers and what says that it has nothing left to do. */
export interface ServerPlan {
  readonly command: readonly string[];
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string>>;
  /** Where it tells what it does while it does it. */
  readonly events?: { readonly headers: Readonly<Record<string, string>>; readonly path: string };
  readonly idle?: JsonValue;
  readonly port: number;
  readonly rendezvous?: string;
}

/** How requests written in the words of the reference reach an implementation, and how its answers come back. */
export interface Transport {
  readonly request: (request: HttpRequest) => HttpRequest;
  readonly response: (asked: HttpRequest, response: Response) => Response;
}

/** What sets one implementation apart from another: the programs it is made of and how its pages are asked. */
export interface Programs {
  readonly commandLine: readonly string[];
  readonly configuration: Adapter['configuration'];
  readonly engine: readonly string[];
  readonly importQuota: readonly string[];
  readonly interruptions: Adapter['interruptions'];
  /** Whose fault it is when one of the two seams gives no answer. */
  readonly ownerOfSeams: 'harness' | 'implementation';
  readonly plot: readonly string[];
  /** The server of tools that an assistant starts and talks to. */
  readonly tools: readonly string[];
  readonly transport: Transport;
  readonly web: readonly string[];
}

export const BUN = [INNER.bun, '--no-env-file'];

/**
 * What the production launcher sets: where the log goes, as the checkout is read-only here, and the installation both
 * servers belong to. A web server finds only the engine of its own.
 */
const environmentOf = ({ logs, product }: Places, installation = product) => ({
  AI_USAGE_LOG_DIR: logs,
  AI_USAGE_ROOT_DIR: installation,
});

/** What starts a command with the variables a scenario gives it. The sandbox itself knows none but its own. */
const givenVariables = (env: Readonly<Record<string, string>> | undefined): string[] => {
  if (env === undefined) {
    return [];
  }
  assertEnvironment(env);
  return [...BUN, `${INNER.verifier}/with-environment.ts`, JSON.stringify(env)];
};

const configurationIn = ({ home }: Places): string => path.posix.join(home, '.config', 'ai-usage');
const databaseIn = (places: Places): string => path.posix.join(configurationIn(places), 'usage-store.sqlite');

/** What every writer of the name of the machine waits for, the reference and a port alike: they share that file. */
const lockOfMachine = (places: Places): string => path.posix.join(configurationIn(places), 'machine.json.lock');
/** How long a command may wait for its turn, from before it is sent, until the engine is told to end all the same. */
const BEGINS_WITHIN_MS = 15_000;
/** How long an engine that was told to end may still listen before the file it waits for is let go. */
const LISTENS_AFTER_END_MS = 3000;
/**
 * An engine that gives its command up sooner than this after it stopped listening is noticed, one with more patience is
 * not. One that listens for longer than it may has as much less. Both times together are well below the 15 s after which
 * a writer gives up by itself.
 */
const HELD_AFTER_END_MS = 6000;

const serversOf = (places: Places, { engine, web }: Pick<Programs, 'engine' | 'web'>): Adapter['servers'] => ({
  engine: {
    command: [...engine, 'serve', '--port', String(places.enginePort)],
    env: environmentOf(places),
    events: { headers: { ...ENGINE_HEADERS, accept: 'text/event-stream' }, path: '/v1/events' },
    idle: ENGINE_IDLE,
    port: places.enginePort,
    rendezvous: path.posix.join(path.posix.dirname(databaseIn(places)), 'engine', 'rendezvous.json'),
  },
  web: {
    command: web,
    cwd: places.product,
    env: { ...environmentOf(places), NODE_ENV: 'production', PORT: String(places.webPort) },
    port: places.webPort,
  },
});

const INTERRUPTION_VARIABLE = 'VERIFICATION_INTERRUPTION';

interface ServerEnding {
  /** Once it was told, and before its end is waited for. */
  readonly afterwards?: () => Promise<void>;
  readonly env: Readonly<Record<string, string>>;
  readonly signal: 'SIGKILL' | 'SIGTERM';
}

/** What came of the requests to one server, and of the commands that it took by them. */
type Answers = Readonly<Record<string, JsonValue>>;
/** Asks a server, and waits until what it was asked is done, unless it is to be left at work. */
type AskServer = (requests: readonly HttpRequest[], isLeftAtWork?: boolean) => Promise<Answers>;

const describeResponse = (response: Response): JsonValue =>
  'failure' in response
    ? response
    : { body: readWire(response.body), headers: comparedHeaders(response.headers), status: response.status };

/** Without a result the server ended by itself or could not be asked, which its own description tells. */
const responsesOf = (answers: Answers | null | undefined): JsonValue => answers?.responses ?? null;

/** The commands that an engine says it took. How each of them ends it tells later. */
const commandsTaken = (requests: readonly HttpRequest[], responses: readonly Response[]): string[] =>
  requests.flatMap(({ method, path: asked }, index) => {
    if (method !== 'POST' || asked !== '/v1/commands') {
      return [];
    }
    const { body = '' } = responses[index] as { readonly body?: string };
    const answered = readWire(body);
    const commandId = valueAt(answered, ['commandId']);
    return valueAt(answered, ['ok']) === true && typeof commandId === 'string' ? [commandId] : [];
  });

const isEndOf = (end: JsonValue, commandId: string): boolean => valueAt(end, ['commandId']) === commandId;

/** By what they say: they came in any order, and the names of the commands that others sent are drawn at random. */
const inOrder = (ends: readonly JsonValue[], taken: readonly string[]): JsonValue[] => {
  const said = (end: JsonValue): string =>
    canonicalJson(taken.some((commandId) => isEndOf(end, commandId)) ? end : { ...(end as object), commandId: null });
  return ends.toSorted((left, right) => byCodeUnit(said(left), said(right)));
};

interface Asking {
  readonly ask: AskServer;
  /**
   * Every end that the server has told since it started, or nothing where it took no command through `ask`. A command
   * line beside it sends some of its own, and an end may be told again later, so that this is asked once all is done.
   */
  readonly everyEnd: () => Promise<JsonValue>;
}

/**
 * A server is asked through `send`, which waits for what its status tells of. `endsOf` waits for commands, and answers
 * with every end that the server told since it started.
 */
const askingThrough = (
  { response: received }: Transport,
  send: (requests: readonly HttpRequest[]) => Promise<readonly Response[]>,
  endsOf: (commandIds: readonly string[]) => Promise<readonly JsonValue[]>,
): Asking => {
  const taken: string[] = [];
  const ask: AskServer = async (requests, isLeftAtWork = false) => {
    const sent = await send(requests);
    const responses = requests.map((request, index) => describeResponse(received(request, sent[index] as Response)));
    const commandIds = commandsTaken(requests, sent);
    if (commandIds.length === 0 || isLeftAtWork) {
      return { responses };
    }
    taken.push(...commandIds);
    const ends = await endsOf(commandIds);
    // What a command that is over has left to do, such as the run of a source it enabled.
    await send([]);
    // One for each command, unless it never ended, or more than once.
    return { ends: commandIds.map((commandId) => ends.filter((end) => isEndOf(end, commandId))), responses };
  };
  const everyEnd = async (): Promise<JsonValue> => (taken.length === 0 ? null : inOrder(await endsOf(taken), taken));
  return { ask, everyEnd };
};

const TOLD_TO_END: ServerEnding = { env: {}, signal: 'SIGTERM' };
/** The lock it leaves on its log is waited for by the wall clock, which a frozen clock never moves. */
const KILLED: ServerEnding = {
  env: { AI_USAGE_LOG_DIR: path.posix.join(INNER.work, INTERRUPTED_LOG) },
  signal: 'SIGKILL',
};
/** Where one that a fake tool may kill keeps its log. Every other one keeps it where it always does. */
const logPlaceOf = (isKilledByTool?: true): ServerEnding['env'] => (isKilledByTool === true ? KILLED.env : {});

interface Point {
  readonly before: string;
  /** What the source calls its connection there. */
  readonly database: string;
  readonly file: string;
  readonly when?: string;
}

/** The reference has no such point of its own: a line at the right place kills the process when it is told to. */
const killedAt = (point: InterruptionPoint, { before, database, file, when = 'true' }: Point): Alteration => ({
  file,
  from: before,
  to: `if (process.env.${INTERRUPTION_VARIABLE} === '${point}' && ${when}) {
  console.error(\`interrupted at ${point}, transaction open: \${${database}.inTransaction}\`);
  process.kill(process.pid, 'SIGKILL');
}
${before}`,
});

const INTERRUPTED = /^interrupted at ([a-z-]+), transaction open: (true|false)$/m;

/** What the killed process said of the moment. One that died of something else says nothing. */
const describeInterrupted = (result: Ended): Record<string, JsonValue> => {
  const [line = '', at = null, isOpen] = INTERRUPTED.exec(result.stderr) ?? [];
  return {
    ...describeProcess({ ...result, stderr: result.stderr.replace(line, '') }),
    interruption: at === null ? null : { at, isTransactionOpen: isOpen === 'true' },
  };
};

const INTERRUPTIONS: Adapter['interruptions'] = {
  publication: killedAt('publication', {
    before: "visitPublicationPhase('after-pointer');",
    database: 'database',
    file: 'packages/usage-store/src/served-report-store.ts',
  }),
  'quota-import': killedAt('quota-import', {
    before: 'if (result.inserted > 0 || result.coalesced > 0 || input.checkpointUpdates.length > 0) {',
    database: 'db',
    file: 'packages/usage-store/src/provider-quota-store.ts',
    when: 'input.checkpointUpdates.length > 0',
  }),
};

/** What a seam printed, or how it failed to. Its own failures it prints itself. What it says beside them is seen. */
const describeSeam = (result: StepResult): JsonValue => {
  const { ending, exitCode } = result;
  const printed = readWire(result.stdout);
  const stderr = withoutTelemetry(result.stderr).trim();
  if (ending !== 'exited' || exitCode !== 0 || typeof printed === 'string') {
    return { failure: `The process ended with ${ending} ${exitCode}.`, stderr, stdout: printed };
  }
  return stderr === '' ? printed : { printed, stderr };
};

const isOverBefore = (step: RunningStep, moment: Promise<unknown>): Promise<boolean> =>
  Promise.race([step.finished.then(() => true), moment.then(() => false)]);

/** How a probe ended. One whose server is gone has the time to tell what it was answered before, and no more. */
const endOf = async (probe: RunningStep, server: Promise<unknown>): Promise<StepResult> => {
  if (!((await isOverBefore(probe, server)) || (await isOverBefore(probe, Bun.sleep(NOTICE_MS))))) {
    await probe.signal('SIGTERM').catch(() => undefined);
  }
  return await probe.finished;
};

const isDone = ({ ending, exitCode }: StepResult): boolean => ending === 'exited' && exitCode === 0;

/** What a script of the harness prints. One that fails is a failure of the harness, whatever made it. */
const printedBy = async (what: string, script: Promise<StepResult>): Promise<string> => {
  const ended = await script;
  if (!isDone(ended)) {
    throw probeFailed(what, ended);
  }
  return ended.stdout;
};

interface Serving {
  readonly during: (ask: AskServer, requests: readonly HttpRequest[]) => Promise<Answers>;
  readonly ending: ServerEnding;
}

/** The engine is told to end once it is done with all it was asked. */
const ONE_AFTER_THE_OTHER: Serving = { during: (ask, requests) => ask(requests), ending: TOLD_TO_END };

/**
 * The engine is told to end while its first command waits for the file that renames the machine. Only once it stopped
 * listening, and some time has passed, is that let go. Whether a command got there is told with the answers: one that
 * did not may have waited for its turn, and then nothing follows from what became of it.
 */
const endingAmidRenaming = (places: Places, hold: (plan: JsonValue) => Promise<StepResult>): Serving => {
  const lock = lockOfMachine(places);
  const what = 'The holder of a file';
  let isHeld = false;
  return {
    during: async (ask, requests) => {
      await ask([]);
      const isWaiting = printedBy(what, hold({ take: lock, timeoutMs: BEGINS_WITHIN_MS }));
      // The lock is watched from the moment it is there. Should its holder fail, that is told and not waited for.
      await Promise.race([printedBy(what, hold({ awaited: lock, timeoutMs: BEGINS_WITHIN_MS })), isWaiting]);
      isHeld = true;
      const answers = await ask(requests, true);
      return { ...answers, isWaitingForFile: readWire(await isWaiting) };
    },
    ending: {
      ...TOLD_TO_END,
      afterwards: async () => {
        if (isHeld) {
          const { enginePort: port } = places;
          const plan = { afterMs: HELD_AFTER_END_MS, letGo: lock, port, timeoutMs: LISTENS_AFTER_END_MS };
          await printedBy(what, hold(plan));
        }
      },
    },
  };
};

const servingFor = (
  { isToldToEndMeanwhile }: Extract<ProductAction, { readonly kind: 'engine-http' }>,
  ...held: Parameters<typeof endingAmidRenaming>
): Serving => (isToldToEndMeanwhile === true ? endingAmidRenaming(...held) : ONE_AFTER_THE_OTHER);

/** One implementation at the places it is given. Whatever it is made of, it is started, asked and described alike. */
export const adapterOf = (id: string, places: Places, programs: Programs): Adapter => ({
  configuration: programs.configuration,
  id,
  interruptions: programs.interruptions,
  perform: async (sandbox, action, moment) => {
    const { clock, installation, timeZone } = moment;
    const { enginePort } = places;
    const { ownerOfSeams, transport } = programs;
    const environment = { ...environmentOf(places, installation), TZ: timeZone };
    const run = (
      command: readonly string[],
      {
        env = {},
        input,
        outputLimitBytes,
        timeoutMs = ACTION_TIMEOUT_MS,
      }: {
        readonly env?: Readonly<Record<string, string>>;
        readonly input?: JsonValue | undefined;
        readonly outputLimitBytes?: number;
        readonly timeoutMs?: number;
      } = {},
    ): Promise<StepResult> =>
      sandbox.run({
        clock,
        command,
        env: { ...environment, ...env },
        ...(outputLimitBytes === undefined ? {} : { outputLimitBytes }),
        ...(input === undefined ? {} : { stdin: JSON.stringify(input) }),
        timeoutMs,
      });

    /** Starts a server, sends it requests once it is idle, and stops it. `during` runs while it serves. */
    const serve = async <Result>(
      { command, cwd, env, ...reached }: ServerPlan,
      during: (ask: AskServer) => Promise<Result>,
      ending = TOLD_TO_END,
    ): Promise<{ readonly result: Result | null; readonly server: JsonValue }> => {
      const running = sandbox.start({
        clock,
        command,
        ...(cwd === undefined ? {} : { cwd }),
        env: { ...env, ...environment, ...ending.env },
        timeoutMs: SERVER_TIMEOUT_MS,
      });
      let hasEnded = false;
      const finished = running.finished.finally(() => {
        hasEnded = true;
      });
      /** Runs a script beside the server, which has no reason to outlive it. */
      const probe = (what: string, [script, ...given]: readonly string[], plan?: object): Promise<string> => {
        const started = sandbox.start({
          clock,
          command: [...BUN, `${INNER.verifier}/${script}`, ...given],
          env: environment,
          ...(plan === undefined ? {} : { stdin: JSON.stringify(plan) }),
          timeoutMs: PROBE_TIMEOUT_MS,
        });
        return printedBy(what, endOf(started, finished));
      };
      const send = async (requests: readonly HttpRequest[]): Promise<readonly Response[]> => {
        const plan = { ...reached, readyTimeoutMs: READY_TIMEOUT_MS, requests: requests.map(transport.request) };
        return JSON.parse(await probe('The HTTP client', ['http-client.ts'], plan));
      };
      const { ask, everyEnd } = askingThrough(transport, send, async (commandIds) => {
        const plan = { ...reached, commandIds, timeoutMs: endingTime.get(sandbox.world) ?? READY_TIMEOUT_MS };
        const ends: JsonValue[] = JSON.parse(
          await probe('The reader of the ends of commands', ['command-ends.ts'], plan),
        );
        if (!commandIds.every((commandId) => ends.some((end) => isEndOf(end, commandId)))) {
          endingTime.set(sandbox.world, AFTER_ONE_NEVER_ENDED_MS);
        }
        return ends;
      });
      /** Whether a client would trust the document of an engine. A server that is asked at a known port has none. */
      const find = async ({ port, rendezvous }: typeof reached): Promise<Found> => {
        if (rendezvous === undefined) {
          return { canBeAsked: true, refusal: null, thereMs: 0 };
        }
        const publishMs = publishingTime.get(sandbox.world) ?? READY_TIMEOUT_MS;
        const root = environment.AI_USAGE_ROOT_DIR;
        const place = [rendezvous, root, port, databaseIn(places), READY_TIMEOUT_MS, publishMs].map(String);
        const what = 'The reader of the discovery document';
        const found = JSON.parse(await probe(what, ['discovery-check.ts', ...place])) as Found;
        if (found.refusal !== null) {
          publishingTime.set(sandbox.world, Math.max(0, publishMs - found.thereMs));
        }
        return found;
      };
      let result: Result | null = null;
      let discovery: string | null = null;
      let ends: JsonValue = null;
      try {
        const { canBeAsked, refusal } = await find(reached);
        discovery = refusal;
        // It is asked all the same: what is wrong with the document is told, and everything else is still compared.
        // Only without a token there is nothing to ask it with. The action then has no answers, and says why.
        if (canBeAsked) {
          result = await during(ask);
          ends = await everyEnd();
        }
      } catch (error) {
        // A server that ended by itself is a fact about the application. Any other failure is the harness's own.
        if (!hasEnded) {
          throw error;
        }
      } finally {
        await running.signal(ending.signal).catch(() => undefined);
        await ending.afterwards?.();
        await finished;
      }
      const server = describeServer(await finished);
      return {
        result,
        server: {
          ...server,
          ...(discovery === null ? {} : { discovery }),
          ...(ends === null ? {} : { ends }),
        },
      };
    };

    const database = databaseIn(places);
    const { engine: engineServer, web: webServer } = serversOf(places, programs);
    const seam = async (command: readonly string[], input: JsonValue): Promise<JsonValue> => {
      const result = await run(command, { input });
      if (ownerOfSeams === 'harness' && !isDone(result)) {
        throw probeFailed('The caller of the reference', result);
      }
      return describeSeam(result);
    };

    switch (action.kind) {
      case 'cli': {
        const command = [...givenVariables(action.env), ...programs.commandLine, ...action.arguments];
        if (action.besideEngine === undefined) {
          return describeProcess(await run(command, { input: action.input }));
        }
        const decoy = [
          `${INNER.verifier}/engine-decoy.ts`,
          environment.AI_USAGE_ROOT_DIR,
          String(enginePort),
          database,
        ];
        // It ends the command itself, so that one which hangs is the application's failure and not its own.
        const probe = await run([...BUN, ...decoy, String(ACTION_TIMEOUT_MS), ...command], {
          input: action.input,
          outputLimitBytes: DECOY_LIMIT_BYTES,
          timeoutMs: ACTION_TIMEOUT_MS + PROBE_MARGIN_MS,
        });
        if (!isDone(probe)) {
          throw probeFailed('The stand-in for the engine', probe);
        }
        const { connections, engineAddress, ...result } = JSON.parse(probe.stdout) as Ended & {
          readonly connections: number;
          readonly engineAddress: string;
        };
        return { ...describeProcess(result), engineAddress, engineConnections: connections };
      }
      case 'engine-once': {
        const { interruptedAt, isKilledByTool, request } = action;
        const env = {
          [INTERRUPTION_VARIABLE]: interruptedAt ?? '',
          ...KILLED.env,
        };
        const command = [...programs.engine, 'once', request];
        return interruptedAt === undefined
          ? describeProcess(await run(command, { env: logPlaceOf(isKilledByTool) }))
          : describeInterrupted(await run(command, { env }));
      }
      case 'engine-http': {
        const { during, ending } = servingFor(action, places, (plan) =>
          run([...BUN, `${INNER.verifier}/held-file.ts`], { input: plan }),
        );
        const { result, server } = await serve(engineServer, (ask) => during(ask, action.requests), ending);
        return { ...result, responses: responsesOf(result), server };
      }
      case 'procedures': {
        const { result, server } = await serve(webServer, (ask) => ask(action.calls.map(framed)));
        const responses = responsesOf(result);
        return { answers: Array.isArray(responses) ? responses.map(unframed) : null, server };
      }
      case 'web': {
        const ask = () => serve(webServer, (send) => send(action.requests));
        if (action.besideEngine === undefined) {
          const { result, server } = await ask();
          return { responses: responsesOf(result), server };
        }
        const outer = await serve(engineServer, async (settle) => {
          await settle([]);
          const inner = await ask();
          // Whatever the requests made the engine do is complete before it is stopped.
          await settle([]);
          return inner;
        });
        return {
          engine: outer.server,
          responses: responsesOf(outer.result?.result),
          server: outer.result?.server ?? null,
        };
      }
      case 'steps':
        return performSteps(action, {
          beside: (during) => serve(engineServer, during, action.engineIsKilled === true ? KILLED : TOLD_TO_END),
          perform: (step) => adapterOf(id, places, programs).perform(sandbox, step, moment),
        });
      case 'mcp':
        return converse(programs.tools, action, run);
      case 'import-quota':
        return seam(programs.importQuota, {
          dbPath: database,
          importedAt: action.importedAt,
          items: action.events,
        });
      default:
        return seam(programs.plot, { partial: action.partial, points: action.points, window: action.window });
    }
  },
  places,
  servers: serversOf(places, programs),
});

const referenceSeam = (product: string, operation: string): string[] => [
  ...BUN,
  `${INNER.verifier}/reference-seams.ts`,
  product,
  operation,
];

const AS_IT_IS: Transport = { request: (request) => request, response: (_asked, response) => response };

/** The TypeScript application, invoked the way its own scripts invoke it. */
export const typeScriptAdapter = (id: string, places: Places, transport = AS_IT_IS): Adapter => {
  const { product } = places;
  return adapterOf(id, places, {
    commandLine: [...BUN, `${product}/apps/cli/src/main.ts`],
    configuration: asModule,
    engine: [...BUN, `${product}/apps/usage-engine/src/main.ts`],
    importQuota: referenceSeam(product, 'import-quota'),
    interruptions: INTERRUPTIONS,
    ownerOfSeams: 'harness',
    plot: referenceSeam(product, 'plot'),
    tools: [...BUN, `${product}/apps/mcp/src/main.ts`],
    transport,
    web: [...BUN, `${product}/apps/web/start.mjs`],
  });
};

export const referenceAdapter = typeScriptAdapter('reference', {
  ...DEFAULT_LAYOUT,
  enginePort: 4180,
  logs: '/work/logs',
  webPort: 4181,
});

/** The same application at other places. Whatever the two of them do differently is a defect of the comparison. */
export const relocatedAdapter = typeScriptAdapter('reference-relocated', {
  enginePort: 5290,
  home: '/work/elsewhere/operator',
  logs: '/work/elsewhere/journal',
  product: '/srv/application',
  webPort: 5291,
});
