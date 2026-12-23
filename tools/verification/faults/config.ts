import { configEffectiveValues } from '../scenarios/config-effective-values';
import { configInvalidValues } from '../scenarios/config-invalid-values';
import type { Mutation } from './mutation';

const CONFIGURATION = 'packages/local-machine/src/machine-config.ts';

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
    parity: { 'parity.files': ['at-once'] },
    scenario: configEffectiveValues,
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
      from: 'throw new Error(invalidAiUsageConfigMessage(filePath));',
      kind: 'source',
      to: 'return {};',
    },
    id: 'unusable-configuration-is-ignored',
    invariants: ['endings', 'refused', 'effects'],
    parity: { 'parity.result': ['home-value', 'value'], 'parity.stored': ['home-value', 'value', 'repaired'] },
    scenario: configInvalidValues,
  },
];
