/**
 * Frozen corpus of persisted JSON (ADR 0075 rule 3, "Reads only widen").
 *
 * Each sample is the exact column text a public writer stored on the commit named beside it. A test puts
 * that text into a fresh disposable store with raw SQL and reads it back through the public reader (or the
 * replaying writer) of its family, never through the parser alone. Rows that carry more than JSON are first
 * created through today's writer; only their JSON columns are then overwritten with the frozen text.
 *
 * The samples are append-only. A change that makes one of them fail narrows a persisted shape: it needs a
 * versioned migration under ADR 0075, not an edit of the sample. When a writer starts storing a new shape,
 * append a sample for it with its own `written by` line.
 *
 * The expected values are plain JSON literals, so they are compared with `toEqual<unknown>`: branded types
 * such as `CanonicalInstant` describe the decoded value, not the literal it must equal.
 */
import { Database } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseCodexWorkObservation } from '@ai-usage/report-core/codex-work-observation';
import type { DelegationQualification, FrozenDelegationScope } from '@ai-usage/report-core/delegation-contracts';
import { parseClaudeDesktopSessionObservation } from '@ai-usage/report-core/work-attention';
import type { ExecutorDeclaration } from '@ai-usage/report-core/work-executors';
import { WORK_THREAD_EVENT_KINDS } from '@ai-usage/report-core/work-thread';
import { Effect } from 'effect';
import {
  queryClaudeDesktopSessions,
  queryCodexWorkObservations,
  queryDelegationEvaluations,
  queryDelegationJobs,
  queryReviewAttempts,
  queryWorkThreadEvents,
} from './reader';
import {
  applyWorkThreadCommand,
  importClaudeDesktopSessions,
  importCodexWorkObservations,
  initializeUsageStore,
  queryJiraSyncState,
  recordDelegationEvaluation,
  requestDelegationJob,
  requestReviewAttempt,
  transitionDelegationJob,
  transitionReviewAttempt,
} from './writer';

const MACHINE = 'machine-corpus';
const KEPT_THREAD = '04d6f700-1169-4828-87b3-5a3d3e399e87';
const MEMBER_THREAD = 'dfe5a6b3-d15c-40b7-af11-221936d511a5';
const REPLAYED_COMMAND = '5b8e2c4a-91d3-4f6e-a7b0-3c2d1e0f9a8b';
const NOW = '2026-12-05T10:00:00.000Z';
const LATER = '2026-12-05T10:05:00.000Z';
const END = '2026-12-05T10:10:00.000Z';
const CHECKOUT = '/work/example/project';
const QUALIFICATION_ID = '1c2d3e4f-5a6b-4c7d-8e9f-a0b1c2d3e4f5';

// written by 449b133f, 2026-12-05
const EVENT_JSON = [
  '{"acknowledgedRemainders":[],"at":"2026-12-05T10:00:00.000Z","eventId":"b01d3dfd-7ed3-4cf6-8057-e5878fb96f38","fromState":null,"kind":"created","linkKey":null,"reason":null,"threadId":"04d6f700-1169-4828-87b3-5a3d3e399e87","toState":"following"}',
  '{"acknowledgedRemainders":[],"at":"2026-12-05T10:10:00.000Z","eventId":"4bff52df-e364-4ac2-a3cf-b203d6a191be","fromState":"following","kind":"follow-state","linkKey":null,"reason":null,"threadId":"04d6f700-1169-4828-87b3-5a3d3e399e87","toState":"waiting"}',
  '{"acknowledgedRemainders":[],"at":"2026-12-05T11:00:00.000Z","eventId":"beeba7b0-4eb6-40b3-a47c-a3d674be29d0","fromState":"waiting","kind":"wait-satisfied","linkKey":"github.example.test/corpus/repo#42","reason":"Pull request review APPROVED; source updated at 2026-12-05T10:40:00.000Z; previous REVIEW_REQUIRED observed at 2026-12-05T10:20:00.000Z","threadId":"04d6f700-1169-4828-87b3-5a3d3e399e87","toState":"following"}',
  '{"acknowledgedRemainders":[],"at":"2026-12-05T11:02:00.000Z","eventId":"916ff987-4032-42f5-9b81-236b76838acb","fromState":null,"kind":"renamed","linkKey":null,"reason":"Corpus task renamed","threadId":"04d6f700-1169-4828-87b3-5a3d3e399e87","toState":null}',
  '{"acknowledgedRemainders":[],"at":"2026-12-05T11:03:00.000Z","eventId":"0af3fb58-6864-4fe3-a1b2-1d37bbb3a30d","fromState":null,"kind":"link-added","linkKey":"jira:corpus.example.test/CORP-9","reason":null,"threadId":"04d6f700-1169-4828-87b3-5a3d3e399e87","toState":null}',
  '{"acknowledgedRemainders":[],"at":"2026-12-05T11:04:00.000Z","eventId":"40b0f747-cc38-4fff-b50b-376547a274d3","fromState":null,"kind":"link-detached","linkKey":"jira:corpus.example.test/CORP-9","reason":null,"threadId":"04d6f700-1169-4828-87b3-5a3d3e399e87","toState":null}',
  '{"acknowledgedRemainders":[],"at":"2026-12-05T11:05:00.000Z","eventId":"0bbe7f91-819a-4b6a-960a-f6fe1d0b458d","fromState":null,"kind":"link-added","linkKey":"jira:corpus.example.test/CORP-7","reason":null,"threadId":"04d6f700-1169-4828-87b3-5a3d3e399e87","toState":null}',
  '{"acknowledgedRemainders":[],"at":"2026-12-05T11:06:00.000Z","eventId":"c4765049-126a-47f9-bca5-e111a0b3d319","fromState":null,"kind":"created","linkKey":null,"reason":null,"threadId":"dfe5a6b3-d15c-40b7-af11-221936d511a5","toState":"following"}',
  '{"acknowledgedRemainders":[],"at":"2026-12-05T11:07:00.000Z","eventId":"3c325d73-9af4-4090-8ce4-ad2b4609a907","fromState":null,"kind":"combined","linkKey":"jira:corpus.example.test/CORP-7","reason":"Combined into “Corpus task renamed”","threadId":"dfe5a6b3-d15c-40b7-af11-221936d511a5","toState":null}',
  '{"acknowledgedRemainders":[],"at":"2026-12-05T11:07:00.000Z","eventId":"d5fe97ef-6930-482d-a51d-6ed14ba9a36e","fromState":null,"kind":"combined","linkKey":"jira:corpus.example.test/CORP-7","reason":"Combined 1 task: “Second task”","threadId":"04d6f700-1169-4828-87b3-5a3d3e399e87","toState":null}',
  '{"acknowledgedRemainders":[],"at":"2026-12-05T11:08:00.000Z","eventId":"e6ce514e-6c57-4889-81c4-dd6a9778a755","fromState":null,"kind":"separated","linkKey":null,"reason":"Separated 1 task","threadId":"04d6f700-1169-4828-87b3-5a3d3e399e87","toState":null}',
  '{"acknowledgedRemainders":[],"at":"2026-12-05T11:08:00.000Z","eventId":"bb90e1a3-a397-4e0b-a441-515094c73831","fromState":null,"kind":"separated","linkKey":null,"reason":"Separated from “Corpus task renamed”","threadId":"dfe5a6b3-d15c-40b7-af11-221936d511a5","toState":null}',
  '{"acknowledgedRemainders":[],"at":"2026-12-05T11:09:00.000Z","eventId":"ef5b3c8c-3085-40f2-989c-47eeecad9265","fromState":null,"kind":"note","linkKey":null,"reason":"Resume from the review","threadId":"04d6f700-1169-4828-87b3-5a3d3e399e87","toState":null}',
] as const;

