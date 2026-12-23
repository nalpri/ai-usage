import { cliPortableFiles } from '../scenarios/cli-portable-files';
import { cliRefusedLines } from '../scenarios/cli-refused-lines';
import { cliReports } from '../scenarios/cli-reports';
import { cliStoredLookups } from '../scenarios/cli-stored-lookups';
import { cliWorkContext } from '../scenarios/cli-work-context';
import type { Mutation } from './mutation';

const APPLICATION = 'apps/cli/src/app.ts';
const LINE = 'apps/cli/src/cli.ts';
const REPORT = 'apps/cli/src/report.ts';
const CONTEXT = 'packages/report-data/src/work-context-read.ts';
const SNAPSHOT = 'packages/report-core/src/snapshot.ts';

/** What a person or a script would notice of a command line that does otherwise. */
export const CLI_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: LINE,
      from: 'if (rest.length) {\n        return yield* Effect.fail(cliArgumentError(`Unknown option for machine set-label',
      kind: 'source',
      to: 'if (false) {\n        return yield* Effect.fail(cliArgumentError(`Unknown option for machine set-label',
    },
    id: 'word-too-many-is-dropped',
    invariants: ['endings', 'public-files', 'reasons', 'effects'],
    parity: { 'parity.files': ['refused'], 'parity.result': ['refused'], 'parity.stored': ['refused', 'help'] },
    scenario: cliRefusedLines,
  },
  {
    fault: {
      file: APPLICATION,
      from: 'formatDefect(error)}`).pipe(Effect.as(1)),\n  ),',
      kind: 'source',
      to: 'formatDefect(error)}`).pipe(Effect.as(0)),\n  ),',
    },
    id: 'refused-line-reports-success',
    invariants: ['endings'],
    parity: { 'parity.result': ['refused'] },
    scenario: cliRefusedLines,
  },
  {
    fault: {
      file: 'packages/report-core/src/report-data.ts',
      from: 'const tableRows = options.limit',
      kind: 'source',
      to: 'if (options.limit) { filteredRows.length = Math.min(filteredRows.length, options.limit); }\n  const tableRows = options.limit',
    },
    id: 'short-table-counts-only-what-it-shows',
    invariants: ['selections', 'table'],
    parity: { 'parity.result': ['stored', 'selected'] },
    scenario: cliReports,
  },
  {
    fault: {
      file: 'apps/cli/src/render/analytics.ts',
      from: 'if (!includesUnpriced) {',
      kind: 'source',
      to: 'if (!includesUnpriced || knownCost > 0) {',
    },
    id: 'unknown-price-counts-as-nothing',
    invariants: ['table'],
    parity: { 'parity.result': ['stored'] },
    scenario: cliReports,
  },
  {
    fault: {
      file: REPORT,
      from: "args.format === 'json' || args.format === 'csv' ? renderWarnings(warnings) : ''",
      kind: 'source',
      to: "''",
    },
    id: 'data-hides-what-was-not-found',
    invariants: ['fresh'],
    parity: { 'parity.result': ['fresh', 'beside-engine'] },
    scenario: cliReports,
  },
  {
    fault: {
      file: APPLICATION,
      from: 'fs.chmodSync(filePath, 0o600);',
      kind: 'source',
      to: 'fs.chmodSync(filePath, 0o644);',
    },
    id: 'export-is-readable-by-everybody',
    invariants: ['public-files'],
    parity: { 'parity.files': ['export'] },
    scenario: cliPortableFiles,
  },
  {
    fault: {
      file: SNAPSHOT,
      from: 'if (!existing || generatedAt >= existing.generatedAt) {\n        byKey.set(key, { snapshotIndex,',
      kind: 'source',
      to: '{\n        byKey.set(key, { snapshotIndex,',
    },
    id: 'last-file-named-wins',
    invariants: ['merged'],
    parity: { 'parity.result': ['merge'] },
    scenario: cliPortableFiles,
  },
  {
    fault: {
      file: 'packages/report-core/src/provider-status.ts',
      from: 'ageMs > LIVE_PROVIDER_STATUS_MAX_AGE_MS',
      kind: 'source',
      to: 'ageMs > 100 * LIVE_PROVIDER_STATUS_MAX_AGE_MS',
    },
    id: 'aged-quota-passes-for-a-recent-one',
    invariants: ['quota'],
    parity: { 'parity.result': ['questions'] },
    scenario: cliStoredLookups,
  },
  {
    fault: {
      file: 'packages/usage-engine-runtime/src/live.ts',
      from: 'await writeMachine(nextMachine);',
      kind: 'source',
      to: 'await writeMachine(previousMachine);',
    },
    id: 'new-name-is-forgotten',
    invariants: ['public-files', 'machine'],
    parity: {
      'parity.files': ['rename', 'beside-engine'],
      'parity.result': ['questions', 'beside-engine'],
      'parity.stored': ['quota', 'beside-engine'],
    },
    scenario: cliStoredLookups,
  },
  {
    fault: {
      file: LINE,
      from: '...(sinceDays === undefined ? {} : { sinceDays }) } };',
      kind: 'source',
      to: '} };',
    },
    id: 'number-of-days-is-not-passed-on',
    invariants: ['found'],
    parity: { 'parity.result': ['questions'] },
    scenario: cliWorkContext,
  },
  {
    fault: {
      file: 'packages/usage-store/src/work-session-scope.ts',
      from: 'return [target, ',
      kind: 'source',
      to: 'if (target) {\n        return [target, target, target];\n      }\n      return [target, ',
    },
    id: 'checkout-is-found-by-how-it-begins',
    invariants: ['found'],
    parity: { 'parity.result': ['questions'] },
    scenario: cliWorkContext,
  },
  {
    fault: {
      file: CONTEXT,
      from: 'sessions: lists.sessions.slice(0, limits.sessions)',
      kind: 'source',
      to: 'sessions: []',
    },
    id: 'work-is-without-its-sessions',
    invariants: ['found', 'table'],
    parity: { 'parity.result': ['questions'] },
    scenario: cliWorkContext,
  },
  {
    fault: {
      file: CONTEXT,
      from: 'threads: lists.threads.slice(0, limits.threads)',
      kind: 'source',
      to: 'threads: []',
    },
    id: 'work-is-without-its-tasks',
    invariants: ['found', 'table'],
    parity: { 'parity.result': ['questions'] },
    scenario: cliWorkContext,
  },
  {
    fault: {
      file: 'packages/local-collectors/src/private-storage.ts',
      from: "fs.closeSync(fs.openSync(filePath, 'wx', privateFileMode));",
      kind: 'source',
      to: "fs.closeSync(fs.openSync(filePath, 'wx', 0o644));",
    },
    // What the cache holds is this implementation's own affair, and who may read it is not.
    id: 'cache-is-readable-by-everybody',
    invariants: ['unsound-stores'],
    parity: { 'parity.stored': ['fresh', 'stored', 'selected'] },
    scenario: cliReports,
  },
  {
    fault: {
      file: 'packages/local-collectors/src/private-storage.ts',
      from: 'fs.chmodSync(filePath, privateFileMode);\n    }\n  } catch',
      kind: 'source',
      to: 'fs.chmodSync(filePath, 0o644);\n    }\n  } catch',
    },
    // The other kind of cache, which is a file of JSON.
    id: 'cache-of-json-is-readable-by-everybody',
    invariants: ['unsound-stores'],
    parity: { 'parity.stored': ['fresh', 'stored', 'selected', 'beside-engine'] },
    scenario: cliReports,
  },
];
