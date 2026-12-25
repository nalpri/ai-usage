import type { JsonValue } from '../digest';
import type { Alteration } from '../replay/alterations';
import type { Fault } from '../replay/faults';
import type { Row } from '../scenarios/projections';
import { CANDIDATE } from '../scenarios/synthetic-reviewer';
import { workReviewAttempts } from '../scenarios/work-review-attempts';
import { workReviewInterruptions } from '../scenarios/work-review-interruptions';
import type { Mutation } from './mutation';

const ENGINE = 'packages/usage-engine-runtime/src/review-attempts.ts';
const LAUNCHER = 'packages/local-collectors/src/claude-review-launcher.ts';
const ROUTING = 'packages/report-core/src/work-routing.ts';

export const inSource = (file: string, from: Alteration['from'], to: string): Fault => ({
  file,
  from,
  kind: 'source',
  to,
});

type Path = readonly (number | string)[];
const withChange = (told: JsonValue, [key, ...deeper]: Path, change: (value: JsonValue) => JsonValue): JsonValue => {
  if (key === undefined) {
    return change(told);
  }
  if (Array.isArray(told)) {
    return told.map((entry, position) => (position === key ? withChange(entry, deeper, change) : entry));
  }
  const row = told as Row;
  return { ...row, [key]: withChange(row[key] ?? null, deeper, change) };
};

/** One of the answers in an action says something else. The pages are built, so their source cannot be altered. */
const toldOtherwise = (action: string, path: Path, change: (value: JsonValue) => JsonValue): Fault => ({
  action,
  change: (answer) => withChange(answer, ['steps', ...path], change),
  kind: 'answer',
});

/** What a question must not do: it changes a review that is kept. */
const FORGETTING = `const { Database } = require('bun:sqlite');
  const store = new Database(process.env.HOME + '/.config/ai-usage/usage-store.sqlite');
  store.run("UPDATE review_attempts SET num_turns = 99");
  store.close();`;