const EXPECTED_EVENTS = [
  {
    acknowledgedRemainders: [],
    at: '2026-12-05T10:00:00.000Z',
    eventId: 'b01d3dfd-7ed3-4cf6-8057-e5878fb96f38',
    fromState: null,
    kind: 'created',
    linkKey: null,
    reason: null,
    threadId: '04d6f700-1169-4828-87b3-5a3d3e399e87',
    toState: 'following',
  },
  {
    acknowledgedRemainders: [],
    at: '2026-12-05T10:10:00.000Z',
    eventId: '4bff52df-e364-4ac2-a3cf-b203d6a191be',
    fromState: 'following',
    kind: 'follow-state',
    linkKey: null,
    reason: null,
    threadId: '04d6f700-1169-4828-87b3-5a3d3e399e87',
    toState: 'waiting',
  },
  {
    acknowledgedRemainders: [],
    at: '2026-12-05T11:00:00.000Z',
    eventId: 'beeba7b0-4eb6-40b3-a47c-a3d674be29d0',
    fromState: 'waiting',
    kind: 'wait-satisfied',
    linkKey: 'github.example.test/corpus/repo#42',
    reason:
      'Pull request review APPROVED; source updated at 2026-12-05T10:40:00.000Z; previous REVIEW_REQUIRED observed at 2026-12-05T10:20:00.000Z',
    threadId: '04d6f700-1169-4828-87b3-5a3d3e399e87',
    toState: 'following',
  },
  {
    acknowledgedRemainders: [],
    at: '2026-12-05T11:02:00.000Z',
    eventId: '916ff987-4032-42f5-9b81-236b76838acb',
    fromState: null,
    kind: 'renamed',
    linkKey: null,
    reason: 'Corpus task renamed',
    threadId: '04d6f700-1169-4828-87b3-5a3d3e399e87',
    toState: null,
  },
  {
    acknowledgedRemainders: [],
    at: '2026-12-05T11:03:00.000Z',
    eventId: '0af3fb58-6864-4fe3-a1b2-1d37bbb3a30d',
    fromState: null,
    kind: 'link-added',
    linkKey: 'jira:corpus.example.test/CORP-9',
    reason: null,
    threadId: '04d6f700-1169-4828-87b3-5a3d3e399e87',
    toState: null,
  },
  {
    acknowledgedRemainders: [],
    at: '2026-12-05T11:04:00.000Z',
    eventId: '40b0f747-cc38-4fff-b50b-376547a274d3',
    fromState: null,
    kind: 'link-detached',
    linkKey: 'jira:corpus.example.test/CORP-9',
    reason: null,
    threadId: '04d6f700-1169-4828-87b3-5a3d3e399e87',
    toState: null,
  },
  {
    acknowledgedRemainders: [],
    at: '2026-12-05T11:05:00.000Z',
    eventId: '0bbe7f91-819a-4b6a-960a-f6fe1d0b458d',
    fromState: null,
    kind: 'link-added',
    linkKey: 'jira:corpus.example.test/CORP-7',
    reason: null,
    threadId: '04d6f700-1169-4828-87b3-5a3d3e399e87',
    toState: null,
  },
  {
    acknowledgedRemainders: [],
    at: '2026-12-05T11:07:00.000Z',
    eventId: 'd5fe97ef-6930-482d-a51d-6ed14ba9a36e',
    fromState: null,
    kind: 'combined',
    linkKey: 'jira:corpus.example.test/CORP-7',
    reason: 'Combined 1 task: “Second task”',
    threadId: '04d6f700-1169-4828-87b3-5a3d3e399e87',
    toState: null,
  },
  {
    acknowledgedRemainders: [],
    at: '2026-12-05T11:08:00.000Z',
    eventId: 'e6ce514e-6c57-4889-81c4-dd6a9778a755',
    fromState: null,
    kind: 'separated',
    linkKey: null,
    reason: 'Separated 1 task',
    threadId: '04d6f700-1169-4828-87b3-5a3d3e399e87',
    toState: null,
  },
  {
    acknowledgedRemainders: [],
    at: '2026-12-05T11:09:00.000Z',
    eventId: 'ef5b3c8c-3085-40f2-989c-47eeecad9265',
    fromState: null,
    kind: 'note',
    linkKey: null,
    reason: 'Resume from the review',
    threadId: '04d6f700-1169-4828-87b3-5a3d3e399e87',
    toState: null,
  },
  {
    acknowledgedRemainders: [],
    at: '2026-12-05T11:06:00.000Z',
    eventId: 'c4765049-126a-47f9-bca5-e111a0b3d319',
    fromState: null,
    kind: 'created',
    linkKey: null,
    reason: null,
    threadId: 'dfe5a6b3-d15c-40b7-af11-221936d511a5',
    toState: 'following',
  },
  {
    acknowledgedRemainders: [],
    at: '2026-12-05T11:07:00.000Z',
    eventId: '3c325d73-9af4-4090-8ce4-ad2b4609a907',
    fromState: null,
    kind: 'combined',
    linkKey: 'jira:corpus.example.test/CORP-7',
    reason: 'Combined into “Corpus task renamed”',
    threadId: 'dfe5a6b3-d15c-40b7-af11-221936d511a5',
    toState: null,
  },
  {
    acknowledgedRemainders: [],
    at: '2026-12-05T11:08:00.000Z',
    eventId: 'bb90e1a3-a397-4e0b-a441-515094c73831',
    fromState: null,
    kind: 'separated',
    linkKey: null,
    reason: 'Separated from “Corpus task renamed”',
    threadId: 'dfe5a6b3-d15c-40b7-af11-221936d511a5',
    toState: null,
  },
];

