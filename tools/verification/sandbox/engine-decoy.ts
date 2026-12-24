/**
 * Runs one command beside an engine that is not one: `bun engine-decoy.ts <installation> <port> <database>
 * <milliseconds> <command…>`. It publishes the address a client of the engine looks for, as the private protocol
 * writes it, accepts connections and answers none. The command has its standard input. Prints how the command ended, at the latest after the time given,
 * how many connections came and what became of the address, which only its engine may touch, and of the directory it is
 * in. It runs none of the product's own code, which an implementation may not have.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';

const PROTOCOL_VERSION = 5;
/** As much as a command may print that runs without a decoy. */
const OUTPUT_LIMIT_BYTES = 4 * 1024 * 1024;

const [installation = '', port = '', databasePath = '', timeoutMs = '', ...command] = process.argv.slice(2);

let connections = 0;
const server = createServer((socket) => {
  connections += 1;
  socket.on('error', () => undefined);
  socket.destroy();
});
await new Promise<void>((resolve) => {
  server.listen({ host: '127.0.0.1', port: Number(port) }, resolve);
});
const stateDirectory = path.join(path.dirname(databasePath), 'engine');
const hadStateDirectory = existsSync(stateDirectory);
const rendezvous = path.join(stateDirectory, 'rendezvous.json');
const published = {
  instanceId: crypto.randomUUID(),
  port: Number(port),
  protocolVersion: PROTOCOL_VERSION,
  // A client looks no further when the engine serves another installation or another store.
  targetId: createHash('sha256')
    .update(JSON.stringify([databasePath, installation]))
    .digest('hex'),
  token: 'A'.repeat(43),
};
await mkdir(stateDirectory, { mode: 0o700, recursive: true });
const address = `${JSON.stringify(published)}\n`;
await writeFile(rendezvous, address, { flag: 'wx', mode: 0o600 });

/** Which file is there, what it holds and when it was last touched. Reading it leaves all of that as it is. */
const describeAddress = async (): Promise<string | undefined> => {
  const stats = await lstat(rendezvous, { bigint: true }).catch(() => undefined);
  if (stats === undefined) {
    return;
  }
  const isReadable = stats.isFile() && stats.size === BigInt(Buffer.byteLength(address));
  const content = isReadable ? await readFile(rendezvous, 'utf8').catch(() => null) : null;
  return JSON.stringify([stats.dev, stats.ino, stats.mode, stats.size, stats.ctimeNs, content].map(String));
};
/** Which directory holds the address, and who may put another one there. */
const describeDirectory = async (): Promise<string> => {
  const stats = await lstat(stateDirectory, { bigint: true }).catch(() => undefined);
  return stats === undefined ? 'removed' : [stats.dev, stats.ino, stats.mode].map(String).join();
};
const untouched = await describeAddress();
const directoryBefore = await describeDirectory();

/** What a command printed until it was over. A process it leaves behind may hold the stream open for ever. */
const readLimited = async (
  stream: ReadableStream<Uint8Array>,
  isOver: Promise<null>,
  onOverflow: () => void,
): Promise<string> => {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  let room = OUTPUT_LIMIT_BYTES;
  for (;;) {
    const next = await Promise.race([reader.read(), isOver]);
    if (next === null || next.value === undefined) {
      return Buffer.concat(chunks).toString('utf8');
    }
    if (next.value.byteLength > room) {
      onOverflow();
    }
    chunks.push(next.value.subarray(0, room));
    room = Math.max(0, room - next.value.byteLength);
  }
};

/** How the command ended. One that cannot be started ends as it does under a shell. */
const run = async () => {
  let child: Bun.Subprocess<'inherit', 'pipe', 'pipe'>;
  try {
    child = Bun.spawn(command, { stderr: 'pipe', stdin: 'inherit', stdout: 'pipe' });
  } catch {
    return { ending: 'exited', exitCode: 127, stderr: `${command[0]} cannot be started.\n`, stdout: '' };
  }
  let stoppedFor: 'output-limit' | 'timeout' | undefined;
  const { promise: isOver, resolve: giveUp } = Promise.withResolvers<null>();
  const stop = (reason: 'output-limit' | 'timeout') => (): void => {
    stoppedFor ??= reason;
    child.kill('SIGKILL');
    giveUp(null);
  };
  const deadline = setTimeout(stop('timeout'), Number(timeoutMs));
  const [stdout, stderr] = await Promise.all([
    readLimited(child.stdout, isOver, stop('output-limit')),
    readLimited(child.stderr, isOver, stop('output-limit')),
    child.exited,
  ]);
  clearTimeout(deadline);
  const { exitCode } = child;
  const ended = exitCode === null ? 'signalled' : 'exited';
  return { ending: stoppedFor ?? ended, exitCode: stoppedFor === undefined ? exitCode : null, stderr, stdout };
};

const result = await run();
const found = await describeAddress();
const changed = found === undefined ? 'removed' : 'replaced';
const directory = (await describeDirectory()) === directoryBefore ? 'untouched' : 'directory-changed';
const engineAddress = found === untouched ? directory : changed;
// Whatever is there now, so that the next decoy finds none. What became of the address is told instead of shown.
await rm(rendezvous, { force: true, recursive: true }).catch(() => undefined);
if (!hadStateDirectory) {
  // Made for this decoy alone. With anything of the command in it, it stays, and shows.
  await rmdir(stateDirectory).catch(() => undefined);
}
// Once all of it is written: what a command prints may be more than a pipe takes at once.
process.stdout.write(`${JSON.stringify({ connections, engineAddress, ...result })}\n`, () => process.exit(0));
