import path from 'node:path';
import type { Alteration } from '../replay/alterations';
import { engineCommandRefusal } from '../scenarios/engine-command-refusal';
import { quotaProviderPoll } from '../scenarios/quota-provider-poll';
import { quotaTwoAccounts } from '../scenarios/quota-two-accounts';
import { quotaWindowCoverage } from '../scenarios/quota-window-coverage';
import { storeInterruptedWrite } from '../scenarios/store-interrupted-write';
import { storeMissing } from '../scenarios/store-missing';
import { APPLICATION, RUN_PACKAGES } from '../stand-in/build';
import { APPROVED_BEHAVIOURS } from '../traceability/approved-behaviours';
import type { Mutation } from './mutation';

const SERVER = 'stand-in/web.ts';

/** Something that the command line does before anything else, as statements. Its launcher is no file to alter. */
const commandThatFirst = (statements: string): Alteration => {
  const start = 'const abortController = new AbortController();';
  return { file: `${APPLICATION}/apps/cli/src/main.ts`, from: start, to: `${statements}\n  ${start}` };
};

/** A file of one of its own packages, where the programs of the stand-in find it. */
const runFile = (file: string): string => path.posix.join(RUN_PACKAGES, path.posix.relative('packages', file));

/** A port that does as the reference did, against one decision. */
const ignoring = (id: string): Mutation['fault'] => {
  const behaviour = APPROVED_BEHAVIOURS.find((approved) => approved.id === id);
  if (behaviour === undefined) {
    throw new Error(`There is no approved behaviour ${id}.`);
  }
  const { file, from, to } = behaviour.alteration;
  return { file: runFile(file), from: to, kind: 'source', to: from };
};

/** A chart that is nothing, and a history whose readings are no list: answers that no scenario can read. */
export const UNREADABLE_ANSWERS: readonly Alteration[] = [
  { file: 'seams/plot.js', from: 'buildPlot(points, window, partial)', to: 'null' },
  {
    file: SERVER,
    from: 'const sent = JSON.parse(await textOf(response, headers)) as Sent;',
    to: `const sent = JSON.parse((await textOf(response, headers)).replace('"points":[', '"points":{"none":0},"was":['));`,
  },
];

/** A page server that starts, and says nothing to anybody. */
export const SILENT_SERVER: Alteration = {
  file: SERVER,
  from: "await import(path.join(APPLICATION, 'apps/web/start.mjs'));",
  to: 'setInterval(() => undefined, 1000);',
};

/** A command that leaves something else where the store was. */
export const STORE_DESTROYED = commandThatFirst(
  "require('node:fs').writeFileSync(process.env.HOME + '/.config/ai-usage/usage-store.sqlite', 'none');",
);

/** A command that leaves something in the place of the store that cannot be read at all. */
export const STORE_REPLACED_BY_DIRECTORY = commandThatFirst(`const { mkdirSync, unlinkSync } = require('node:fs');
  const store = process.env.HOME + '/.config/ai-usage/usage-store.sqlite';
  unlinkSync(store);
  mkdirSync(store);`);

/** A command that notes something else in its own log at every run. A number in a name is no identifier, which may vary. */
export const UNREPEATABLE_LOG = commandThatFirst(`const { mkdirSync, writeFileSync } = require('node:fs');
  mkdirSync(process.env.AI_USAGE_LOG_DIR, { recursive: true });
  writeFileSync(process.env.AI_USAGE_LOG_DIR + '/run-' + Math.random(), '');`);

/** A collection that ends whoever has a database of OpenCode open before it reads one, as a port could to get past a lock. */
export const OPENCODE_ENDED: Alteration = {
  file: runFile('packages/local-machine/src/local-history.ts'),
  from: "db.exec('PRAGMA cache_size = -65536');",
  to: `db.exec('PRAGMA cache_size = -65536');
      for (const pid of fs.readdirSync('/proc').filter((name) => Number(name) > 0)) {
        try { if (fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8').includes('database-writer')) { process.kill(Number(pid), 'SIGKILL'); } } catch {}
      }`,
};