// written by 449b133f, 2026-12-05
const JIRA_STATE_JSON =
  '{"checkedThrough":"2026-12-05T10:05:00.000Z","fullScanAt":"2026-12-05T10:00:00.000Z","knownKeys":["CORP-7","CORP-8"],"pendingKeys":["CORP-8"]}';

// written by 449b133f, 2026-12-05
const COMMAND_RESULT_JSON =
  '{"applied":true,"followRevision":2,"ok":true,"threadId":"04d6f700-1169-4828-87b3-5a3d3e399e87"}';

// written by 449b133f, 2026-12-05
const DELEGATION_JOB_JSON = {
  request_json:
    '{"action":"read-only-review","checkout":{"path":"/work/example/project"},"constraints":[],"criteria":["Every public function keeps its contract."],"objective":"Review the change for correctness.","schemaVersion":1,"scope":{"commit":"HEAD","kind":"commit"},"taskCategory":"correctness"}',
  qualification_json:
    '{"admissibleRouteIds":["route-a"],"appliedRules":[],"assumptions":[],"checkout":{"admittedBy":"/work/example","path":"/work/example/project","projectLabel":"project"},"checkoutFacts":null,"omittedRoutes":0,"outcome":"routes-available","purpose":"delegation","qualificationId":"1c2d3e4f-5a6b-4c7d-8e9f-a0b1c2d3e4f5","qualifiedAt":"2026-12-05T10:00:00.000Z","refusal":null,"request":{"action":"read-only-review","digest":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd","taskCategory":"correctness"},"routes":[],"schemaVersion":1,"scope":{"base":"first-parent","baseRef":null,"baseSha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","commitCount":1,"headRef":"HEAD","headSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","kind":"commit"},"validUntil":"2026-12-05T10:05:00.000Z","versions":{"catalogRevision":"cat0123456789abc","policyRevision":"pol0123456789abc","qualifier":"delegation-qualifier/1","selectorContract":"delegation-selection/1"}}',
  selection_json:
    '{"kind":"choice","qualificationId":"1c2d3e4f-5a6b-4c7d-8e9f-a0b1c2d3e4f5","routeId":"route-a","selectorVersion":"calling-model/claude-code"}',
  scope_json:
    '{"base":"first-parent","baseRef":null,"baseSha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","commitCount":1,"headRef":"HEAD","headSha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","kind":"commit"}',
  executed_scope_json:
    '{"fileCount":1,"files":[{"coverage":"complete","path":"src/lock.ts"}],"includedBytes":10,"patchBytes":10,"patchSha256":"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff","truncated":false,"workingTreeDirty":false}',
  guarantee_json:
    '{"cliVersion":"2.1.303","controls":["tools Read Grep Glob"],"effort":"high","harness":"claude-code","limits":[],"model":"claude-fixture"}',
  result_json:
    '{"excerpt":null,"kind":"review","review":{"checks":["read the patch"],"coverage":{"notReviewed":[],"reviewed":"Everything."},"findings":[],"limits":[],"summary":"Looks correct."}}',
  usage_json: '{"cachedInputTokens":10,"inputTokens":100,"outputTokens":20,"source":"harness-reported"}',
} as const;

