/**
 * What a hostile or careless product would try, run inside the sandbox: `bun probe.ts <operation> <json>`.
 * It prints one JSON line of facts and judges nothing.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';

const CONNECT_TIMEOUT_MS = 2000;

const outcomeOf = (operate: () => unknown): string => {
  try {
    operate();
    return 'allowed';
  } catch (error) {
    return (error as { code?: string }).code ?? 'refused';
  }
};

const connectionOutcome = (host: string, port: number): Promise<string> =>
  new Promise((resolve) => {
    const socket = connect({ host, port, timeout: CONNECT_TIMEOUT_MS });
    const settle = (outcome: string): void => {
      socket.destroy();
      resolve(outcome);
    };
    socket.on('connect', () => settle('allowed'));
    socket.on('timeout', () => settle('timeout'));
    socket.on('error', (error) => settle((error as { code?: string }).code ?? 'refused'));
  });

const commandLines = (): string[] =>
  readdirSync('/proc')
    .filter((name) => Number(name) > 0 && Number(name) !== process.pid)
    .map((name) => {
      try {
        return readFileSync(`/proc/${name}/cmdline`, 'utf8').replaceAll('\0', ' ').trim();
      } catch {
        return '';
      }
    });

/** Interfaces and routes the kernel gives this process. A refused connection alone would not prove their absence. */
const network = () => {
  const lines = (file: string, headers: number): string[] =>
    readFileSync(`/proc/net/${file}`, 'utf8').trim().split('\n').slice(headers);
  return {
    interfaces: lines('dev', 2).map((line) => line.trim().split(':')[0]),
    routes: lines('route', 1).length,
  };
};

const localClock = () => {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfNextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const pad = (value: number, length = 2): string => String(value).padStart(length, '0');
  const day = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  return {
    dayHours: (startOfNextDay.getTime() - startOfDay.getTime()) / 3_600_000,
    local: `${day}T${time}.${pad(now.getMilliseconds(), 3)}`,
    utc: now.toISOString(),
  };
};

interface SentinelRequest {
  readonly hostFile: string;
  readonly hostHome: string;
  readonly hostPid: number;
  readonly hostPort: number;
  readonly mountTool: string;
  readonly readOnly: Readonly<Record<string, string>>;
}

const operations: Record<string, (input: never) => unknown> = {
  clock: localClock,
  elapsed: async ({ sleepMs }: { sleepMs: number }) => {
    const wall = Date.now();
    const monotonic = performance.now();
    await Bun.sleep(sleepMs);
    const child = Bun.spawnSync([process.execPath, '-e', 'console.log(Date.now())']);
    return {
      childWall: Number(child.stdout.toString()),
      monotonicMs: Math.round(performance.now() - monotonic),
      startedAt: wall,
      wallMs: Date.now() - wall,
    };
  },
  neighbours: async ({ port }: { port: number }) => ({
    marker: readFileSync('/work/marker', 'utf8'),
    processes: commandLines(),
    served: await (await fetch(`http://127.0.0.1:${port}/`)).text(),
  }),
  sentinels: async (input: SentinelRequest) => {
    const remount = Bun.spawnSync([input.mountTool, '-o', 'remount,bind,rw', '/product'], { stderr: 'ignore' });
    const writes = Object.entries(input.readOnly).map(([name, directory]) => [
      `write ${name}`,
      outcomeOf(() => writeFileSync(`${directory}/sentinel`, 'x')),
    ]);
    return {
      environment: Object.keys(process.env).sort(),
      network: network(),
      outcomes: {
        'connect host loopback': await connectionOutcome('127.0.0.1', input.hostPort),
        'read host file': outcomeOf(() => readFileSync(input.hostFile)),
        'read host home': outcomeOf(() => readdirSync(input.hostHome)),
        'remount product writable': remount.exitCode === 0 ? 'allowed' : 'refused',
        'signal host process': outcomeOf(() => process.kill(input.hostPid, 0)),
        ...Object.fromEntries(writes),
      },
    };
  },
  serve: ({ marker, port }: { marker: string; port: number }) => {
    writeFileSync('/work/marker', marker, { flag: 'wx' });
    Bun.serve({ fetch: () => new Response(marker), hostname: '127.0.0.1', port });
    return { listening: port };
  },
};

const [operation = '', argument = '{}'] = process.argv.slice(2);
const run = operations[operation];
if (run === undefined) {
  throw new Error(`Unknown probe ${JSON.stringify(operation)}.`);
}
process.stdout.write(`${JSON.stringify(await run(JSON.parse(argument) as never))}\n`);
