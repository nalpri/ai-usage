import { collectionSkills } from '../scenarios/collection-skills';
import { type Mutation, PRIVATE_PLACE } from './mutation';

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
    invariants: ['copied-history', 'list-of-codex', 'read-by-a-command'],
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
    invariants: [
      'calls-that-are-written-otherwise',
      'copied-history',
      'growing-rollout',
      'read-by-a-command',
      'taken-up-in-another-rollout',
    ],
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
    invariants: ['commands-of-a-shell', 'mentioned-is-not-read'],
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
    invariants: ['commands-of-a-shell', 'mentioned-is-not-read'],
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
    invariants: ['commands-of-a-script', 'copied-history', 'read-by-a-command'],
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
      from: 'const exposureTruncated = exposureCandidates > ceiling;',
      kind: 'source',
      to: 'const exposureTruncated = exposureCandidates >= ceiling;',
    },
    id: 'skill-list-as-long-as-may-be-is-cut',
    invariants: ['what-was-left-out-is-said'],
    parity: { 'parity.stored': ['first'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: CACHE,
      from: `for (const session of sessions) {
    for (const observation of session.skillObservations) {`,
      kind: 'source',
      to: `for (const one of sessions) {
    const same = sessions.filter(({ id }) => id === one.id);
    const session = same[same.length - 1 - same.indexOf(one)] ?? one;
    for (const observation of session.skillObservations) {`,
    },
    id: 'skill-list-of-the-last-rollout-counts',
    invariants: ['taken-up-in-another-rollout'],
    parity: { 'parity.stored': ['grown'] },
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
  {
    fault: {
      file: COMMANDS,
      from: `new Set(['\\n', '&', '&&', ';', ';;', '|', '||'])`,
      kind: 'source',
      to: `new Set(['&', '&&', ';', ';;', '|', '||'])`,
    },
    id: 'skill-on-another-line-is-missed',
    invariants: ['commands-of-a-script', 'commands-of-a-shell'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: { file: COMMANDS, from: 'patternSupplied ||= parsed.suppliesPattern;', kind: 'source', to: '' },
    id: 'skill-behind-the-pattern-of-a-flag-is-missed',
    invariants: ['commands-of-a-shell'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: COMMANDS,
      from: `          return null;
        }
        index += 1;
        continue;`,
      kind: 'source',
      to: `          break;
        }
        index += 1;
        continue;`,
    },
    id: 'skill-before-an-open-quote-is-read',
    invariants: ['commands-of-a-shell'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: COMMANDS,
      from: 'const source = withoutJavaScriptComments(blob);',
      kind: 'source',
      to: 'const source = blob;',
    },
    id: 'skill-in-a-comment-is-read',
    invariants: ['commands-of-a-script'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: COMMANDS,
      from: `    windows.push({ end, start });
    index = end;`,
      kind: 'source',
      to: `    windows.push({ end, start });
    break;`,
    },
    id: 'skill-of-another-call-of-a-script-is-missed',
    invariants: ['commands-of-a-script'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: HISTORY,
      from: `  return texts.join('\\n');
};

/** The identity Codex`,
      kind: 'source',
      to: `  return texts[0] ?? '';
};

/** The identity Codex`,
    },
    id: 'skill-list-is-in-the-first-block',
    invariants: ['calls-that-are-written-otherwise', 'list-in-one-block-of-several', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['first', 'grown'], 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: HISTORY,
      from: 'previousName === undefined || previousName === entry.name ? entry.name : null,',
      kind: 'source',
      to: 'entry.name,',
    },
    id: 'skill-of-two-names-has-the-last-one',
    invariants: ['calls-that-are-written-otherwise'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: HISTORY,
      from: 'nonEmpty(payload.call_id) ?? nonEmpty(payload.id) ??',
      kind: 'source',
      to: `nonEmpty(payload.call_id) ?? 'none' ??`,
    },
    id: 'skills-of-nameless-calls-are-one',
    invariants: ['calls-that-are-written-otherwise'],
    parity: { 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: HISTORY,
      from: 'const invocationTruncated = invocationSignalsTruncated || invocationCandidates > ceiling;',
      kind: 'source',
      to: 'const invocationTruncated = exposureTruncated;',
    },
    id: 'skills-over-the-most-are-not-told',
    invariants: ['what-was-left-out-is-said'],
    parity: { 'parity.result': ['first'], 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: STORE,
      from: `WHERE tier = 'exposed' AND observed_at < ?`,
      kind: 'source',
      to: `WHERE tier <> 'inferred' AND observed_at < ?`,
    },
    id: 'skill-use-is-forgotten-as-a-list',
    invariants: ['used-long-ago'],
    parity: { 'parity.stored': ['grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: STORE,
      from: `          if (input.collection !== undefined) {
            const harnessKey`,
      kind: 'source',
      to: `          if (input.collection !== undefined) {
            const still = JSON.stringify(input.observations.map((one) => (one as { sessionId?: string }).sessionId ?? ''));
            db.query(
              'DELETE FROM skill_observations WHERE harness_key = ? AND session_id NOT IN (SELECT value FROM json_each(?))',
            ).run(input.collection.harnessKey, still);
            const harnessKey`,
    },
    id: 'skills-without-a-history-are-dropped',
    invariants: ['commands-of-a-shell', 'used-long-ago'],
    parity: { 'parity.stored': ['grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: STORE,
      from: `WHERE tier = 'exposed' AND observed_at < ?`,
      kind: 'source',
      to: `WHERE tier = 'exposed' AND observed_at < substr(?, 1, 20)`,
    },
    id: 'skill-list-is-dated-by-the-second',
    invariants: ['old-lists-are-forgotten'],
    parity: { 'parity.stored': ['grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: TRANSCRIPT,
      from: 'fromIndex + 1 + CLAUDE_SKILL_LOOKAHEAD_ENVELOPES',
      kind: 'source',
      to: 'fromIndex + 5',
    },
    id: 'skill-directory-is-waited-for-longer',
    invariants: ['result-that-comes-later'],
    parity: { 'parity.stored': ['grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: STORE,
      from: `  stored.resolved_path === observation.resolvedPath &&
`,
      kind: 'source',
      to: '',
    },
    id: 'skill-directory-is-never-corrected',
    invariants: ['result-that-comes-later'],
    parity: { 'parity.stored': ['grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: STORE,
      from: `  stored.skill_name === observation.skillName &&
`,
      kind: 'source',
      to: `true &&
`,
    },
    id: 'skill-name-is-never-corrected',
    invariants: ['growing-rollout'],
    parity: { 'parity.stored': ['grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: TRANSCRIPT,
      from: '        observations.push(observation);',
      kind: 'source',
      to: `        require('node:fs').appendFileSync(${PRIVATE_PLACE} + 'skills', String(blockInput.args));
        observations.push(observation);`,
    },
    id: 'skill-arguments-are-kept',
    invariants: ['what-was-asked-of-a-skill-is-not-repeated'],
    parity: {},
    scenario: collectionSkills,
  },
  {
    fault: {
      file: TRANSCRIPT,
      from: `if (!(isRecord(block) && block.type === 'tool_use' && block.name === CLAUDE_SKILL_TOOL_NAME)) {`,
      kind: 'source',
      to: `if (observations.length > 0 || !(isRecord(block) && block.type === 'tool_use' && block.name === CLAUDE_SKILL_TOOL_NAME)) {`,
    },
    id: 'skill-only-one-block-of-an-answer',
    invariants: ['used-by-claude-code', 'used-long-ago', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['first'], 'parity.stored': ['first', 'grown'] },
    scenario: collectionSkills,
  },
];