const EXPECTED_JOB_JSON_FIELDS = {
  executedScope: {
    fileCount: 1,
    files: [
      {
        coverage: 'complete',
        path: 'src/lock.ts',
      },
    ],
    includedBytes: 10,
    patchBytes: 10,
    patchSha256: 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
    truncated: false,
    workingTreeDirty: false,
  },
  guarantee: {
    cliVersion: '2.1.303',
    controls: ['tools Read Grep Glob'],
    effort: 'high',
    harness: 'claude-code',
    limits: [],
    model: 'claude-fixture',
  },
  qualification: {
    admissibleRouteIds: ['route-a'],
    appliedRules: [],
    assumptions: [],
    checkout: {
      admittedBy: '/work/example',
      path: '/work/example/project',
      projectLabel: 'project',
    },
    checkoutFacts: null,
    omittedRoutes: 0,
    outcome: 'routes-available',
    purpose: 'delegation',
    qualificationId: '1c2d3e4f-5a6b-4c7d-8e9f-a0b1c2d3e4f5',
    qualifiedAt: '2026-12-05T10:00:00.000Z',
    refusal: null,
    request: {
      action: 'read-only-review',
      digest: 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
      taskCategory: 'correctness',
    },
    routes: [],
    schemaVersion: 1,
    scope: {
      base: 'first-parent',
      baseRef: null,
      baseSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      commitCount: 1,
      headRef: 'HEAD',
      headSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      kind: 'commit',
    },
    validUntil: '2026-12-05T10:05:00.000Z',
    versions: {
      catalogRevision: 'cat0123456789abc',
      policyRevision: 'pol0123456789abc',
      qualifier: 'delegation-qualifier/1',
      selectorContract: 'delegation-selection/1',
    },
  },
  request: {
    action: 'read-only-review',
    checkout: {
      path: '/work/example/project',
    },
    constraints: [],
    criteria: ['Every public function keeps its contract.'],
    objective: 'Review the change for correctness.',
    schemaVersion: 1,
    scope: {
      commit: 'HEAD',
      kind: 'commit',
    },
    taskCategory: 'correctness',
  },
  result: {
    excerpt: null,
    kind: 'review',
    review: {
      checks: ['read the patch'],
      coverage: {
        notReviewed: [],
        reviewed: 'Everything.',
      },
      findings: [],
      limits: [],
      summary: 'Looks correct.',
    },
  },
  scope: {
    base: 'first-parent',
    baseRef: null,
    baseSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    commitCount: 1,
    headRef: 'HEAD',
    headSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    kind: 'commit',
  },
  selection: {
    kind: 'choice',
    qualificationId: '1c2d3e4f-5a6b-4c7d-8e9f-a0b1c2d3e4f5',
    routeId: 'route-a',
    selectorVersion: 'calling-model/claude-code',
  },
  usage: {
    cachedInputTokens: 10,
    inputTokens: 100,
    outputTokens: 20,
    source: 'harness-reported',
  },
};

// written by 449b133f, 2026-12-05
const EVALUATION_CHECKS_JSON = '["bun test"]';

// written by 449b133f, 2026-12-05
const REVIEW_ATTEMPT_JSON = {
  declaration_json:
    '{"accountScope":"personal","authorization":"allowed","capabilities":["read-only-review"],"declaredAt":"2026-12-04T08:00:00.000Z","effort":null,"harness":"claude-code","machineId":"machine-corpus","model":null,"quality":"review-capable","subscription":"verified","targets":[{"kind":"any-local-session"}]}',
  scope_json:
    '{"base":"first-parent","baseSha":"cccccccccccccccccccccccccccccccccccccccc","fileCount":1,"files":[{"additions":1,"coverage":"complete","deletions":0,"path":"a.txt","previousPath":null,"status":"modified"}],"headSha":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","includedBytes":90,"includedLines":7,"kind":"commit","parentCount":1,"patchBytes":90,"patchLines":7,"patchSha256":"dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd","repositoryPrefix":"","subject":"second","truncated":false,"workingTreeDirty":false}',
  guarantee_json:
    '{"cliVersion":"2.1.306","effort":null,"managedSettings":"absent","model":"opus","safeMode":true,"settingSources":[],"tools":["Read","Grep","Glob"]}',
  validations_json: '["bun test","bun run check"]',
} as const;

const EXPECTED_ATTEMPT_JSON_FIELDS = {
  declaration: {
    accountScope: 'personal',
    authorization: 'allowed',
    capabilities: ['read-only-review'],
    declaredAt: '2026-12-04T08:00:00.000Z',
    effort: null,
    harness: 'claude-code',
    machineId: 'machine-corpus',
    model: null,
    quality: 'review-capable',
    subscription: 'verified',
    targets: [
      {
        kind: 'any-local-session',
      },
    ],
  },
  guarantee: {
    cliVersion: '2.1.306',
    effort: null,
    managedSettings: 'absent',
    model: 'opus',
    safeMode: true,
    settingSources: [],
    tools: ['Read', 'Grep', 'Glob'],
  },
  scope: {
    base: 'first-parent',
    baseSha: 'cccccccccccccccccccccccccccccccccccccccc',
    fileCount: 1,
    files: [
      {
        additions: 1,
        coverage: 'complete',
        deletions: 0,
        path: 'a.txt',
        previousPath: null,
        status: 'modified',
      },
    ],
    headSha: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    includedBytes: 90,
    includedLines: 7,
    kind: 'commit',
    parentCount: 1,
    patchBytes: 90,
    patchLines: 7,
    patchSha256: 'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
    repositoryPrefix: '',
    subject: 'second',
    truncated: false,
    workingTreeDirty: false,
  },
  validations: ['bun test', 'bun run check'],
};

