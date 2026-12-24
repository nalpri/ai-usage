import { collectionSkills } from '../scenarios/collection-skills';
import type { Mutation } from './mutation';

const CACHE = 'packages/local-collectors/src/codex-history.ts';
const COLLECTION = 'packages/usage-engine-runtime/src/session-sources.ts';
const COMMANDS = 'packages/local-machine/src/codex-skill-observation.ts';
const HISTORY = 'packages/local-machine/src/internal/codex-history.ts';
const STORE = 'packages/usage-store/src/skill-observation-store.ts';
const TRANSCRIPT = 'packages/local-machine/src/claude-session-facts.ts';

export const SKILL_MUTATIONS: readonly Mutation[] = [
  {
    fault: {
      file: HISTORY,
      from: `    if (pendingCatalogue) {
      return;
    }
    const entries`,
      kind: 'source',
      to: '    const entries',
    },
    id: 'skill-list-is-the-last-one',
    invariants: ['copied-history', 'growing-rollout', 'list-of-codex', 'read-by-a-command'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: HISTORY,
      from: 'isCodexDeveloperMessagePrefix(prefix) && line.includes(CODEX_AVAILABLE_SKILLS_HEADING)',
      kind: 'source',
      to: 'line.includes(CODEX_AVAILABLE_SKILLS_HEADING)',
    },
    id: 'skill-list-of-anybody-counts',
    invariants: ['mentioned-is-not-read'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: COMMANDS,
      from: '\\((?:file|path):[ \\t]*([^)]+)\\)[ \\t]*$/',
      kind: 'source',
      to: '\\((?:file|path):[ \\t]*([^) ]+)[^)]*\\)[ \\t]*$/',
    },
    id: 'skill-place-ends-at-a-blank',
    invariants: ['copied-history', 'list-of-codex'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: COMMANDS,
      from: `skillName: typeof catalogueName === 'string' ? catalogueName : entry.name`,
      kind: 'source',
      to: 'skillName: entry.name',
    },
    id: 'skill-has-the-name-of-its-directory',
    invariants: ['copied-history', 'read-by-a-command', 'taken-up-in-another-rollout'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: COMMANDS,
      from: `  for (const entry of entries) {
    const catalogueName = entry.path === null ? undefined : catalogueNamesByPath?.get(entry.path);`,
      kind: 'source',
      to: `  for (const entry of entries) {
    const catalogueName = entry.path === null ? undefined : catalogueNamesByPath?.get(entry.path);
    if (catalogueName === undefined) {
      continue;
    }`,
    },
    id: 'skill-nobody-offered-is-left-out',
    invariants: ['archive-that-becomes-whole', 'copied-history', 'growing-rollout', 'read-by-a-command'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: COMMANDS,
      from: `    if (redirectPending) {
      redirectPending = false;
      continue;
    }`,
      kind: 'source',
      to: '',
    },
    id: 'skill-that-is-written-is-read',
    invariants: ['mentioned-is-not-read'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: COMMANDS,
      from: `      if (current === "'" || current === '"' || current === '\`') {`,
      kind: 'source',
      to: `      if (current === "'" || current === '"' || current === '\`') {
        index += 1;
        continue;
      }
      if (false) {`,
    },
    id: 'skill-in-a-quoted-text-is-read',
    invariants: ['mentioned-is-not-read'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: COMMANDS,
      from: `kind: 'shell', source: command }`,
      kind: 'source',
      to: `kind: 'argv', words: [command] }`,
    },
    id: 'skill-read-by-a-script-is-missed',
    invariants: ['copied-history', 'read-by-a-command'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: HISTORY,
      from: 'unplacedInvocationSignals += matchCodexSkillDocuments(codexToolCallCommandBlob(payload)).length;',
      kind: 'source',
      to: '',
    },
    id: 'skill-read-without-a-date-is-not-told',
    invariants: ['what-was-left-out-is-said'],
    parity: { 'parity.result': ['first', 'grown'], 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: HISTORY,
      from: 'exposure: { rejected: exposureRejected, truncated: exposureCandidates > ceiling }',
      kind: 'source',
      to: 'exposure: { rejected: exposureRejected, truncated: exposureCandidates >= ceiling }',
    },
    id: 'skill-list-as-long-as-may-be-is-cut',
    invariants: ['what-was-left-out-is-said'],
    parity: { 'parity.result': ['first'], 'parity.stored': ['first'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: CACHE,
      from: `for (const session of sessions) {
    for (const observation of session.skillObservations) {`,
      kind: 'source',
      to: `for (const session of [...sessions].reverse()) {
    for (const observation of session.skillObservations) {`,
    },
    id: 'skill-list-of-the-last-rollout-counts',
    invariants: ['taken-up-in-another-rollout'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: CACHE,
      from: `      skillObservationCompleteness,
`,
      kind: 'source',
      to: `      skillObservationCompleteness: completeSkillObservationCollection(),
`,
    },
    id: 'skills-left-out-are-told-once',
    invariants: ['what-was-left-out-is-said'],
    parity: { 'parity.stored': ['grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: STORE,
      from: `WHERE tier = 'exposed' AND observed_at < ?`,
      kind: 'source',
      to: 'WHERE 0 AND observed_at < ?',
    },
    id: 'skill-list-is-kept-for-good',
    invariants: ['old-lists-are-forgotten'],
    parity: { 'parity.stored': ['grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: COLLECTION,
      from: 'input.now().getTime() - SKILL_OBSERVATION_EXPOSURE_RETENTION_MS',
      kind: 'source',
      to: '0',
    },
    id: 'skill-list-of-any-age-is-stored',
    invariants: ['old-lists-are-forgotten'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: TRANSCRIPT,
      from: `if (success === null && typeof toolUseResult?.success === 'boolean') {`,
      kind: 'source',
      to: 'if (success === null && toolUseResult?.success === true) {',
    },
    id: 'skill-that-failed-has-no-result',
    invariants: ['used-by-claude-code'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: TRANSCRIPT,
      from: 'fromIndex + 1 + CLAUDE_SKILL_LOOKAHEAD_ENVELOPES',
      kind: 'source',
      to: 'fromIndex + 2',
    },
    id: 'skill-directory-is-not-waited-for',
    invariants: ['result-that-comes-later', 'used-by-claude-code'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: STORE,
      from: 'if (stored !== null && sameStoredContent(stored, observation)) {',
      kind: 'source',
      to: 'if (stored !== null) {',
    },
    id: 'skill-result-comes-too-late',
    invariants: ['result-that-comes-later'],
    parity: { 'parity.stored': ['grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: STORE,
      from: 'if (stored !== null && sameStoredContent(stored, observation)) {',
      kind: 'source',
      to: 'if (false) {',
    },
    id: 'unchanged-skill-is-written-again',
    invariants: ['result-that-comes-later'],
    parity: { 'parity.stored': ['grown'] },
    scenario: collectionSkills,
  },
];
