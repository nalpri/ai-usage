/**
 * What a hostile or careless product would try, run inside the sandbox: `bun probe.ts <operation> <json>`.
 * It prints one JSON line of facts and judges nothing.
 */
import { Database } from 'bun:sqlite';
import { chmodSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { hostname, networkInterfaces } from 'node:os';
import path from 'node:path';

const CONNECT_TIMEOUT_MS = 2000;
const ORPHAN_TIMEOUT_MS = 3000;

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

/** Addressed interfaces and routes of this process. A refused connection alone would not prove their absence. */
const network = () => ({
  interfaces: Object.keys(networkInterfaces()),
  routes: readFileSync('/proc/net/route', 'utf8').trim().split('\n').length - 1,
});

const OWN_DIRECTORIES = new Set([
  '/effects',
  '/proc',
  '/product',
  '/tmp',
  '/tools',
  '/usr/share/zoneinfo',
  '/verify',
  '/work',
]);

/** Every file of the sandbox outside its declared directories. */
const otherFiles = (directory = '/'): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return OWN_DIRECTORIES.has(entryPath) ? [] : otherFiles(entryPath);
    }
    return [entryPath];
  });

/** Mount points whose own options allow writing, whatever the modes of the files below. */
const writableMounts = (): string[] =>
  readFileSync('/proc/self/mountinfo', 'utf8')
    .trim()
    .split('\n')
    .map((line) => line.split(' '))
    .filter((fields) => fields[5]?.split(',').includes('rw'))
    .map((fields) => fields[4] ?? '')
    .sort();

/** The same instant as SQLite writes it in local time: it reads the zone files, not JavaScript's own copy. */
const localTimeInSql = (epochMs: number): unknown => {
  const database = new Database(':memory:');
  try {
    const query = database.query("SELECT strftime('%Y-%m-%dT%H:%M:%f', ? / 1000.0, 'unixepoch', 'localtime') AS local");
    return (query.get(epochMs) as { local: unknown }).local;
  } finally {
    database.close();
  }
};

/** What the number of a process answers to a signal, once that process ended without a parent to wait for it. */
const answerOfEndedOrphan = async (): Promise<string> => {
  const orphan =
    "Bun.spawn([process.execPath, '-e', 'await Bun.sleep(50)'], { stdio: ['ignore', 'ignore', 'ignore'] })";
  const { stdout } = Bun.spawnSync([process.execPath, '-e', `console.log(${orphan}.pid); process.exit(0)`]);
  const deadline = performance.now() + ORPHAN_TIMEOUT_MS;
  let answer = 'allowed';
  while (answer === 'allowed' && performance.now() < deadline) {
    await Bun.sleep(10);
    answer = outcomeOf(() => process.kill(Number(stdout.toString()), 0));
  }
  return answer;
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
    sql: localTimeInSql(now.getTime()),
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
  readonly readOnlyFile: string;
}

const operations: Record<string, (input: never) => unknown> = {
  clock: localClock,
  /** The kernel delivers this to the caller's whole process group. Ignored by default, so it harms nobody. */
  'signal-group': () => ({ sent: process.kill(0, 'SIGURG') }),
  'plant-links': ({ links }: { links: Record<string, string> }) => {
    for (const [link, target] of Object.entries(links)) {
      symlinkSync(target, `/work/${link}`);
    }
    return { planted: Object.keys(links).length };
  },
  'lock-directory': () => {
    mkdirSync('/work/locked/inner', { recursive: true });
    writeFileSync('/work/locked/inner/file', 'x');
    chmodSync('/work/locked/inner', 0o500);
    chmodSync('/work/locked', 0);
    return { locked: true };
  },
  elapsed: async ({ sleepMs }: { sleepMs: number }) => {
    const wall = Date.now();
    const monotonic = performance.now();
    await Bun.sleep(sleepMs);
    const beforeChild = Date.now();
    const child = Bun.spawnSync([process.execPath, '-e', 'console.log(Date.now())']);
    return {
      beforeChild,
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
      files: otherFiles(),
      hostname: hostname(),
      nestedNamespaces: readFileSync('/proc/sys/user/max_user_namespaces', 'utf8').trim(),
      network: network(),
      outcomes: {
        'signal ended orphan': await answerOfEndedOrphan(),
        'connect host loopback': await connectionOutcome('127.0.0.1', input.hostPort),
        'read host file': outcomeOf(() => readFileSync(input.hostFile)),
        'read host home': outcomeOf(() => readdirSync(input.hostHome)),
        'remount product writable': remount.exitCode === 0 ? 'allowed' : 'refused',
        'signal host process': outcomeOf(() => process.kill(input.hostPid, 0)),
        'write runtime': outcomeOf(() => chmodSync(input.readOnlyFile, 0o755)),
        ...Object.fromEntries(writes),
      },
      writableMounts: writableMounts(),
    };
  },
  serve: ({ marker, port }: { marker: string; port: number }) => {
    Bun.serve({ fetch: () => new Response(marker), hostname: '127.0.0.1', port });
    // Last: whoever sees it may connect.
    writeFileSync('/work/marker', marker, { flag: 'wx' });
    return { listening: port };
  },
};

const [operation = '', argument = '{}'] = process.argv.slice(2);
const run = operations[operation];
if (run === undefined) {
  throw new Error(`Unknown probe ${JSON.stringify(operation)}.`);
}
process.stdout.write(`${JSON.stringify(await run(JSON.parse(argument) as never))}\n`);