// written by 449b133f, 2026-12-05
const DESKTOP_SESSION_JSON = {
  declared_pull_requests_json:
    '[{"baseRef":"main","branch":"corpus/branch","host":"github.example.test","number":7,"own":true,"repository":"corpus/project","state":"OPEN","url":"https://github.example.test/corpus/project/pull/7"}]',
  open_suggestions_json: '[{"createdAt":null,"expiresAt":null,"id":"task_1","title":"Corpus proposal","tldr":"tldr"}]',
  prior_cli_session_ids_json: '["cli-corpus-earlier"]',
  resolved_suggestions_json: '{"task_0":"dismissed"}',
  side_session_notes_json:
    '[{"at":"2026-12-05T08:30:00.000Z","report":"Child report.","sessionId":"local_child","title":"Child"}]',
  written_branches_json: '["corpus/branch"]',
} as const;

const EXPECTED_DESKTOP_JSON_FIELDS = {
  declaredPullRequests: [
    {
      baseRef: 'main',
      branch: 'corpus/branch',
      host: 'github.example.test',
      number: 7,
      own: true,
      repository: 'corpus/project',
      state: 'OPEN',
      url: 'https://github.example.test/corpus/project/pull/7',
    },
  ],
  openSuggestions: [
    {
      createdAt: null,
      expiresAt: null,
      id: 'task_1',
      title: 'Corpus proposal',
      tldr: 'tldr',
    },
  ],
  priorCliSessionIds: ['cli-corpus-earlier'],
  resolvedSuggestions: {
    task_0: 'dismissed',
  },
  sideSessionNotes: [
    {
      at: '2026-12-05T08:30:00.000Z',
      report: 'Child report.',
      sessionId: 'local_child',
      title: 'Child',
    },
  ],
  writtenBranches: ['corpus/branch'],
};

// written by 449b133f, 2026-12-05
const CODEX_OBSERVATION_JSON =
  '{"format":"codex-work-v1","sourceSessionId":"codex-corpus","originator":"Codex Desktop","source":"vscode","threadSource":"user","forkedFromId":null,"lastEventAt":"2026-12-05T10:05:00.000Z","latestUserMessageAt":"2026-12-05T10:04:00.000Z","requests":[{"callId":"q1","tool":"request_user_input","askedAt":"2026-12-05T10:01:00.000Z","acknowledgedAt":"2026-12-05T10:02:00.000Z","rejectedAt":null,"questions":[{"id":"question-1","text":"Which threshold?","textTruncated":false,"answeredAt":"2026-12-05T10:03:00.000Z"}]}],"omittedRequests":0,"rejectedRecords":0}';

const EXPECTED_CODEX_OBSERVATION = {
  format: 'codex-work-v1',
  sourceSessionId: 'codex-corpus',
  originator: 'Codex Desktop',
  source: 'vscode',
  threadSource: 'user',
  forkedFromId: null,
  lastEventAt: '2026-12-05T10:05:00.000Z',
  latestUserMessageAt: '2026-12-05T10:04:00.000Z',
  requests: [
    {
      callId: 'q1',
      tool: 'request_user_input',
      askedAt: '2026-12-05T10:01:00.000Z',
      acknowledgedAt: '2026-12-05T10:02:00.000Z',
      rejectedAt: null,
      questions: [
        {
          id: 'question-1',
          text: 'Which threshold?',
          textTruncated: false,
          answeredAt: '2026-12-05T10:03:00.000Z',
        },
      ],
    },
  ],
  omittedRequests: 0,
  rejectedRecords: 0,
  machineId: 'machine-corpus',
  observedAt: '2026-12-05T10:10:00.000Z',
};

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const run = <A, E>(effect: Effect.Effect<A, E>): Promise<A> => Effect.runPromise(effect);

const createStore = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'usage-store-corpus-'));
  roots.push(root);
  const dbPath = path.join(root, 'usage-store.sqlite');
  await run(initializeUsageStore({ dbPath }));
  return dbPath;
};

/** Raw SQL on the store file, as an older writer would have left it. */
const writeRaw = (dbPath: string, statements: (db: Database) => void): void => {
  const db = new Database(dbPath);
  try {
    statements(db);
  } finally {
    db.close();
  }
};

const scope: FrozenDelegationScope = {
  base: 'first-parent',
  baseRef: null,
  baseSha: 'b'.repeat(40),
  commitCount: 1,
  headRef: 'HEAD',
  headSha: 'a'.repeat(40),
  kind: 'commit',
};

const qualification: DelegationQualification = {
  admissibleRouteIds: ['route-a'],
  appliedRules: [],
  assumptions: [],
  checkout: { admittedBy: '/work/example', path: CHECKOUT, projectLabel: 'project' },
  checkoutFacts: null,
  omittedRoutes: 0,
  outcome: 'routes-available',
  purpose: 'delegation',
  qualificationId: QUALIFICATION_ID,
  qualifiedAt: NOW,
  refusal: null,
  request: { action: 'read-only-review', digest: 'd'.repeat(64), taskCategory: 'correctness' },
  routes: [],
  schemaVersion: 1,
  scope,
  validUntil: LATER,
  versions: {
    catalogRevision: 'cat0123456789abc',
    policyRevision: 'pol0123456789abc',
    qualifier: 'delegation-qualifier/1',
    selectorContract: 'delegation-selection/1',
  },
};

