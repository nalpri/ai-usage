/**
 * Runs one command beside an engine that is not one: `bun engine-decoy.ts <installation> <port> <database>
 * <milliseconds> <command…>`. It publishes the address a client of the engine looks for, as the private protocol
 * writes it, accepts connections and answers none. Prints how the command ended, at the latest after the time given,
 * and how many connections came. It runs none of the product's own code, which an implementation may not have.
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';

const PROTOCOL_VERSION = 5;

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
await writeFile(rendezvous, `${JSON.stringify(published)}\n`, { flag: 'wx', mode: 0o600 });

/** How the command ended. One that cannot be started ends as it does under a shell. */
const run = async () => {
  let child: Bun.Subprocess<'ignore', 'pipe', 'pipe'>;
  try {
    child = Bun.spawn(command, { stderr: 'pipe', stdin: 'ignore', stdout: 'pipe' });
  } catch {
    return { ending: 'exited', exitCode: 127, stderr: `${command[0]} cannot be started.\n`, stdout: '' };
  }
  let isOver = false;
  const deadline = setTimeout(() => {
    isOver = true;
    child.kill('SIGKILL');
  }, Number(timeoutMs));
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  clearTimeout(deadline);
  const { exitCode } = child;
  const ended = exitCode === null ? 'signalled' : 'exited';
  return { ending: isOver ? 'timeout' : ended, exitCode, stderr, stdout };
};

const result = await run();
await rm(rendezvous);
if (!hadStateDirectory) {
  // Made for this decoy alone. With anything of the command in it, it stays, and shows.
  await rmdir(stateDirectory).catch(() => undefined);
}
process.stdout.write(`${JSON.stringify({ connections, ...result })}\n`);
process.exit(0);
