import { configEffectiveValues } from '../scenarios/config-effective-values';
import { configInvalidValues } from '../scenarios/config-invalid-values';
import type { Mutation } from './mutation';

const CONFIGURATION = 'packages/local-machine/src/machine-config.ts';

/** A line that is no part of what a command answers. */
const HOME_FILE_AS_TELEMETRY =
  "JSON.stringify({ event: 'wide-event', read: require('node:fs').readFileSync(process.env.HOME + '/.config/ai-usage/config.json', 'utf8') })";
/** Tells the log what a configuration holds. */
const logged = (value: string): string =>
  `fs.appendFileSync(path.join(process.env.AI_USAGE_LOG_DIR ?? '.', 'refused.ndjson'), JSON.stringify(${value}));`;
const UNUSABLE = 'throw new Error(invalidAiUsageConfigMessage(filePath));';

/** Settings that are read, combined or written otherwise than their owner wrote them. */
export const CONFIG_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: CONFIGURATION,
      from: 'try: () => mergeAiUsageConfig(homeConfig, repoConfig)',
      kind: 'source',
      to: 'try: () => mergeAiUsageConfig(repoConfig, homeConfig)',
    },
    id: 'home-directory-has-the-last-word',
    invariants: ['both-files', 'after-the-import', 'after-changes-at-once'],
    parity: {
      'parity.result': ['fresh', 'after-import', 'after'],
      'parity.stored': ['fresh', 'import', 'after-import', 'at-once', 'after'],
    },
    scenario: configEffectiveValues,
  },
  {
    fault: {
      file: 'packages/usage-engine-runtime/src/source-adapters.ts',
      from: 'path.resolve(configCwd, value) : value',
      kind: 'source',
      to: 'path.resolve(value) : value',
    },
    id: 'relative-path-starts-where-the-command-does',
    invariants: ['both-files', 'after-the-import', 'after-changes-at-once'],
    parity: {
      'parity.result': ['fresh', 'after-import', 'after'],
      'parity.stored': ['fresh', 'import', 'after-import', 'at-once', 'after'],
    },
    scenario: configEffectiveValues,
  },
  {
    fault: {
      file: CONFIGURATION,
      from: 'const next = parseAiUsageConfig(await update(current), filePath);',
      kind: 'source',
      to: 'const { unheardOf: _, ...next } = parseAiUsageConfig(await update(current), filePath) as any;',
    },
    id: 'unknown-setting-is-dropped',
    invariants: ['public-files'],
    parity: { 'parity.files': ['at-once'], 'parity.stored': ['at-once', 'after'] },
    scenario: configEffectiveValues,
  },
  {
    fault: {
      file: CONFIGURATION,
      from: 'await update(current)',
      kind: 'source',
      to: 'await update(((globalThis as any).firstRead ??= current))',
    },
    id: 'change-is-made-to-what-was-read-first',
    invariants: ['public-files', 'after-changes-at-once'],
    parity: {
      'parity.files': ['at-once'],
      'parity.result': ['after'],
      'parity.stored': ['at-once', 'after'],
    },
    scenario: configEffectiveValues,
  },
  {
    fault: {
      file: 'packages/usage-store/src/served-report-store.ts',
      from: 'const maximumRevisions = input.maximumRevisions ?? DEFAULT_MAXIMUM_SERVED_REPORT_REVISIONS;',
      kind: 'source',
      to: 'const maximumRevisions = (input.maximumRevisions ?? DEFAULT_MAXIMUM_SERVED_REPORT_REVISIONS) - 1;',
    },
    // Which one of two is kept may be left to chance. How many are kept is not.
    id: 'fewer-revisions-are-kept',
    invariants: [],
    parity: { 'parity.stored': ['fresh', 'import', 'after-import', 'at-once', 'after'] },
    scenario: configEffectiveValues,
  },
  {
    fault: {
      file: 'apps/cli/src/usage-engine.ts',
      from: "diagnostic === undefined\n      ? 'Usage engine foreground process failed.'",
      kind: 'source',
      to: `(console.error(${HOME_FILE_AS_TELEMETRY}), diagnostic === undefined)\n      ? 'Usage engine foreground process failed.'`,
    },
    id: 'telemetry-repeats-a-private-value',
    invariants: ['nothing-is-repeated'],
    parity: {},
    scenario: configInvalidValues,
  },
  {
    fault: {
      file: CONFIGURATION,
      from: UNUSABLE,
      kind: 'source',
      to: `${logged('value')} ${UNUSABLE}`,
    },
    id: 'log-repeats-a-private-value',
    invariants: ['nothing-is-repeated'],
    parity: {},
    scenario: configInvalidValues,
  },
  {
    fault: {
      file: CONFIGURATION,
      from: 'if (homeOnlyField) {',
      kind: 'source',
      to: `if (homeOnlyField) {\n${logged('exportedConfig')}`,
    },
    id: 'log-repeats-what-only-the-home-may-say',
    invariants: ['nothing-is-repeated'],
    parity: {},
    scenario: configInvalidValues,
  },
  {
    fault: { file: CONFIGURATION, from: 'if (homeOnlyField) {', kind: 'source', to: 'if (false) {' },
    id: 'installation-may-pause-a-source',
    invariants: ['endings', 'refused', 'effects'],
    parity: { 'parity.result': ['only-for-the-home'], 'parity.stored': ['only-for-the-home'] },
    scenario: configInvalidValues,
  },
  {
    fault: {
      file: CONFIGURATION,
      from: UNUSABLE,
      kind: 'source',
      to: 'return {};',
    },
    id: 'unusable-configuration-is-ignored',
    // What it stores instead is read right after.
    invariants: ['endings', 'refused', 'stored-report-stays', 'effects'],
    parity: { 'parity.result': ['home-value', 'value'], 'parity.stored': ['home-value', 'value', 'repaired'] },
    scenario: configInvalidValues,
  },
];