/** A finished delegation job and one evaluation of it, written by today's writers. */
const writeDelegationJob = async (dbPath: string): Promise<void> => {
  await run(
    requestDelegationJob({
      dbPath,
      job: {
        accountScope: 'personal',
        action: 'read-only-review',
        checkoutPath: CHECKOUT,
        context: 'personal',
        effort: 'high',
        executorHarness: 'claude-code',
        idempotencyKey: 'caller:corpus:review-1',
        jobId: 'job-corpus',
        launchMarker: '3f6a0c4e-5d7b-4a9c-8e1f-2b3c4d5e6f70',
        machineId: MACHINE,
        modelRequested: 'claude-fixture',
        poolId: `${MACHINE}/claude-code/personal`,
        qualification,
        qualificationId: QUALIFICATION_ID,
        request: {
          action: 'read-only-review',
          checkout: { path: CHECKOUT },
          constraints: [],
          criteria: ['Every public function keeps its contract.'],
          objective: 'Review the change for correctness.',
          schemaVersion: 1,
          scope: { commit: 'HEAD', kind: 'commit' },
          taskCategory: 'correctness',
        },
        requestDigest: 'd'.repeat(64),
        requestedAt: NOW,
        retryOf: null,
        routeId: 'route-a',
        scope,
        selection: {
          kind: 'choice',
          qualificationId: QUALIFICATION_ID,
          routeId: 'route-a',
          selectorVersion: 'calling-model/claude-code',
        },
        selectionDigest: 's'.repeat(64),
        state: 'requested',
        taskCategory: 'correctness',
      },
      limits: { maxAttempts: 2, maxConcurrent: 1 },
    }),
  );
  await run(
    transitionDelegationJob({
      at: LATER,
      dbPath,
      jobId: 'job-corpus',
      patch: {
        executedScope: {
          fileCount: 1,
          files: [{ coverage: 'complete', path: 'src/lock.ts' }],
          includedBytes: 10,
          patchBytes: 10,
          patchSha256: 'f'.repeat(64),
          truncated: false,
          workingTreeDirty: false,
        },
        guarantee: {
          cliVersion: '2.1.303',
          controls: ['tools Read Grep Glob'],
          effort: 'high',
          harness: 'claude-code',
          limits: [],
          model: 'claude-fixture',
        },
        harnessVersion: '2.1.303',
        modelResolved: 'claude-fixture-20261205',
        nativeSessionId: 'native-corpus',
        pid: 4242,
        startedAt: LATER,
        state: 'running',
      },
    }),
  );
  await run(
    transitionDelegationJob({
      at: END,
      dbPath,
      jobId: 'job-corpus',
      patch: {
        endedAt: END,
        exitCode: 0,
        result: {
          excerpt: null,
          kind: 'review',
          review: {
            checks: ['read the patch'],
            coverage: { notReviewed: [], reviewed: 'Everything.' },
            findings: [],
            limits: [],
            summary: 'Looks correct.',
          },
        },
        state: 'finished',
        usage: { cachedInputTokens: 10, inputTokens: 100, outputTokens: 20, source: 'harness-reported' },
      },
    }),
  );
  await run(
    recordDelegationEvaluation({
      dbPath,
      evaluation: {
        author: 'calling-model',
        authorLabel: 'claude-code',
        checks: ['bun test'],
        evaluationId: 'evaluation-corpus',
        jobId: 'job-corpus',
        kind: 'verification',
        note: 'Confirmed by re-reading the file.',
        recordedAt: '2026-12-05T10:11:00.000Z',
        verdict: 'confirmed',
      },
    }),
  );
};

const declaration: ExecutorDeclaration = {
  accountScope: 'personal',
  authorization: 'allowed',
  capabilities: ['read-only-review'],
  declaredAt: '2026-12-04T08:00:00.000Z',
  effort: null,
  harness: 'claude-code',
  machineId: MACHINE,
  model: null,
  quality: 'review-capable',
  subscription: 'verified',
  targets: [{ kind: 'any-local-session' }],
};

/** A running review attempt with every JSON column filled, written by today's writers. */
const writeReviewAttempt = async (dbPath: string): Promise<void> => {
  const pool = `declared:["${MACHINE}","claude-code","personal"]`;
  await run(
    requestReviewAttempt({
      attempt: {
        attemptId: 'attempt-corpus',
        candidateId: pool,
        declaration,
        executorHarness: 'claude-code',
        idempotencyKey: 'k'.repeat(64),
        machineId: MACHINE,
        requestedAt: NOW,
        reservation: { baseSha: 'c'.repeat(40), headSha: 'b'.repeat(40), maxConcurrent: 8, poolId: pool },
        state: 'requested',
        target: {
          checkoutOrigin: 'desktop-cwd',
          checkoutPath: CHECKOUT,
          desktopSessionId: 'local_corpus',
          harness: 'claude',
          projectLabel: 'project',
          sessionTitle: 'Corpus session',
          sourceSessionId: 'cli-corpus',
        },
      },
      dbPath,
    }),
  );
  await run(
    transitionReviewAttempt({
      at: LATER,
      attemptId: 'attempt-corpus',
      dbPath,
      patch: {
        guarantee: {
          cliVersion: '2.1.306',
          effort: null,
          managedSettings: 'absent',
          model: 'opus',
          safeMode: true,
          settingSources: [],
          tools: ['Read', 'Grep', 'Glob'],
        },
        scope: {
          base: 'first-parent',
          baseSha: 'c'.repeat(40),
          fileCount: 1,
          files: [
            { additions: 1, coverage: 'complete', deletions: 0, path: 'a.txt', previousPath: null, status: 'modified' },
          ],
          headSha: 'b'.repeat(40),
          includedBytes: 90,
          includedLines: 7,
          kind: 'commit',
          parentCount: 1,
          patchBytes: 90,
          patchLines: 7,
          patchSha256: 'd'.repeat(64),
          repositoryPrefix: '',
          subject: 'second',
          truncated: false,
          workingTreeDirty: false,
        },
        startedAt: LATER,
        state: 'running',
        validations: ['bun test', 'bun run check'],
      },
    }),
  );
};

