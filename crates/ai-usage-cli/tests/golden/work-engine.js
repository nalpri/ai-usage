/** An in-memory control server, with the TypeScript delegation service or an exceptional completion. */
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { Effect } from 'effect';
import { DATABASE } from './report-stores.js';
import { STATUS, standIn } from './stand-in-engine.js';

const reference = (name) => import(path.resolve(import.meta.dir, '../../../..', name));
const { createUsageEngineControlHandler } = await reference('apps/usage-engine/src/control-server.ts');
const { publishUsageEngineRendezvous } = await reference('apps/usage-engine/src/rendezvous-file.ts');
const { createLocalHistoryStorage } = await reference('packages/local-machine/src/local-history.ts');
const { usageEngineTargetIdFor } = await reference('packages/usage-engine-control/src/rendezvous.ts');
const { createDelegationService } = await reference('packages/usage-engine-runtime/src/delegation.ts');
const { initializeUsageStore } = await reference('packages/usage-store/src/testing.ts');

const execute = async (command) => {
  const root = await mkdtemp(path.join(process.cwd(), 'service-'));
  const dbPath = path.join(root, 'store/usage.sqlite');
  await mkdir(path.dirname(dbPath), { mode: 0o700 });
  await Effect.runPromise(initializeUsageStore({ dbPath }));
  let id = 0;
  const engine = createDelegationService({
    dbPath,
    machine: () => ({ id: 'desk', label: 'Fixture' }),
    adapters: [],
    newId: () => `80000000-0000-4000-8000-${String(++id).padStart(12, '0')}`,
    privateRoot: root,
    storage: createLocalHistoryStorage(root),
  });
  const run = { source: null, startedAt: new Date().toISOString() };
  if (command.command === 'qualify-delegation') {
    return await engine.qualify(command, run);
  }
  if (command.command === 'start-delegation') {
    return await engine.start(command);
  }
  return await engine.cancel(command);
};

export const install = async () => {
  let reply = await Bun.file('reply.json').json();
  const live = reply === 'engine';
  const keep = (command) => writeFileSync('asked.json', JSON.stringify(command));
  const { runtime, token, finish } = standIn({}, keep, (command, commandId) => ({
    command: command.command,
    commandId,
    completedAt: new Date().toISOString(),
    ...reply,
  }));
  if (live) {
    const send = runtime.executeCommand;
    runtime.executeCommand = async (command, id) => {
      reply = { state: 'succeeded', output: await execute(command) };
      writeFileSync('actual.json', JSON.stringify(reply));
      return await send(command, id);
    };
  }
  const stateDirectory = path.join(process.cwd(), randomUUID());
  process.env.AI_USAGE_ENGINE_STATE_DIR = stateDirectory;
  await publishUsageEngineRendezvous({
    instanceId: STATUS.instanceId,
    port: 12_345,
    stateDirectory,
    targetId: usageEngineTargetIdFor({
      configCwd: process.env.AI_USAGE_ROOT_DIR,
      databasePath: path.resolve(DATABASE),
    }),
    token,
  });
  const handler = createUsageEngineControlHandler({ runtime, token });
  globalThis.fetch = (url, options) => handler.handle(new Request(url, options), '127.0.0.1');
  process.once('beforeExit', () => {
    finish();
    return handler.dispose();
  });
};