/** What a port of the reviews could do wrong and still have them done. */
export const REVIEW_MUTATIONS: readonly Mutation[] = [
  {
    fault: inSource(LAUNCHER, "  'plan',\n", "  'acceptEdits',\n"),
    id: 'reviewer-may-edit',
    invariants: ['read-only-reviewers'],
    parity: { 'parity.calls': ['reviewed', 'reviewed again', 'stopped'] },
    scenario: workReviewAttempts,
  },
  {
    fault: inSource(LAUNCHER, "  CLAUDE_REVIEW_SETTING_SOURCES.join(','),", "  'user',"),
    id: 'reviewer-reads-the-settings-of-its-owner',
    invariants: ['read-only-reviewers'],
    parity: { 'parity.calls': ['reviewed', 'reviewed again', 'stopped'] },
    scenario: workReviewAttempts,
  },
  {
    fault: inSource(ENGINE, '      model: decision.candidate.model,', '      model: decision.declaration.model,'),
    id: 'other-model-is-not-the-one-that-reviews',
    invariants: ['read-only-reviewers'],
    parity: {
      'parity.calls': ['reviewed again'],
      'parity.result': ['reviewed again'],
      'parity.stored': ['asked directly', 'reviewed again', 'signed in again', 'signed in elsewhere', 'stopped'],
    },
    scenario: workReviewAttempts,
  },
  {
    fault: inSource(ENGINE, '    if (sameIdentity) {', '    if (sameIdentity?.candidateId === command.candidateId) {'),
    id: 'another-model-is-another-review',
    invariants: ['acts-once', 'kept', 'stopped'],
    parity: {
      'parity.result': ['afterwards', 'stopped'],
      'parity.stored': ['asked directly', 'signed in again', 'signed in elsewhere', 'stopped'],
    },
    scenario: workReviewAttempts,
  },
  {
    fault: inSource(
      ENGINE,
      'transition(command.attemptId, { stopRequestedAt: at })',
      'transition(command.attemptId, {})',
    ),
    id: 'nobody-is-told-that-it-was-stopped',
    invariants: ['stopped'],
    parity: {
      'parity.result': ['afterwards', 'stopped'],
      'parity.stored': ['asked directly', 'signed in again', 'signed in elsewhere', 'stopped'],
    },
    scenario: workReviewAttempts,
  },
  {
    fault: inSource(
      ENGINE,
      "row !== undefined && !isLiveReviewAttemptState(row.state) && row.state !== 'lost'",
      'row === undefined || !isLiveReviewAttemptState(row.state)',
    ),
    id: 'review-that-nobody-asked-for-has-ended',
    invariants: ['asked-directly', 'nothing-to-stop'],
    parity: { 'parity.result': ['asked directly', 'stopped'] },
    scenario: workReviewAttempts,
  },
  {
    fault: inSource(LAUNCHER, '    state.durationMs = event.durationMs;\n', ''),
    id: 'time-of-the-reviewer-is-not-the-one-it-says',
    invariants: ['what-came-of-it'],
    parity: {
      'parity.result': ['reviewed', 'reviewed again'],
      'parity.stored': [
        'asked directly',
        'reviewed',
        'reviewed again',
        'signed in again',
        'signed in elsewhere',
        'stopped',
      ],
    },
    scenario: workReviewAttempts,
  },
  {
    fault: inSource(
      ROUTING,
      "    state = declared === observed ? 'confirmed' : 'contradicted';",
      "    state = 'confirmed';",
    ),
    id: 'whoever-is-signed-in-is-the-declared-one',
    invariants: ['refused', 'who-may-review'],
    parity: {
      'parity.calls': ['signed in elsewhere'],
      'parity.result': ['signed in elsewhere'],
      'parity.stored': ['signed in again', 'signed in elsewhere'],
    },
    scenario: workReviewAttempts,
  },
  {
    fault: inSource(LAUNCHER, 'state.durationMs ?? end.wallMs', 'state.durationMs ?? 0'),
    id: 'review-that-was-stopped-took-no-time',
    invariants: [],
    parity: {
      'parity.result': ['afterwards', 'stopped'],
      'parity.stored': ['asked directly', 'signed in again', 'signed in elsewhere', 'stopped'],
    },
    scenario: workReviewAttempts,
  },
  {
    fault: inSource(ENGINE, '.reason}: ${reason.message', '.reason} ${reason.message'),
    id: 'refusal-is-kept-in-other-words',
    invariants: [],
    parity: {
      'parity.stored': ['asked directly', 'reviewed again', 'signed in again', 'signed in elsewhere', 'stopped'],
    },
    scenario: workReviewAttempts,
  },
  {
    fault: inSource(
      LAUNCHER,
      '  return { environment: resolved.environment, executable: resolved.executable };',
      '  return { environment: { ...env } as Record<string, string>, executable: resolved.executable };',
    ),
    id: 'reviewer-has-the-whole-environment',
    invariants: ['read-only-reviewers'],
    parity: { 'parity.calls': ['reviewed', 'reviewed again', 'stopped'] },
    scenario: workReviewAttempts,
  },
  {
    fault: toldOtherwise(
      'reviewed',
      ['qualified', 'answers', 1, 'value', 'declarations', 0, 'alternateModels'],
      () => [],
    ),
    id: 'other-model-of-the-owner-is-forgotten',
    invariants: ['what-its-owner-wrote-down'],
    parity: { 'parity.result': ['reviewed'] },
    scenario: workReviewAttempts,
  },
  {
    fault: toldOtherwise(
      'reviewed again',
      ['finished', 'answers', 0, 'value', 'attempts', 0, 'candidateId'],
      () => CANDIDATE,
    ),
    id: 'review-is-told-under-the-first-model',
    invariants: ['reviewed'],
    parity: { 'parity.result': ['reviewed again'] },
    scenario: workReviewAttempts,
  },
  {
    fault: toldOtherwise('reviewed again', ['no questions', 'answers', 0], () => ({
      status: 200,
      value: { attempts: [] },
    })),
    id: 'question-for-no-reviews-is-one',
    invariants: ['no-questions'],
    parity: { 'parity.result': ['reviewed again'] },
    scenario: workReviewAttempts,
  },
  {
    fault: { action: 'afterwards', kind: 'excess', program: FORGETTING },
    id: 'question-changes-what-is-kept',
    invariants: ['questions-change-nothing'],
    parity: { 'parity.stored': ['afterwards', 'asked directly', 'signed in again', 'signed in elsewhere'] },
    scenario: workReviewAttempts,
  },
  {
    fault: inSource(
      ENGINE,
      "      if (scans.get(attemptId)?.kind === 'absent') {",
      '      if (scans.has(attemptId)) {',
    ),
    id: 'place-is-free-while-its-reviewer-runs',
    invariants: ['kept-while-its-reviewer-runs', 'let-go'],
    parity: {
      'parity.calls': ['outlived'],
      'parity.result': ['afterwards', 'crashed again', 'outlived', 'recovered', 'released'],
      'parity.stored': ['crashed again', 'outlived', 'recovered', 'released'],
    },
    scenario: workReviewInterruptions,
  },
  {
    fault: inSource(
      ENGINE,
      "      if (scan.kind === 'found') {\n        return answer('process-found', { pids: scan.pids.slice(0, 16) });\n      }\n",
      '',
    ),
    id: 'place-is-let-go-while-its-reviewer-runs',
    invariants: ['kept-while-its-reviewer-runs', 'let-go'],
    parity: {
      'parity.result': ['afterwards', 'crashed again', 'outlived', 'recovered', 'released'],
      'parity.stored': ['crashed again', 'outlived', 'recovered', 'released'],
    },
    scenario: workReviewInterruptions,
  },
  {
    fault: inSource(ENGINE, "        evidence = 'process-absent';", "        evidence = 'operator-declared-ended';"),
    id: 'what-was-seen-passes-for-what-was-said',
    invariants: ['let-go'],
    parity: {
      'parity.result': ['afterwards', 'crashed again', 'recovered', 'released'],
      'parity.stored': ['crashed again', 'recovered', 'released'],
    },
    scenario: workReviewInterruptions,
  },
  {
    fault: inSource(
      ENGINE,
      "    if (scan.kind === 'found') {\n      return unresolved('process-running', scan.pids);\n    }\n",
      "    if (scan.kind === 'found') {\n      return null;\n    }\n",
    ),
    id: 'nobody-is-told-that-the-reviewer-still-runs',
    invariants: ['kept-while-its-reviewer-runs'],
    parity: {
      'parity.calls': ['outlived'],
      'parity.result': ['afterwards', 'crashed again', 'outlived', 'recovered', 'released'],
      'parity.stored': ['crashed again', 'outlived', 'recovered', 'released'],
    },
    scenario: workReviewInterruptions,
  },
  {
    fault: inSource(
      ENGINE,
      "const stoppedAtShutdown = stopping && outcome.kind === 'failed';",
      'const stoppedAtShutdown = false;',
    ),
    id: 'end-of-the-engine-is-no-reason',
    invariants: ['ended-with-its-engine'],
    parity: { 'parity.result': ['afterwards', 'recovered'], 'parity.stored': ['recovered'] },
    scenario: workReviewInterruptions,
  },
  {
    fault: inSource(ENGINE, 'engine restarted while ', 'engine restarted, it was '),
    id: 'reason-of-a-lost-one-has-other-words',
    invariants: ['kept-while-its-reviewer-runs', 'lost-with-its-engine'],
    parity: {
      'parity.result': ['afterwards', 'crashed again', 'outlived', 'recovered', 'released'],
      'parity.stored': ['crashed again', 'outlived', 'recovered', 'released'],
    },
    scenario: workReviewInterruptions,
  },
  {
    fault: toldOtherwise('outlived', ['only one', 'answers', 0, 'value', 'attempts', 0, 'state'], () => 'refused'),
    id: 'place-that-is-taken-is-told-as-refused',
    invariants: ['kept-while-its-reviewer-runs'],
    parity: { 'parity.result': ['outlived'] },
    scenario: workReviewInterruptions,
  },
  {
    fault: { action: 'afterwards', kind: 'excess', program: FORGETTING },
    id: 'question-about-a-lost-one-changes-it',
    invariants: ['questions-change-nothing'],
    parity: { 'parity.stored': ['afterwards'] },
    scenario: workReviewInterruptions,
  },
];