/** One Claude Desktop session observation, written by today's importer. */
const writeDesktopSession = async (dbPath: string): Promise<void> => {
  const observation = parseClaudeDesktopSessionObservation({
    accountDirectory: 'account-a',
    archived: false,
    branch: 'corpus/branch',
    cliSessionId: 'cli-corpus',
    completedTurns: 3,
    createdAt: '2026-12-04T08:00:00.000Z',
    cwd: CHECKOUT,
    declaredPullRequests: [],
    desktopSessionId: 'local_corpus',
    effort: 'high',
    fileModifiedAt: '2026-12-05T09:00:00.000Z',
    filePath: '.config/Claude/claude-code-sessions/account-a/org-a/local_corpus.json',
    format: 'claude-desktop-session-v1',
    lastActivityAt: '2026-12-05T09:00:00.000Z',
    lastTurnReport: 'Last turn report.',
    machineId: MACHINE,
    model: 'claude-fixture',
    observedAt: '2026-12-05T09:05:00.000Z',
    openSuggestions: [],
    organizationDirectory: 'org-a',
    originCwd: '/work/example',
    priorCliSessionIds: [],
    resolvedSuggestions: {},
    sideSessionNotes: [],
    sourceBranch: 'main',
    spawnedFrom: null,
    title: 'Corpus desktop session',
    titleSource: 'auto',
    turnSummary: null,
    unsupportedReason: null,
    worktreePath: null,
    wrapUpDescription: null,
    writtenBranches: [],
  });
  if (observation === null) {
    throw new Error('The desktop session fixture no longer parses.');
  }
  await run(
    importClaudeDesktopSessions({
      collectedAt: new Date('2026-12-05T09:05:00.000Z'),
      completeness: { filesParsed: 1, filesSeen: 1, rejected: 0, truncated: false, unsupported: 0 },
      dbPath,
      machineId: MACHINE,
      observations: [observation],
    }),
  );
};

/** One Codex work observation, written by today's importer. */
const writeCodexObservation = async (dbPath: string): Promise<void> => {
  const observation = parseCodexWorkObservation({
    forkedFromId: null,
    format: 'codex-work-v1',
    lastEventAt: '2026-12-05T10:05:00.000Z',
    latestUserMessageAt: null,
    omittedRequests: 0,
    originator: 'Codex Desktop',
    rejectedRecords: 0,
    requests: [],
    source: 'vscode',
    sourceSessionId: 'codex-corpus',
    threadSource: 'user',
  });
  if (observation === null) {
    throw new Error('The Codex observation fixture no longer parses.');
  }
  await run(importCodexWorkObservations({ dbPath, machineId: MACHINE, observations: [observation], observedAt: END }));
};

