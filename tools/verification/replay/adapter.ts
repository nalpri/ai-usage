import path from 'node:path';
import type { JsonValue } from '../digest';
import { type Clock, INNER } from '../sandbox/environment';
import type { Sandbox, StepResult } from '../sandbox/sandbox';
import type { Action, HttpRequest } from './action';

const ACTION_TIMEOUT_MS = 30_000;
const ENGINE_PORT = 4180;
const WEB_PORT = 4181;

/** A serving engine collects at start. It is idle once its status counts no source and no publication under way. */
const ENGINE_IDLE = {
  headers: { authorization: 'Bearer {token}', 'x-ai-usage-protocol-version': '5' },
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
  readonly clock: Clock;
  readonly timeZone: string;
}

/** How one implementation is invoked. The runner owns the sandbox, the inputs and every observation. */
export interface Adapter {
  readonly id: string;
  readonly perform: (sandbox: Sandbox, action: Action, moment: Moment) => Promise<JsonValue>;
}

const parseIfJson = (text: string): JsonValue => {
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    return text;
  }
};

/** A line of structured telemetry, as opposed to what a person or a script is told. */
const isTelemetry = (line: string): boolean => {
  const value = parseIfJson(line);
  return typeof value === 'object' && value !== null && 'event' in value && value.event === 'wide-event';
};

const withoutTelemetry = (text: string): string =>
  text
    .split('\n')
    .filter((line) => !isTelemetry(line))
    .join('\n');

const describeProcess = ({ ending, exitCode, stderr, stdout }: StepResult): Record<string, JsonValue> => ({
  ending,
  exitCode,
  stderr: withoutTelemetry(stderr).trim(),
  stdout: parseIfJson(withoutTelemetry(stdout)),
});

/** The TypeScript application at the pinned commit, invoked the way its own scripts invoke it. */
export const referenceAdapter: Adapter = {
  id: 'reference',
  perform: (sandbox, action, { clock, timeZone }) => {
    const { home, product } = sandbox.layout;
    const bun = [INNER.bun, '--no-env-file'];
    // Without it the application writes its log inside its own checkout, which is read-only here.
    const environment = { AI_USAGE_LOG_DIR: path.posix.join(path.posix.dirname(home), 'logs'), TZ: timeZone };
    const run = (command: readonly string[], stdin?: string): Promise<StepResult> =>
      sandbox.run({
        clock,
        command,
        env: environment,
        ...(stdin === undefined ? {} : { stdin }),
        timeoutMs: ACTION_TIMEOUT_MS,
      });
    const harnessProgram = async (command: readonly string[], input?: JsonValue): Promise<JsonValue> => {
      const result = await run([...bun, ...command], input === undefined ? undefined : JSON.stringify(input));
      if (result.ending !== 'exited' || result.exitCode !== 0) {
        return { failed: describeProcess(result) };
      }
      return JSON.parse(result.stdout) as JsonValue;
    };
    const serve = async (
      server: { readonly command: readonly string[]; readonly cwd?: string; readonly env?: Record<string, string> },
      plan: {
        readonly idle?: JsonValue;
        readonly port: number;
        readonly rendezvous?: string;
        readonly requests: readonly HttpRequest[];
      },
    ): Promise<JsonValue> => {
      const running = sandbox.start({
        clock,
        command: server.command,
        ...(server.cwd === undefined ? {} : { cwd: server.cwd }),
        env: { ...environment, ...server.env },
        timeoutMs: ACTION_TIMEOUT_MS,
      });
      const responses = await harnessProgram([`${INNER.verifier}/http-client.ts`], plan as unknown as JsonValue);
      await running.signal('SIGTERM').catch(() => undefined);
      const stopped = await running.finished;
      return {
        responses: Array.isArray(responses)
          ? responses.map((response) => {
              const { body, ...rest } = response as Record<string, JsonValue>;
              return { ...rest, body: parseIfJson(String(body)) };
            })
          : responses,
        server: describeProcess(stopped),
      };
    };
    const engine = [...bun, `${product}/apps/usage-engine/src/main.ts`];
    const configuration = path.posix.join(home, '.config', 'ai-usage');
    const seams = [`${INNER.verifier}/reference-seams.ts`, product];
    switch (action.kind) {
      case 'cli':
        return run([...bun, `${product}/apps/cli/src/main.ts`, ...action.arguments]).then(describeProcess);
      case 'engine-once':
        return run([...engine, 'once', action.request]).then(describeProcess);
      case 'engine-http':
        return serve(
          { command: [...engine, 'serve', '--port', String(ENGINE_PORT)] },
          {
            idle: ENGINE_IDLE,
            port: ENGINE_PORT,
            rendezvous: `${configuration}/engine/rendezvous.json`,
            requests: action.requests,
          },
        );
      case 'web':
        return serve(
          {
            command: [...bun, `${product}/apps/web/start.mjs`],
            cwd: `${product}/apps/web`,
            env: { NODE_ENV: 'production', PORT: String(WEB_PORT) },
          },
          { port: WEB_PORT, requests: action.requests },
        );
      case 'import-quota':
        return harnessProgram([...seams, 'import-quota'], {
          dbPath: `${configuration}/usage-store.sqlite`,
          importedAt: action.importedAt,
          items: action.events,
        });
      case 'plot':
        return harnessProgram([...seams, 'plot'], { points: action.points, window: action.window });
      default:
        return harnessProgram([`${INNER.verifier}/store-dump.ts`, `${configuration}/usage-store.sqlite`]);
    }
  },
};
