/**
 * Records the stores of Work again, each with the writers of the reference in the order in which its module lists them:
 * `bun record-work-stores.ts <product directory>`. A run of the same writes gives the same rows.
 */
import { Database } from 'bun:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { packageManager } from '../../../package.json' with { type: 'json' };
import { drawing } from './drawn-identifiers';
import type { Row } from './projections';
import { recordedFile, storeAfter } from './recorded-store';
import { MACHINE } from './synthetic';
import { RECORDED_WORK, recordingOf } from './work-stores';
import { WRITERS, type Write } from './work-writes';

type Writer = (input: unknown) => unknown;
/** What a writer reports of something it did not take. */
const REFUSALS = ['rejected', 'skipped', 'uncertain', 'unproven'];
/** Those that draw identifiers, which import nothing else from there. */
const DRAWING = /usage-store\/src\/work-thread-(?:commands|rows)\.ts$/;

// Another version writes the same rows into other bytes.
if (packageManager !== `bun@${Bun.version}`) {
  throw new Error(`The stores are recorded with ${packageManager}, not with ${Bun.version}`);
}
const [product = ''] = process.argv.slice(2);
const load = (file: string): Promise<Record<string, Writer>> => import(path.join(product, file));
const { runPromise } = await load('node_modules/effect/dist/Effect.js');

// Every run draws the same identifiers, and a task has the one that the scenario knows it by.
Bun.plugin({
  name: 'drawn-identifiers',
  setup: ({ onLoad }) => {
    onLoad({ filter: DRAWING }, async ({ path: file }) => {
      const contents = await Bun.file(file).text();
      const drawn = JSON.stringify(path.join(import.meta.dir, 'drawn-identifiers.ts'));
      return { contents: contents.replace("'node:crypto'", drawn), loader: 'ts' };
    });
  },
});

const NO_ANALYTICS = {
  averageDurationMs: null,
  byHarness: [],
  byModel: [],
  byProvider: [],
  costPer100Lines: null,
  durationMs: 0,
  durationRows: 0,
  lineCount: 0,
  linesA: 0,
  linesD: 0,
  meanCost: 0,
  medianCost: 0,
  pricedCount: 0,
  recentSessions: 0,
  tools: 0,
  totalCost: 0,
  turns: 0,
  unpricedCount: 0,
};

/** Only of the Sessions of a report, as nothing of Work reads what stands beside them. */
const captured = ({ generatedAt, rows = null, sourceAuthorities }: Row): Row => ({
  configFingerprint: 'c'.repeat(64),
  generatedAt: generatedAt ?? null,
  projectAliases: [],
  projectGroupConfigs: [],
  rows,
  sourceAuthorities: sourceAuthorities ?? null,
  support: {
    analytics: { ...NO_ANALYTICS, sessionCount: Array.isArray(rows) ? rows.length : 0 },
    filters: { limit: null, minTokens: 0, project: null, since: null, sort: 'date' },
    generatedAt: generatedAt ?? null,
    machineFreshness: {
      kind: 'available',
      machines: [{ ...MACHINE, lastSeenAt: generatedAt ?? null }],
      observedAt: generatedAt ?? null,
      omittedMachines: 0,
      skippedRows: 0,
    },
    omittedRows: 0,
    timeZone: 'UTC',
  },
});

const written = async (dbPath: string, { draws, input, writer }: Write): Promise<Row> => {
  drawing.next = [...draws];
  const module = await load(`packages/usage-store/src/${WRITERS[writer]}.ts`);
  const run = async (name: string, asked: object): Promise<Row> =>
    (await runPromise?.(module[name]?.({ dbPath, ...asked }))) as Row;
  if (writer === 'publishServedReportRevision') {
    const { generatedAt, revision } = input;
    return run(writer, { assemble: () => captured(input), now: Date.parse(String(generatedAt)), revision });
  }
  if (writer === 'satisfyWaits') {
    const { jiraIssues, now, ...wanted } = input;
    const { candidates } = await run('queryWorkThreadWaitCandidates', wanted);
    return run('applyWorkThreadWaitObservations', { candidates, jiraIssues, machineId: MACHINE.id, now });
  }
  const { collectedAt, ...told } = input;
  return run(writer, collectedAt === undefined ? told : { ...told, collectedAt: new Date(String(collectedAt)) });
};

/** A store that has these writes behind it, as nobody has it open. */
const recorded = async (writes: readonly Write[]): Promise<Uint8Array> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'work-store-'));
  const dbPath = path.join(directory, 'usage-store.sqlite');
  try {
    await Bun.write(dbPath, storeAfter(''));
    Object.assign(drawing, { beyond: 0 });
    for (const write of writes) {
      const result = await written(dbPath, write);
      if (result.ok === false || REFUSALS.some((count) => Number(result[count] ?? 0) > 0) || drawing.next.length > 0) {
        throw new Error(`${write.writer} did not take ${JSON.stringify(write.input)}: ${JSON.stringify(result)}`);
      }
    }
    const store = new Database(dbPath);
    store.run('PRAGMA wal_checkpoint(TRUNCATE)');
    store.run('VACUUM');
    store.run('PRAGMA journal_mode = DELETE');
    const bytes = store.serialize();
    store.close();
    return bytes;
  } finally {
    await rm(directory, { recursive: true });
  }
};

const NAMES = Object.keys(RECORDED_WORK) as (keyof typeof RECORDED_WORK)[];
for (const name of NAMES) {
  await Bun.write(recordedFile(name), zstdCompressSync(await recorded(RECORDED_WORK[name]), { params: { 100: 19 } }));
}
const recordings = Object.fromEntries(NAMES.map((name) => [name, recordingOf(name)]));
await Bun.write(new URL('work-stores.json', import.meta.url), `${JSON.stringify(recordings, null, 2)}\n`);