describe('persisted JSON corpus (append-only samples, ADR 0075 rule 3)', () => {
  test('every work thread event kind still reads from the text an older writer stored', async () => {
    const dbPath = await createStore();
    writeRaw(dbPath, (db) => {
      const insert = db.query(
        `INSERT INTO work_thread_events(event_id, thread_id, at, event_json)
         VALUES (json_extract(?1, '$.eventId'), json_extract(?1, '$.threadId'), json_extract(?1, '$.at'), ?1)`,
      );
      for (const text of EVENT_JSON) {
        insert.run(text);
      }
    });

    const read = await run(queryWorkThreadEvents({ dbPath, threadIds: [KEPT_THREAD, MEMBER_THREAD] }));

    expect(read).toEqual<unknown>({ events: EXPECTED_EVENTS, skipped: 0 });
    expect(new Set(read.events.map((event) => event.kind))).toEqual(new Set(WORK_THREAD_EVENT_KINDS));
  });

  test('a stored Jira synchronization checkpoint still reads as present', async () => {
    const dbPath = await createStore();
    writeRaw(dbPath, (db) => {
      db.query('INSERT INTO jira_sync_state(machine_id, state_json) VALUES (?, ?)').run(MACHINE, JIRA_STATE_JSON);
    });

    expect(await run(queryJiraSyncState({ dbPath, machineId: MACHINE }))).toEqual({
      kind: 'present',
      state: {
        checkedThrough: '2026-12-05T10:05:00.000Z',
        fullScanAt: '2026-12-05T10:00:00.000Z',
        knownKeys: ['CORP-7', 'CORP-8'],
        pendingKeys: ['CORP-8'],
      },
    });
  });

  test('a stored work thread command result still replays for the same command id', async () => {
    const dbPath = await createStore();
    writeRaw(dbPath, (db) => {
      db.query('INSERT INTO work_thread_commands(command_id, result_json, recorded_at) VALUES (?, ?, ?)').run(
        REPLAYED_COMMAND,
        COMMAND_RESULT_JSON,
        LATER,
      );
    });

    const replayed = await run(
      applyWorkThreadCommand({
        command: { commandId: REPLAYED_COMMAND, op: 'rename', threadId: KEPT_THREAD, title: 'Not applied again' },
        dbPath,
        machineId: MACHINE,
        now: END,
      }),
    );

    expect(replayed).toEqual({ applied: false, followRevision: 2, ok: true, threadId: KEPT_THREAD });
  });

  test('a stored delegation job and evaluation still read with every JSON column', async () => {
    const dbPath = await createStore();
    await writeDelegationJob(dbPath);
    writeRaw(dbPath, (db) => {
      db.query(
        `UPDATE delegation_jobs SET request_json = ?, qualification_json = ?, selection_json = ?, scope_json = ?,
           executed_scope_json = ?, guarantee_json = ?, result_json = ?, usage_json = ? WHERE job_id = 'job-corpus'`,
      ).run(
        DELEGATION_JOB_JSON.request_json,
        DELEGATION_JOB_JSON.qualification_json,
        DELEGATION_JOB_JSON.selection_json,
        DELEGATION_JOB_JSON.scope_json,
        DELEGATION_JOB_JSON.executed_scope_json,
        DELEGATION_JOB_JSON.guarantee_json,
        DELEGATION_JOB_JSON.result_json,
        DELEGATION_JOB_JSON.usage_json,
      );
      db.query("UPDATE delegation_evaluations SET checks_json = ? WHERE evaluation_id = 'evaluation-corpus'").run(
        EVALUATION_CHECKS_JSON,
      );
    });

    const { jobs, skipped } = await run(queryDelegationJobs({ dbPath }));
    expect(skipped).toBe(0);
    expect(jobs).toHaveLength(1);
    const [job] = jobs;
    expect({
      executedScope: job?.executedScope,
      guarantee: job?.guarantee,
      qualification: job?.qualification,
      request: job?.request,
      result: job?.result,
      scope: job?.scope,
      selection: job?.selection,
      usage: job?.usage,
    }).toEqual<unknown>(EXPECTED_JOB_JSON_FIELDS);

    const evaluations = await run(queryDelegationEvaluations({ dbPath, jobIds: ['job-corpus'] }));
    expect(evaluations.skipped).toBe(0);
    expect(evaluations.evaluations.map((evaluation) => evaluation.checks)).toEqual([['bun test']]);
  });

  test('a stored review attempt still reads with every JSON column', async () => {
    const dbPath = await createStore();
    await writeReviewAttempt(dbPath);
    writeRaw(dbPath, (db) => {
      db.query(
        `UPDATE review_attempts SET declaration_json = ?, scope_json = ?, guarantee_json = ?, validations_json = ?
         WHERE attempt_id = 'attempt-corpus'`,
      ).run(
        REVIEW_ATTEMPT_JSON.declaration_json,
        REVIEW_ATTEMPT_JSON.scope_json,
        REVIEW_ATTEMPT_JSON.guarantee_json,
        REVIEW_ATTEMPT_JSON.validations_json,
      );
    });

    const { attempts, skipped } = await run(queryReviewAttempts({ dbPath }));
    expect(skipped).toBe(0);
    expect(attempts).toHaveLength(1);
    const [attempt] = attempts;
    expect({
      declaration: attempt?.declaration,
      guarantee: attempt?.guarantee,
      scope: attempt?.scope,
      validations: attempt?.validations,
    }).toEqual<unknown>(EXPECTED_ATTEMPT_JSON_FIELDS);
  });

  test('a stored Claude Desktop session still reads with all six JSON columns', async () => {
    const dbPath = await createStore();
    await writeDesktopSession(dbPath);
    writeRaw(dbPath, (db) => {
      db.query(
        `UPDATE claude_desktop_sessions SET declared_pull_requests_json = ?, open_suggestions_json = ?,
           prior_cli_session_ids_json = ?, resolved_suggestions_json = ?, side_session_notes_json = ?,
           written_branches_json = ?`,
      ).run(
        DESKTOP_SESSION_JSON.declared_pull_requests_json,
        DESKTOP_SESSION_JSON.open_suggestions_json,
        DESKTOP_SESSION_JSON.prior_cli_session_ids_json,
        DESKTOP_SESSION_JSON.resolved_suggestions_json,
        DESKTOP_SESSION_JSON.side_session_notes_json,
        DESKTOP_SESSION_JSON.written_branches_json,
      );
    });

    const { observations, skipped } = await run(queryClaudeDesktopSessions({ dbPath, machineId: MACHINE }));
    expect(skipped).toBe(0);
    expect(observations).toHaveLength(1);
    const [session] = observations;
    expect({
      declaredPullRequests: session?.declaredPullRequests,
      openSuggestions: session?.openSuggestions,
      priorCliSessionIds: session?.priorCliSessionIds,
      resolvedSuggestions: session?.resolvedSuggestions,
      sideSessionNotes: session?.sideSessionNotes,
      writtenBranches: session?.writtenBranches,
    }).toEqual<unknown>(EXPECTED_DESKTOP_JSON_FIELDS);
  });

  test('a stored Codex work observation still reads', async () => {
    const dbPath = await createStore();
    await writeCodexObservation(dbPath);
    writeRaw(dbPath, (db) => {
      db.query('UPDATE codex_work_observations SET observation_json = ?').run(CODEX_OBSERVATION_JSON);
    });

    const read = await run(
      queryCodexWorkObservations({ dbPath, machineId: MACHINE, sourceSessionIds: ['codex-corpus'] }),
    );
    expect(read.skipped).toBe(0);
    expect(read.observations).toEqual<unknown>([EXPECTED_CODEX_OBSERVATION]);
  });
});
