import { collectionSkills } from '../scenarios/collection-skills';
import { type Mutation, PRIVATE_PLACE } from './mutation';

const CACHE = 'packages/local-collectors/src/codex-history.ts';
const COMMANDS = 'packages/local-machine/src/codex-skill-observation.ts';
const HISTORY = 'packages/local-machine/src/internal/codex-history.ts';
const ROWS = 'packages/usage-store/src/local-rows.ts';
const STORE = 'packages/usage-store/src/skill-observation-store.ts';
const TRANSCRIPT = 'packages/local-machine/src/claude-session-facts.ts';

export const SKILL_MUTATIONS: readonly Mutation[] = [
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
    invariants: [
      'archive-that-becomes-whole',
      'as-many-as-one-rollout-may-tell',
      'calls-that-are-written-otherwise',
      'commands-of-a-script',
      'commands-of-a-shell',
      'copied-history',
      'growing-rollout',
      'read-by-a-command',
      'what-was-left-out-is-said',
    ],
    parity: {
      'parity.result': ['first', 'grown', 'crowded', 'last'],
      'parity.stored': ['first', 'grown', 'crowded', 'last'],
    },
    scenario: collectionSkills,
  },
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
    parity: { 'parity.stored': ['first', 'grown', 'crowded', 'last'] },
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
    parity: { 'parity.stored': ['first', 'grown', 'crowded', 'last'] },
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
    parity: { 'parity.stored': ['first', 'grown', 'crowded', 'last'] },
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
    parity: { 'parity.stored': ['first', 'grown', 'crowded', 'last'] },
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
    parity: { 'parity.stored': ['grown', 'crowded', 'last'] },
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
    parity: { 'parity.stored': ['first', 'grown', 'crowded', 'last'] },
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
    parity: { 'parity.result': ['crowded', 'last'], 'parity.stored': ['grown', 'crowded', 'last'] },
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
    parity: { 'parity.stored': ['first', 'grown', 'crowded', 'last'] },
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
    parity: { 'parity.stored': ['first', 'grown', 'crowded', 'last'] },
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
    parity: {
      'parity.result': ['first', 'grown', 'crowded', 'last'],
      'parity.stored': ['first', 'grown', 'crowded', 'last'],
    },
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
    parity: { 'parity.stored': ['grown', 'crowded', 'last'] },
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
      from: '        observations.push(observation);',
      kind: 'source',
      to: `        require('node:fs').appendFileSync(${PRIVATE_PLACE} + 'skills', JSON.stringify(String(blockInput.args).split(' ')));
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
      from: '        observations.push(observation);',
      kind: 'source',
      to: `        observations.push(observation);
        break;`,
    },
    id: 'skill-only-one-block-of-an-answer',
    invariants: ['used-long-ago', 'what-was-left-out-is-said'],
    parity: { 'parity.result': ['first'], 'parity.stored': ['first', 'grown', 'crowded', 'last'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: HISTORY,
      from: `    skillSignalIndex += 1;
`,
      kind: 'source',
      to: `    if (!(nonEmpty(payload.call_id) ?? nonEmpty(payload.id))) {
      skillSignalIndex += 1;
    }
`,
    },
    id: 'skills-of-nameless-calls-are-numbered-apart',
    invariants: ['calls-that-are-written-otherwise'],
    parity: { 'parity.stored': ['first', 'grown', 'crowded', 'last'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: HISTORY,
      from: '      ...invocationObservations.slice(0, ceiling),',
      kind: 'source',
      to: '      ...(pendingCatalogue ? invocationObservations.slice(0, ceiling) : invocationObservations),',
    },
    id: 'skills-without-a-list-have-no-limit',
    invariants: ['as-many-as-one-rollout-may-tell'],
    parity: { 'parity.stored': ['last'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: HISTORY,
      from: 'const invocationTruncated = invocationSignalsTruncated || invocationCandidates > ceiling;',
      kind: 'source',
      to: 'const invocationTruncated = !exposureTruncated && (invocationSignalsTruncated || invocationCandidates > ceiling);',
    },
    id: 'skills-over-both-limits-are-told-as-one',
    invariants: ['what-was-left-out-is-said'],
    parity: { 'parity.stored': ['grown'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: HISTORY,
      from: 'exposure: { rejected: exposureRejected, truncated: exposureCandidates > ceiling }',
      kind: 'source',
      to: 'exposure: { rejected: exposureRejected, truncated: false }',
    },
    id: 'skills-of-nobody-are-never-cut',
    invariants: ['what-was-left-out-is-said'],
    parity: { 'parity.stored': ['crowded'] },
    scenario: collectionSkills,
  },
  {
    fault: {
      file: ROWS,
      from: `        const result = { ...emptyRetireLocalRowsResult() };
`,
      kind: 'source',
      to: `        const result = { ...emptyRetireLocalRowsResult() };
        for (const session of sourceSessionIds) {
          db.query('DELETE FROM skill_observations WHERE session_id = ?').run(session);
        }
`,
    },
    id: 'skills-go-with-their-session',
    invariants: ['used-long-ago'],
    parity: { 'parity.stored': ['grown', 'crowded', 'last'] },
    scenario: collectionSkills,
  },
];
