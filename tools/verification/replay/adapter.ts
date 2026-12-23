import path from 'node:path';
import type { JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import { type Clock, DEFAULT_LAYOUT, INNER, INTERRUPTED_LOG, type Layout } from '../sandbox/environment';
import type { Sandbox, StepResult } from '../sandbox/sandbox';
import type { HttpRequest, InterruptionPoint, ProductAction } from './action';
import type { Alteration, Interruption } from './alterations';
import { comparedHeaders } from './headers';
import { asModule, type ConfigurationFile } from './installation';
import { framed, unframed } from './procedures';
import { performSteps } from './steps';
import { withoutTelemetry } from './telemetry';
import { converse } from './tool-server';
import { readWire } from './wire';

const ACTION_TIMEOUT_MS = 60_000;
const READY_TIMEOUT_MS = 20_000;
/** Longer than its waits: for the server to listen, to be idle, to answer and to be idle again. */
const PROBE_TIMEOUT_MS = 5 * READY_TIMEOUT_MS;
/** Longer than a probe waits: a slow host then ends the probe, which says so, and not the server. */
const SERVER_TIMEOUT_MS = 2 * ACTION_TIMEOUT_MS;
/** What a probe that starts the application itself needs beyond the time it gives it. */
const PROBE_MARGIN_MS = 10_000;
const DETAIL_LENGTH = 2000;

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

/** One response as `http-client.ts` prints it, or why there is none. */
type Response =
  | { readonly failure: string }
  | { readonly body: string; readonly headers: Readonly<Record<string, JsonValue>>; readonly status: number };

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

const BUN = [INNER.bun, '--no-env-file'];

/**
 * What the production launcher sets: where the log goes, as the checkout is read-only here, and the installation both
 * servers belong to. A web server finds only the engine of its own.
 */
const environmentOf = ({ logs, product }: Places, installation = product) => ({
  AI_USAGE_LOG_DIR: logs,
  AI_USAGE_ROOT_DIR: installation,
});

const engineCommand = ({ product }: Places): string[] => [...BUN, `${product}/apps/usage-engine/src/main.ts`];

const databaseIn = ({ home }: Places): string => path.posix.join(home, '.config', 'ai-usage', 'usage-store.sqlite');

const serversOf = (places: Places): Adapter['servers'] => ({
  engine: {
    command: [...engineCommand(places), 'serve', '--port', String(places.enginePort)],
    env: environmentOf(places),
    events: { headers: { ...ENGINE_HEADERS, accept: 'text/event-stream' }, path: '/v1/events' },
    idle: ENGINE_IDLE,
    port: places.enginePort,
    rendezvous: path.posix.join(path.posix.dirname(databaseIn(places)), 'engine', 'rendezvous.json'),
  },
  web: {
    command: [...BUN, `${places.product}/apps/web/start.mjs`],
    cwd: places.product,
    env: { ...environmentOf(places), NODE_ENV: 'production', PORT: String(places.webPort) },
    port: places.webPort,
  },
});

const INTERRUPTION_VARIABLE = 'VERIFICATION_INTERRUPTION';

interface ServerEnding {
  readonly env: Readonly<Record<string, string>>;
  readonly signal: 'SIGKILL' | 'SIGTERM';
}

const TOLD_TO_END: ServerEnding = { env: {}, signal: 'SIGTERM' };
/** The lock it leaves on its log is waited for by the wall clock, which a frozen clock never moves. */
const KILLED: ServerEnding = {
  env: { AI_USAGE_LOG_DIR: path.posix.join(INNER.work, INTERRUPTED_LOG) },
  signal: 'SIGKILL',
};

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

/** The TypeScript application, invoked the way its own scripts invoke it, at the places it is given. */
export const typeScriptAdapter = (id: string, places: Places): Adapter => ({
  configuration: asModule,
  id,
  interruptions: INTERRUPTIONS,
  perform: async (sandbox, action, moment) => {
    const { clock, installation, timeZone } = moment;
    const { enginePort, product } = places;
    const environment = { ...environmentOf(places, installation), TZ: timeZone };
    const run = (
      command: readonly string[],
      {
        env = {},
        input,
        timeoutMs = ACTION_TIMEOUT_MS,
      }: {
        readonly env?: Readonly<Record<string, string>>;
        readonly input?: JsonValue | undefined;
        readonly timeoutMs?: number;
      } = {},
    ): Promise<StepResult> =>
      sandbox.run({
        clock,
        command,
        env: { ...environment, ...env },
        ...(input === undefined ? {} : { stdin: JSON.stringify(input) }),
        timeoutMs,
      });
    const isDone = ({ ending, exitCode }: StepResult): boolean => ending === 'exited' && exitCode === 0;

    /** Starts a server, sends it requests once it is idle, and stops it. `during` runs while it serves. */
    const serve = async <Result>(
      { command, cwd, env, ...reached }: ServerPlan,
      during: (ask: (requests: readonly HttpRequest[]) => Promise<JsonValue>) => Promise<Result>,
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
      const ask = async (requests: readonly HttpRequest[]): Promise<JsonValue> => {
        const plan = { ...reached, readyTimeoutMs: READY_TIMEOUT_MS, requests } as unknown as JsonValue;
        const probe = await run([...BUN, `${INNER.verifier}/http-client.ts`], {
          input: plan,
          timeoutMs: PROBE_TIMEOUT_MS,
        });
        if (!isDone(probe)) {
          throw probeFailed('The HTTP client', probe);
        }
        return (JSON.parse(probe.stdout) as Response[]).map((response) =>
          'failure' in response
            ? response
            : {
                body: readWire(response.body),
                headers: comparedHeaders(response.headers),
                status: response.status,
              },
        );
      };
      let result: Result | null = null;
      try {
        result = await during(ask);
      } catch (error) {
        // A server that ended by itself is a fact about the application. Any other failure is the harness's own.
        if (!hasEnded) {
          throw error;
        }
      } finally {
        await running.signal(ending.signal).catch(() => undefined);
        await finished;
      }
      return { result, server: describeServer(await finished) };
    };

    const database = databaseIn(places);
    const { engine: engineServer, web: webServer } = serversOf(places);
    const seam = async (operation: string, input: JsonValue): Promise<JsonValue> => {
      const seams = [...BUN, `${INNER.verifier}/reference-seams.ts`, product, operation];
      const result = await run(seams, { input });
      if (!isDone(result)) {
        throw probeFailed('The caller of the reference', result);
      }
      return JSON.parse(result.stdout) as JsonValue;
    };

    switch (action.kind) {
      case 'cli': {
        const command = [...BUN, `${product}/apps/cli/src/main.ts`, ...action.arguments];
        if (action.besideEngine === undefined) {
          return describeProcess(await run(command, { input: action.input }));
        }
        const decoy = [`${INNER.verifier}/engine-decoy.ts`, product, String(enginePort), database];
        // It ends the command itself, so that one which hangs is the application's failure and not its own.
        const limits = { timeoutMs: ACTION_TIMEOUT_MS + PROBE_MARGIN_MS };
        const probe = await run([...BUN, ...decoy, String(ACTION_TIMEOUT_MS), ...command], limits);
        if (!isDone(probe)) {
          throw probeFailed('The stand-in for the engine', probe);
        }
        const { connections, ...result } = JSON.parse(probe.stdout) as Ended & { readonly connections: number };
        return { ...describeProcess(result), engineConnections: connections };
      }
      case 'engine-once': {
        const { interruptedAt, request } = action;
        const env = {
          [INTERRUPTION_VARIABLE]: interruptedAt ?? '',
          ...KILLED.env,
        };
        const command = [...engineCommand(places), 'once', request];
        return interruptedAt === undefined
          ? describeProcess(await run(command))
          : describeInterrupted(await run(command, { env }));
      }
      case 'engine-http': {
        const { result, server } = await serve(engineServer, (ask) => ask(action.requests));
        return { responses: result, server };
      }
      case 'procedures': {
        const { result, server } = await serve(webServer, (ask) => ask(action.calls.map(framed)));
        return { answers: Array.isArray(result) ? result.map(unframed) : null, server };
      }
      case 'web': {
        const ask = () => serve(webServer, (send) => send(action.requests));
        if (action.besideEngine === undefined) {
          const { result, server } = await ask();
          return { responses: result, server };
        }
        const outer = await serve(engineServer, async (settle) => {
          await settle([]);
          const inner = await ask();
          // Whatever the requests made the engine do is complete before it is stopped.
          await settle([]);
          return inner;
        });
        return { engine: outer.server, responses: outer.result?.result ?? null, server: outer.result?.server ?? null };
      }
      case 'steps':
        return performSteps(action, {
          beside: (during) => serve(engineServer, during, action.engineIsKilled === true ? KILLED : TOLD_TO_END),
          perform: (step) => typeScriptAdapter(id, places).perform(sandbox, step, moment),
        });
      case 'mcp':
        return converse([...BUN, `${product}/apps/mcp/src/main.ts`], action, run);
      case 'import-quota':
        return seam('import-quota', { dbPath: database, importedAt: action.importedAt, items: action.events });
      default:
        return seam('plot', { partial: action.partial, points: action.points, window: action.window });
    }
  },
  places,
  servers: serversOf(places),
});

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
