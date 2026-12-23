/**
 * Runs inside the materialized reference, with the pinned Bun, and prints what the reference declares at
 * run time. The modules are resolved from the reference directory given as argument, never from the checkout
 * that holds this file: that is why they are loaded dynamically.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [referenceDirectory, askedPaths = '[]'] = process.argv.slice(2);
if (referenceDirectory === undefined || !path.isAbsolute(referenceDirectory)) {
  throw new Error('Pass the absolute reference directory.');
}

const load = async (relativePath: string): Promise<Record<string, unknown>> =>
  (await import(path.join(referenceDirectory, relativePath))) as Record<string, unknown>;

type Callable = (...inputs: readonly unknown[]) => unknown;

const callable = (module: Record<string, unknown>, name: string): Callable => {
  const value = module[name];
  if (typeof value !== 'function') {
    throw new Error(`The reference exports no function ${name}.`);
  }
  return value as Callable;
};

const keysOf = (module: Record<string, unknown>, name: string): string[] => {
  const value = module[name];
  if (typeof value !== 'object' || value === null) {
    throw new Error(`The reference exports no object ${name}.`);
  }
  return Object.keys(value);
};

const [contract, procedureTable, sourceControl, sessionQueries, focusedQueries, store, database, demoPolicy, effect] =
  await Promise.all([
    load('packages/web-contract/src/contract.ts'),
    load('packages/web-contract/src/rpc-procedure-table.ts'),
    load('packages/report-core/src/source-control.ts'),
    load('packages/usage-store/src/session-query-sqlite.ts'),
    load('packages/usage-store/src/focused-report-query-sqlite.ts'),
    load('packages/usage-store/src/testing.ts'),
    load('packages/usage-store/src/reader.ts'),
    load('apps/web/src/lib/features/shell/demo-policy.server.ts'),
    import(Bun.resolveSync('effect', referenceDirectory)) as Promise<Record<string, unknown>>,
  ]);

const { Database } = await import('bun:sqlite');
const { runPromiseExit } = effect.Effect as { runPromiseExit: (program: unknown) => Promise<unknown> };

interface SchemaObject {
  readonly name: string;
  readonly type: string;
}

interface VersionGate {
  readonly reader: string;
  readonly version: number;
  readonly writer: string;
}

const FAILURE_REASON = /"reason":"([a-z-]+)"/;
const TESTED_VERSIONS = [3, 4, 5, 6] as const;

const outcomeOf = async (program: unknown): Promise<string> => {
  const text = JSON.stringify(await runPromiseExit(program));
  if (text.includes('"_tag":"Success"')) {
    return 'opened';
  }
  return FAILURE_REASON.exec(text)?.[1] ?? 'refused-without-reason';
};

/**
 * The version gate alone: a fresh store whose `user_version` is set to each value, opened by the reader and
 * then by the writer. The shapes older versions really had are separate scenarios.
 */
const probeStore = async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'inventory-store-'));
  const initialize = callable(store, 'initializeUsageStore');
  const read = callable(database, 'queryUsageStoreGenerations');
  const versionOf = (dbPath: string): number => {
    const db = new Database(dbPath, { readonly: true });
    try {
      return (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
    } finally {
      db.close();
    }
  };
  try {
    const freshPath = path.join(root, 'fresh', 'usage-store.sqlite');
    const freshOutcome = await outcomeOf(initialize({ dbPath: freshPath }));
    if (freshOutcome !== 'opened') {
      throw new Error(`The reference could not create a store: ${freshOutcome}`);
    }
    const fresh = new Database(freshPath, { readonly: true });
    const objects = fresh
      .query("SELECT type, name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
      .all() as SchemaObject[];
    const markers = fresh
      .query("SELECT key FROM usage_store_metadata WHERE key LIKE 'migration.%' ORDER BY key")
      .all() as { key: string }[];
    fresh.close();
    const gates: VersionGate[] = [];
    for (const version of TESTED_VERSIONS) {
      const dbPath = path.join(root, `version-${version}`, 'usage-store.sqlite');
      await runPromiseExit(initialize({ dbPath }));
      const db = new Database(dbPath);
      db.exec(`PRAGMA user_version = ${version}`);
      db.close();
      const reader = await outcomeOf(read({ dbPath }));
      const writer = await outcomeOf(initialize({ dbPath }));
      gates.push({ reader, version, writer: writer === 'opened' ? `opened-at-${versionOf(dbPath)}` : writer });
    }
    return { gates, markers: markers.map(({ key }) => key), objects, schemaVersion: versionOf(freshPath) };
  } finally {
    await rm(root, { force: true, recursive: true });
  }
};

const demoRouteDecision = callable(demoPolicy, 'demoRouteDecision');
const inventory = {
  demo: Object.fromEntries(
    (JSON.parse(askedPaths) as string[]).map((asked) => [asked, demoRouteDecision(asked, 'demo')]),
  ),
  procedures: callable(procedureTable, 'rpcProcedureTable')(contract.webContract),
  queries: [...keysOf(sessionQueries, 'sessionQueryReaders'), ...keysOf(focusedQueries, 'focusedReportQueryReaders')],
  sources: sourceControl.collectionSourceDefinitions,
  store: await probeStore(),
};

process.stdout.write(`${JSON.stringify(inventory)}\n`);