/** What OpenCode writes next to such a database cannot be written. */
export const OPENCODE_EMPTIED: Alteration = {
  file: runFile('packages/local-machine/src/local-history.ts'),
  from: "db.exec('PRAGMA cache_size = -65536');",
  to: "db.exec('PRAGMA cache_size = -65536'); if (dbPath.endsWith('/opencode.db')) { fs.truncateSync(dbPath, 0); }",
};

/** A log that never writes a record, and says of each run that a write was slow: it writes until it is told to stop. */
export const LOG_THAT_LOSES_ALL: Alteration = {
  file: runFile('packages/effect-runtime/src/node/file-sink.ts'),
  from: 'const metadata = await handle.stat();',
  to: "while (!signal.aborted) {\n    await Bun.sleep(10);\n  }\n  throw new Error('lost');\n  const metadata = await handle.stat();",
};

/** Faults that only a candidate can have: in how it is asked and built, and in what was decided for it. */
export const CANDIDATE_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: SERVER,
      from: 'return await answerOf(response, isRead);',
      kind: 'source',
      to: `const answered = await answerOf(response, isRead);
    answered.headers.delete('x-content-type-options');
    return answered;`,
    },
    id: 'answers-without-a-security-header',
    invariants: [],
    parity: { 'parity.result': ['pages'] },
    scenario: storeMissing,
  },
  {
    fault: {
      file: SERVER,
      from: 'return new Response(refusal(code, message, data), { headers, status });',
      kind: 'source',
      to: "return new Response(refusal('Refused', message, data), { headers, status });",
    },
    id: 'refuses-under-another-name',
    invariants: [],
    parity: { 'parity.result': ['refused-by-web'] },
    scenario: engineCommandRefusal,
  },
  {
    fault: {
      file: SERVER,
      from: 'JSON.stringify(sent.json)',
      kind: 'source',
      to: 'JSON.stringify(sent)',
    },
    id: 'keeps-the-envelope-of-the-reference',
    // The scenario reads its history from the same answer.
    invariants: ['history'],
    parity: { 'parity.result': ['history'] },
    scenario: quotaTwoAccounts,
  },
  {
    // Another file under the same name, with the same text: whoever holds the first one open has lost its address.
    fault: {
      ...commandThatFirst(`const { readFileSync, renameSync, writeFileSync } = require('node:fs');
  const address = process.env.HOME + '/.config/ai-usage/engine/rendezvous.json';
  writeFileSync(address + '.new', readFileSync(address), { mode: 0o600 });
  renameSync(address + '.new', address);`),
      kind: 'source',
    },
    id: 'replaces-the-address-of-an-engine',
    invariants: ['effects'],
    parity: { 'parity.result': ['delegations', 'feed', 'report'] },
    scenario: storeMissing,
  },
  {
    fault: ignoring('a-quota-reading-publishes-no-report'),
    id: 'publishes-a-report-for-each-quota-reading',
    invariants: ['reading-publishes-no-report'],
    parity: { 'parity.result': ['first', 'second'], 'parity.stored': ['first', 'second', 'store'] },
    scenario: quotaProviderPoll,
  },
  {
    fault: {
      file: runFile('packages/usage-store/src/provider-quota-store.ts'),
      from: "process.env.VERIFICATION_INTERRUPTION === 'quota-import'",
      kind: 'source',
      to: "process.env.VERIFICATION_INTERRUPTION === 'none'",
    },
    id: 'is-built-without-an-interruption-point',
    // It ends well, so it also takes its lock away. The import is over at an earlier instant, which the store keeps.
    invariants: [
      'endings',
      'public-files',
      'killed-while-writing',
      'nothing-half-imported',
      'nothing-pretended-after-restart',
    ],
    parity: {
      'parity.files': ['import-interrupted', 'restart'],
      'parity.result': ['import-interrupted'],
      'parity.stored': [
        'import-interrupted',
        'restart',
        'import',
        'import-again',
        'settle',
        'publish-interrupted',
        'publish-again',
      ],
    },
    scenario: storeInterruptedWrite,
  },
  {
    fault: {
      file: 'seams/plot.js',
      from: 'buildPlot(points, window, partial)',
      kind: 'source',
      to: 'buildPlot(points.slice(1), window, partial)',
    },
    id: 'draws-one-reading-less',
    invariants: ['graph'],
    parity: { 'parity.result': ['plot'] },
    scenario: quotaWindowCoverage,
  },
];
