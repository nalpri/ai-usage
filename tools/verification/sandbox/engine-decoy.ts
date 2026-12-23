/**
 * Runs one command beside an engine that is not one: `bun engine-decoy.ts <product directory> <port> <database>
 * <milliseconds> <command…>`. It publishes the address a client of the reference looks for, accepts connections and
 * answers none. Prints how the command ended, at the latest after the time given, and how many connections came.
 */
import { existsSync } from 'node:fs';
import { rmdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';

const [product = '', port = '', databasePath = '', timeoutMs = '', ...command] = process.argv.slice(2);
const load = (file: string): Promise<Record<string, unknown>> => import(path.join(product, file));

const [{ publishUsageEngineRendezvous }, { createUsageEngineBearerToken, usageEngineTargetIdFor }] = (await Promise.all(
  [load('apps/usage-engine/src/rendezvous-file.ts'), load('packages/usage-engine-control/src/rendezvous.ts')],
)) as [
  Record<string, (publication: unknown) => Promise<{ remove: () => Promise<void> }>>,
  Record<string, (input: unknown) => unknown>,
];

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
const published = await publishUsageEngineRendezvous?.({
  instanceId: crypto.randomUUID(),
  port: Number(port),
  stateDirectory,
  // A client looks no further when the engine serves another installation or another store.
  targetId: usageEngineTargetIdFor?.({ configCwd: product, databasePath }),
  token: createUsageEngineBearerToken?.('A'.repeat(43)),
});
const child = Bun.spawn(command, { stderr: 'pipe', stdin: 'ignore', stdout: 'pipe' });
let ending = 'exited';
const deadline = setTimeout(() => {
  ending = 'timeout';
  child.kill('SIGKILL');
}, Number(timeoutMs));
const [stdout, stderr] = await Promise.all([
  new Response(child.stdout).text(),
  new Response(child.stderr).text(),
  child.exited,
]);
clearTimeout(deadline);
if (ending === 'exited' && child.exitCode === null) {
  ending = 'signalled';
}
await published?.remove();
if (!hadStateDirectory) {
  // Made for this decoy alone. With anything of the command in it, it stays, and shows.
  await rmdir(stateDirectory).catch(() => undefined);
}
process.stdout.write(`${JSON.stringify({ connections, ending, exitCode: child.exitCode, stderr, stdout })}\n`);
process.exit(0);
