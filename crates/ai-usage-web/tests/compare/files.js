/**
 * Asks the TypeScript application and the Rust server for the file that another machine takes in, over stores that chance
 * decides:
 *
 *   SEED=<whole number> COUNT=<whole number> bun files.js <directory for the stores> <the Rust server>
 *
 * The two files have to be the same text but for the moment they were made. The report goes to the output as one line of
 * JSON.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { randomOf } from './random.js';
import { storeSessions } from './stored-sessions.js';

const root = path.resolve(import.meta.dir, '../../../..');
const { handleManualMergeDownloadEndpoint } = await import(
  path.join(root, 'apps/web/src/lib/features/sync/server/manual-merge-endpoints.server.ts')
);
// It tells the cause of every refusal.
console.error = () => undefined;

const ADDRESS = '/api/manual-merge/download';
const HEADERS = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };
const MOMENT_IN_NAME = /\d{4}-\d\d-\d\dT[\d-]+Z/;
const MOMENT = /"generatedAt": "[^"]*"/;
/** Enough to see what is wrong. */
const TOLD = 6;
const AROUND = 100;

const [directory, program] = process.argv.slice(2);
const [seed, count] = [Number(process.env.SEED), Number(process.env.COUNT)];

const readable = async (response) => ({
  name: response.headers.get('content-disposition')?.replace(MOMENT_IN_NAME, '<moment>'),
  status: response.status,
  text: (await response.text()).replace(MOMENT, '<moment>'),
  type: response.headers.get('content-type'),
});

const fromTypeScript = async (store) => {
  process.env.AI_USAGE_DATABASE_PATH = store;
  const host = '127.0.0.1:3000';
  const request = new Request(`http://${host}${ADDRESS}`, { headers: { ...HEADERS, host }, method: 'POST' });
  return await readable(await handleManualMergeDownloadEndpoint(request, 'live'));
};

/** A port that was free a moment ago. */
const freePort = async () => {
  const listener = Bun.serve({ fetch: () => new Response(''), hostname: '127.0.0.1', port: 0 });
  const { port } = listener;
  await listener.stop(true);
  return port;
};

const fromRust = async (store) => {
  const port = await freePort();
  const server = Bun.spawn([program], {
    env: { ...process.env, AI_USAGE_DATABASE_PATH: store, PORT: String(port) },
    stderr: 'ignore',
    stdout: 'pipe',
  });
  try {
    // It says so when it listens.
    await server.stdout.getReader().read();
    return await readable(await fetch(`http://127.0.0.1:${port}${ADDRESS}`, { headers: HEADERS, method: 'POST' }));
  } finally {
    server.kill();
    await server.exited;
  }
};

const differenceOf = (reference, candidate) => {
  const member = Object.keys(reference).find((key) => reference[key] !== candidate[key]);
  if (member !== 'text') {
    return `${member}: TypeScript ${reference[member]}, Rust ${candidate[member]}`;
  }
  const { text } = reference;
  const other = candidate.text;
  let place = 0;
  while (text[place] === other[place]) {
    place += 1;
  }
  const near = (whole) => JSON.stringify(whole.slice(Math.max(0, place - AROUND), place + AROUND));
  return `at character ${place}\n  TypeScript ${near(text)}\n  Rust       ${near(other)}`;
};

const report = { asked: 0, sessions: 0, told: [] };
for (let number = 0; number < count; number += 1) {
  const home = path.join(directory, String(number));
  mkdirSync(home, { mode: 0o700, recursive: true });
  const store = path.join(home, 'usage-store.sqlite');
  await storeSessions(store, seed + number, randomOf(seed, number));
  const [reference, candidate] = [await fromTypeScript(store), await fromRust(store)];
  report.asked += 1;
  report.sessions += reference.text.split('"rowKey"').length - 1;
  if (!Bun.deepEquals(reference, candidate) && report.told.length < TOLD) {
    report.told.push(`store ${number}, ${differenceOf(reference, candidate)}`);
  }
}
console.log(JSON.stringify(report));
