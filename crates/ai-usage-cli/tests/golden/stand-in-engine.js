/**
 * A stand-in for the engine that runs, which both command lines find and ask. It reads no history and writes no store: a
 * request for a report is answered with the revision that is in the store already. `make-local.js` and `compare-files.js`
 * use it. Synthetic data only.
 */
import { randomBytes } from 'node:crypto';
import { rm, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { DATABASE, NOW, root, run } from './report-stores.js';

const load = (file) => import(path.join(root, file));
const [server, rendezvous, contracts, { createUsageEngineBearerToken, usageEngineTargetIdFor }, fixtures, reader] =
  await Promise.all([
    load('apps/usage-engine/src/control-server.ts'),
    load('apps/usage-engine/src/rendezvous-file.ts'),
    load('packages/usage-engine-control/src/contracts.ts'),
    load('packages/usage-engine-control/src/rendezvous.ts'),
    load('packages/usage-engine-control/src/test-fixtures.ts'),
    load('packages/usage-store/src/reader.ts'),
  ]);

const instanceId = fixtures.fixtureInstanceId;
const READ = { availability: 'detected', lastOutcome: 'success', policy: 'enabled', reason: { code: 'none' } };

/** What the engine says of each source that a report was asked for. `changes` are by the id of the source. */
export const sourcesOf = ({ harness, includeCursor }, changes = {}) =>
  contracts.usageEngineReportSourceIdsFor({ harness, includeCursor }).map((id) => ({
    ...fixtures.fixtureSourceControl().sources.find((source) => source.id === id),
    ...READ,
    ...changes[id],
  }));

/** A completion for the command with this id. */
export const completionOf = (command, commandId, changes) => ({
  command: command.command,
  commandId,
  completedAt: NOW,
  output: {
    kind: 'collection',
    publication: { publishedAt: NOW, revision: 'revision-1' },
    sources: sourcesOf(command, changes),
  },
  state: 'succeeded',
});

/** What an engine says that is started for this one command. `<command>` stands for the id of the command. */
export const outcomeOf = (command, changes) => ({
  completion: completionOf(command, '<command>', changes),
  instanceId,
  kind: 'command-completed',
  protocolVersion: contracts.USAGE_ENGINE_PROTOCOL_VERSION,
  status: STATUS,
});

export const STATUS = { ...fixtures.fixtureStatus(), storeSchemaVersion: reader.USAGE_STORE_SCHEMA_VERSION };

const OWN_NAME = /"snapshotId": "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"/;
const TEMPORARY = /\.\d+\.[0-9a-f]{8}-[0-9a-f-]{27}\.tmp/g;
const PERMISSIONS = 0o777;

/** The answer to a line, with the text and the permissions of the file that it wrote, if any. The file is taken away. */
export const runForFile = async (program, home, line, zone) => {
  const { stderr, ...rest } = await run(program, home, line, zone);
  const answer = { ...rest, stderr: stderr.replaceAll(TEMPORARY, '.<process>.<id>.tmp') };
  const name = line[0] === 'snapshot' ? line[line.indexOf('--out') + 1] : undefined;
  const file = path.resolve(home, name ?? '');
  if (name === undefined || !(await Bun.file(file).exists())) {
    return answer;
  }
  const written = await Bun.file(file).text();
  const text = written
    .replace(OWN_NAME, '"snapshotId": "<id>"')
    .replace(`"hostname": ${JSON.stringify(hostname())}`, '"hostname": "<host>"');
  const { mode } = await stat(file);
  await rm(file);
  // biome-ignore lint/suspicious/noBitwiseOperators: the permissions are the low bits
  return { ...answer, written: `${(mode & PERMISSIONS).toString(8)} ${text}` };
};

/** Serves the store of this home until it is disposed of, and tells each command that it is given. */
export const standIn = (changes, tell, complete = completionOf) => {
  const events = [];
  let hasEnded = false;
  let sequence = 0;
  let wake = () => undefined;
  const runtime = {
    cancelCommand: () => Promise.reject(new Error('Nobody cancels here.')),
    async *changes() {
      while (!hasEnded) {
        while (events.length > 0) {
          yield events.shift();
        }
        await new Promise((resolve) => {
          wake = resolve;
        });
      }
    },
    executeCommand: (command, commandId) => {
      tell(command);
      sequence += 1;
      events.push({
        completion: complete(command, commandId, changes),
        event: 'command-completed',
        eventId: `completion:${sequence}`,
        instanceId,
        sequence,
      });
      setTimeout(() => wake(), 0);
      const protocolVersion = contracts.USAGE_ENGINE_PROTOCOL_VERSION;
      return Promise.resolve({ admission: 'accepted', commandId, instanceId, ok: true, protocolVersion });
    },
    status: () => Promise.resolve(STATUS),
  };
  const token = createUsageEngineBearerToken(randomBytes(32).toString('hex'));
  const finish = () => {
    hasEnded = true;
    wake();
  };
  return { finish, runtime, token };
};

export const startEngine = async (home, changes, tell = () => undefined) => {
  const { finish, runtime, token } = standIn(changes, tell);
  const { dispose, port } = await server.startUsageEngineControlServer({ runtime, token });
  const published = await rendezvous.publishUsageEngineRendezvous({
    instanceId,
    port,
    stateDirectory: path.join(home, '.config/ai-usage/engine'),
    targetId: usageEngineTargetIdFor({
      configCwd: path.join(home, 'installation'),
      databasePath: path.join(home, DATABASE),
    }),
    token,
  });
  return async () => {
    await published.remove();
    // The server waits for the last event before it stops.
    finish();
    await dispose();
  };
};
