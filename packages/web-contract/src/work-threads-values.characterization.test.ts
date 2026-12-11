/**
 * The public answers of the Work threads contract for the values it reads through report-core (plan 148,
 * decision 9): a Work thread, a link, an event, the checkout status, pull request and Jira issue facts, and
 * the API value of the Work thread's volume. Recorded first on the bridges that called each report-core parser
 * and read its `null` as a refusal, then held unchanged by the schemas that replace them. Each case runs at
 * every place of the list and detail answers that holds a value of its family, through the Standard Schema
 * seam oRPC calls on the server and through the throwing parser the browser decodes with. No request
 * carries one of these values, so answers are the only seam.
 *
 * An accepted value is compared as its exact JSON text, key order included (runs of twenty or more of one
 * character are written `«c×n»`), and the whole answer deep-equal around it. A refusal (`null` below) is
 * one issue at the value's spot reading `Invalid Work thread value.`, and nothing else.
 */
import { describe, expect, test } from 'bun:test';
import { type StandardSchemaLike, standardOutcome } from './test-fixtures/standard-schema';
import {
  parseWorkThreadsDetailOutput,
  parseWorkThreadsListOutput,
  workThreadsDetailOutputSchema,
  workThreadsListOutputSchema,
} from './work-threads';
import { type Placement, valueAt, valueFamilies } from './work-threads-values.characterization.test-fixture';

const REFUSAL = 'Invalid Work thread value.';

const compact = (json: string): string =>
  json.replace(/(.)\1{19,}/gu, (run, character: string) => `«${character}×${String(run.length)}»`);

/** Recorded on the bridges at `8047a15a`: the decoded value's JSON, or `null` for a refusal. */
const RECORDED: Readonly<Record<string, Readonly<Record<string, string | null>>>> = {
  thread: {
    'every optional key null':
      '{"createdAt":"2026-10-24T10:00:00.000Z","doneAt":null,"doneReason":null,"followRevision":1,"followState":"following","intent":null,"machineId":"machine-a","note":null,"objective":null,"origin":"user","originKey":null,"projectLabel":null,"threadId":"10000000-0000-4000-8000-000000000001","title":"Synthetic task","updatedAt":"2026-10-24T10:00:00.000Z","waitingFor":null,"waitingOn":null}',
    'every optional key absent':
      '{"createdAt":"2026-10-24T10:00:00.000Z","doneAt":null,"doneReason":null,"followRevision":1,"followState":"following","intent":null,"machineId":"machine-a","note":null,"objective":null,"origin":"user","originKey":null,"projectLabel":null,"threadId":"10000000-0000-4000-8000-000000000001","title":"Synthetic task","updatedAt":"2026-10-24T10:00:00.000Z","waitingFor":null,"waitingOn":null}',
    'keys in reverse order':
      '{"createdAt":"2026-10-24T10:00:00.000Z","doneAt":null,"doneReason":null,"followRevision":1,"followState":"following","intent":null,"machineId":"machine-a","note":null,"objective":null,"origin":"user","originKey":null,"projectLabel":null,"threadId":"10000000-0000-4000-8000-000000000001","title":"Synthetic task","updatedAt":"2026-10-24T10:00:00.000Z","waitingFor":null,"waitingOn":null}',
    'waiting, every text at its bound':
      '{"createdAt":"2026-10-24T10:00:00.000Z","doneAt":null,"doneReason":null,"followRevision":1,"followState":"waiting","intent":"review","machineId":"machine-a","note":"«n×2000»","objective":"«o×512»","origin":"pull-request","originKey":"github.com/test/repo#42","projectLabel":"«p×200»","threadId":"10000000-0000-4000-8000-000000000001","title":"«t×200»","updatedAt":"2026-10-24T10:00:00.000Z","waitingFor":"«w×256»","waitingOn":{"kind":"pull-request-review","linkKey":"github.com/test/repo#42","since":"2026-10-24T10:00:00.000Z"}}',
    'done with its date and reason':
      '{"createdAt":"2026-10-24T10:00:00.000Z","doneAt":"2026-10-24T12:00:00.000Z","doneReason":"«r×512»","followRevision":1,"followState":"done","intent":"change","machineId":"machine-a","note":null,"objective":null,"origin":"jira-issue","originKey":"jira:default/ABC-1","projectLabel":null,"threadId":"10000000-0000-4000-8000-000000000001","title":"Synthetic task","updatedAt":"2026-10-24T10:00:00.000Z","waitingFor":null,"waitingOn":null}',
    'a session origin':
      '{"createdAt":"2026-10-24T10:00:00.000Z","doneAt":null,"doneReason":null,"followRevision":1,"followState":"following","intent":null,"machineId":"machine-a","note":null,"objective":null,"origin":"session","originKey":"session:machine-a/codex/one","projectLabel":null,"threadId":"10000000-0000-4000-8000-000000000001","title":"Synthetic task","updatedAt":"2026-10-24T10:00:00.000Z","waitingFor":null,"waitingOn":null}',
    'instants spelled with an offset and without milliseconds':
      '{"createdAt":"2026-10-24T10:00:00.000Z","doneAt":null,"doneReason":null,"followRevision":1,"followState":"waiting","intent":"review","machineId":"machine-a","note":"«n×2000»","objective":"«o×512»","origin":"pull-request","originKey":"github.com/test/repo#42","projectLabel":"«p×200»","threadId":"10000000-0000-4000-8000-000000000001","title":"«t×200»","updatedAt":"2026-10-24T10:00:00.000Z","waitingFor":"«w×256»","waitingOn":{"kind":"jira-update","linkKey":"jira:default/ABC-1","since":"2026-10-24T10:30:00.000Z"}}',
    'an instant in a date-only spelling':
      '{"createdAt":"2026-10-24T00:00:00.000Z","doneAt":null,"doneReason":null,"followRevision":1,"followState":"following","intent":null,"machineId":"machine-a","note":null,"objective":null,"origin":"user","originKey":null,"projectLabel":null,"threadId":"10000000-0000-4000-8000-000000000001","title":"Synthetic task","updatedAt":"2026-10-24T10:00:00.000Z","waitingFor":null,"waitingOn":null}',
    'a revision at the largest safe integer':
      '{"createdAt":"2026-10-24T10:00:00.000Z","doneAt":null,"doneReason":null,"followRevision":9007199254740991,"followState":"following","intent":null,"machineId":"machine-a","note":null,"objective":null,"origin":"user","originKey":null,"projectLabel":null,"threadId":"10000000-0000-4000-8000-000000000001","title":"Synthetic task","updatedAt":"2026-10-24T10:00:00.000Z","waitingFor":null,"waitingOn":null}',
    null: null,
    'a list': null,
    'a string': null,
    'title missing': null,
    'an extra key': null,
    'an own __proto__ key': null,
    'title a number': null,
    'title blank': null,
    'title one over its bound': null,
    'note one over its bound': null,
    'machine id empty': null,
    'createdAt not an instant': null,
    'createdAt a number': null,
    'an unknown follow state': null,
    'an unknown intent': null,
    'an unknown origin': null,
    'revision zero': null,
    'revision fractional': null,
    'thread id not a UUID': null,
    'thread id in upper case': null,
    'a user task with an origin key': null,
    'a pull request task without its key': null,
    'done without its date': null,
    'followed with a done date': null,
    'followed with a done reason': null,
    'followed with what it waits for': null,
    'followed with a wait': null,
    'a wait of an unknown kind': null,
    'a wait with an extra key': null,
    'a wait whose date does not read': null,
  },
  link: {
    'attached, detachedAt null':
      '{"createdAt":"2026-10-24T10:00:00.000Z","detachedAt":null,"key":"github.com/test/repo#42","kind":"pull-request","linkId":"10000000-0000-4000-8000-000000000002","provenance":"user","threadId":"10000000-0000-4000-8000-000000000001"}',
    'detachedAt absent':
      '{"createdAt":"2026-10-24T10:00:00.000Z","detachedAt":null,"key":"github.com/test/repo#42","kind":"pull-request","linkId":"10000000-0000-4000-8000-000000000002","provenance":"user","threadId":"10000000-0000-4000-8000-000000000001"}',
    detached:
      '{"createdAt":"2026-10-24T10:00:00.000Z","detachedAt":"2026-10-25T10:00:00.000Z","key":"github.com/test/repo#42","kind":"pull-request","linkId":"10000000-0000-4000-8000-000000000002","provenance":"declared","threadId":"10000000-0000-4000-8000-000000000001"}',
    'keys in reverse order':
      '{"createdAt":"2026-10-24T10:00:00.000Z","detachedAt":null,"key":"github.com/test/repo#42","kind":"pull-request","linkId":"10000000-0000-4000-8000-000000000002","provenance":"user","threadId":"10000000-0000-4000-8000-000000000001"}',
    'a Jira issue key':
      '{"createdAt":"2026-10-24T10:00:00.000Z","detachedAt":null,"key":"jira:default/ABC-1","kind":"jira-issue","linkId":"10000000-0000-4000-8000-000000000002","provenance":"origin","threadId":"10000000-0000-4000-8000-000000000001"}',
    'a session key':
      '{"createdAt":"2026-10-24T10:00:00.000Z","detachedAt":null,"key":"session:machine-a/codex/one","kind":"session","linkId":"10000000-0000-4000-8000-000000000002","provenance":"launched","threadId":"10000000-0000-4000-8000-000000000001"}',
    'a branch key':
      '{"createdAt":"2026-10-24T10:00:00.000Z","detachedAt":null,"key":"branch:github.com/test/repo@feature/x","kind":"branch","linkId":"10000000-0000-4000-8000-000000000002","provenance":"user","threadId":"10000000-0000-4000-8000-000000000001"}',
    'instants spelled with an offset':
      '{"createdAt":"2026-10-24T10:00:00.000Z","detachedAt":"2026-10-25T10:00:00.000Z","key":"github.com/test/repo#42","kind":"pull-request","linkId":"10000000-0000-4000-8000-000000000002","provenance":"user","threadId":"10000000-0000-4000-8000-000000000001"}',
    null: null,
    'key missing': null,
    'an extra key': null,
    'a key of another kind': null,
    'a key one over its bound': null,
    'an unknown kind': null,
    'an unknown provenance': null,
    'link id not a UUID': null,
    'createdAt not an instant': null,
    'detachedAt a number': null,
  },
  event: {
    'every optional key absent':
      '{"acknowledgedRemainders":[],"at":"2026-10-24T10:00:00.000Z","eventId":"10000000-0000-4000-8000-000000000003","fromState":null,"kind":"created","linkKey":null,"reason":null,"threadId":"10000000-0000-4000-8000-000000000001","toState":null}',
    'every optional key null':
      '{"acknowledgedRemainders":[],"at":"2026-10-24T10:00:00.000Z","eventId":"10000000-0000-4000-8000-000000000003","fromState":null,"kind":"created","linkKey":null,"reason":null,"threadId":"10000000-0000-4000-8000-000000000001","toState":null}',
    'every list and text at its bound':
      '{"acknowledgedRemainders":["0«r×510»","1«r×510»","2«r×510»","3«r×510»","4«r×510»","5«r×510»","6«r×510»","7«r×510»","8«r×510»","9«r×510»","10«r×510»","11«r×510»","12«r×510»","13«r×510»","14«r×510»","15«r×510»"],"at":"2026-10-24T10:00:00.000Z","eventId":"10000000-0000-4000-8000-000000000003","fromState":"following","kind":"follow-state","linkKey":"github.com/test/repo#42","reason":"«r×2000»","threadId":"10000000-0000-4000-8000-000000000001","toState":"done"}',
    'keys in reverse order':
      '{"acknowledgedRemainders":["0«r×510»","1«r×510»","2«r×510»","3«r×510»","4«r×510»","5«r×510»","6«r×510»","7«r×510»","8«r×510»","9«r×510»","10«r×510»","11«r×510»","12«r×510»","13«r×510»","14«r×510»","15«r×510»"],"at":"2026-10-24T10:00:00.000Z","eventId":"10000000-0000-4000-8000-000000000003","fromState":"following","kind":"follow-state","linkKey":"github.com/test/repo#42","reason":"«r×2000»","threadId":"10000000-0000-4000-8000-000000000001","toState":"done"}',
    'an empty remainder list':
      '{"acknowledgedRemainders":[],"at":"2026-10-24T10:00:00.000Z","eventId":"10000000-0000-4000-8000-000000000003","fromState":null,"kind":"created","linkKey":null,"reason":null,"threadId":"10000000-0000-4000-8000-000000000001","toState":null}',
    'an instant spelled with an offset':
      '{"acknowledgedRemainders":[],"at":"2026-10-24T10:00:00.000Z","eventId":"10000000-0000-4000-8000-000000000003","fromState":null,"kind":"created","linkKey":null,"reason":null,"threadId":"10000000-0000-4000-8000-000000000001","toState":null}',
    'a combination':
      '{"acknowledgedRemainders":[],"at":"2026-10-24T10:00:00.000Z","eventId":"10000000-0000-4000-8000-000000000003","fromState":null,"kind":"combined","linkKey":"jira:default/ABC-1","reason":null,"threadId":"10000000-0000-4000-8000-000000000001","toState":null}',
    null: null,
    'event id missing': null,
    'an extra key': null,
    'an unknown kind': null,
    'an unknown follow state': null,
    'one remainder over the list bound': null,
    'a blank remainder': null,
    'a remainder one over its bound': null,
    'a remainder not a string': null,
    'a reason one over its bound': null,
    'at not an instant': null,
  },
  'checkout status': {
    'every optional key absent':
      '{"ahead":null,"behind":null,"branch":null,"checkoutPath":"/work/repo","dirty":null,"headSha":null,"lastCommitAt":null,"machineId":"machine-a","modifiedCount":null,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","stagedCount":null,"untrackedCount":null,"upstream":null}',
    'every optional key null':
      '{"ahead":null,"behind":null,"branch":null,"checkoutPath":"/work/repo","dirty":null,"headSha":null,"lastCommitAt":null,"machineId":"machine-a","modifiedCount":null,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","stagedCount":null,"untrackedCount":null,"upstream":null}',
    'every field, texts at their bounds':
      '{"ahead":2,"behind":0,"branch":"«b×256»","checkoutPath":"/«p×4095»","dirty":true,"headSha":"abc123","lastCommitAt":"2026-10-24T10:00:00.000Z","machineId":"«m×512»","modifiedCount":3,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","stagedCount":9007199254740991,"untrackedCount":0,"upstream":"origin/feature"}',
    'keys in reverse order':
      '{"ahead":2,"behind":0,"branch":"«b×256»","checkoutPath":"/«p×4095»","dirty":true,"headSha":"abc123","lastCommitAt":"2026-10-24T10:00:00.000Z","machineId":"«m×512»","modifiedCount":3,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","stagedCount":9007199254740991,"untrackedCount":0,"upstream":"origin/feature"}',
    'unknown keys, dropped':
      '{"ahead":null,"behind":null,"branch":null,"checkoutPath":"/work/repo","dirty":null,"headSha":null,"lastCommitAt":null,"machineId":"machine-a","modifiedCount":null,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","stagedCount":null,"untrackedCount":null,"upstream":null}',
    'an own __proto__ key carrying a branch':
      '{"ahead":null,"behind":null,"branch":null,"checkoutPath":"/work/repo","dirty":null,"headSha":null,"lastCommitAt":null,"machineId":"machine-a","modifiedCount":null,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","stagedCount":null,"untrackedCount":null,"upstream":null}',
    'instants spelled with an offset and as milliseconds':
      '{"ahead":null,"behind":null,"branch":null,"checkoutPath":"/work/repo","dirty":null,"headSha":null,"lastCommitAt":"2025-10-24T10:00:00.000Z","machineId":"machine-a","modifiedCount":null,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","stagedCount":null,"untrackedCount":null,"upstream":null}',
    'a failed read':
      '{"ahead":null,"behind":null,"branch":null,"checkoutPath":"/work/repo","dirty":null,"headSha":null,"lastCommitAt":null,"machineId":"machine-a","modifiedCount":null,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"timeout","stagedCount":null,"untrackedCount":null,"upstream":null}',
    null: 'null',
    'checkout path missing': null,
    'checkout path blank': null,
    'checkout path one over its bound': null,
    'branch one over its bound': null,
    'an unknown outcome': null,
    'a negative count': null,
    'a fractional count': null,
    'a count past the safe integers': null,
    'dirty a string': null,
    'observedAt not an instant': null,
    'observedAt an object': null,
  },
  'pull request': {
    'every optional key absent':
      '{"accountLabel":null,"baseRef":null,"checksRollup":null,"closedAt":null,"createdAt":null,"discoveryRole":null,"draft":null,"headRef":null,"host":"github.com","machineId":"machine-a","mergeable":null,"mergeStateStatus":null,"mergedAt":null,"number":42,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"repository":"test/repo","reviewDecision":null,"state":null,"title":null,"unresolvedReviewThreads":null,"updatedAt":null,"url":null}',
    'every optional key null':
      '{"accountLabel":null,"baseRef":null,"checksRollup":null,"closedAt":null,"createdAt":null,"discoveryRole":null,"draft":null,"headRef":null,"host":"github.com","machineId":"machine-a","mergeable":null,"mergeStateStatus":null,"mergedAt":null,"number":42,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"repository":"test/repo","reviewDecision":null,"state":null,"title":null,"unresolvedReviewThreads":null,"updatedAt":null,"url":null}',
    'every field, texts at their bounds':
      '{"accountLabel":"account","baseRef":"main","checksRollup":"pending","closedAt":null,"createdAt":"2026-10-20T10:00:00.000Z","crossRepository":false,"discoveryRole":"review-requested","draft":false,"headRef":"feature","history":{"complete":true,"items":[{"actor":"reviewer","at":"2026-10-21T10:00:00.000Z","kind":"approved"},{"actor":null,"at":"2026-10-22T10:00:00.000Z","kind":"ready-for-review"}]},"host":"github.com","machineId":"machine-a","mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","mergedAt":null,"number":9007199254740991,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":"«m×512»","repository":"test/repo","reviewDecision":"APPROVED","state":"OPEN","title":"«t×256»","unresolvedReviewThreads":0,"updatedAt":"2026-10-24T10:00:00.000Z","url":"https://github.com/test/repo/pull/42"}',
    'keys in reverse order':
      '{"accountLabel":"account","baseRef":"main","checksRollup":"pending","closedAt":null,"createdAt":"2026-10-20T10:00:00.000Z","crossRepository":false,"discoveryRole":"review-requested","draft":false,"headRef":"feature","history":{"complete":true,"items":[{"actor":"reviewer","at":"2026-10-21T10:00:00.000Z","kind":"approved"},{"actor":null,"at":"2026-10-22T10:00:00.000Z","kind":"ready-for-review"}]},"host":"github.com","machineId":"machine-a","mergeable":"MERGEABLE","mergeStateStatus":"CLEAN","mergedAt":null,"number":9007199254740991,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":"«m×512»","repository":"test/repo","reviewDecision":"APPROVED","state":"OPEN","title":"«t×256»","unresolvedReviewThreads":0,"updatedAt":"2026-10-24T10:00:00.000Z","url":"https://github.com/test/repo/pull/42"}',
    'a fork, merged':
      '{"accountLabel":null,"baseRef":null,"checksRollup":null,"closedAt":null,"createdAt":null,"crossRepository":true,"discoveryRole":null,"draft":null,"headRef":null,"host":"github.com","machineId":"machine-a","mergeable":null,"mergeStateStatus":null,"mergedAt":"2026-10-24T10:00:00.000Z","number":42,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"repository":"test/repo","reviewDecision":null,"state":"MERGED","title":null,"unresolvedReviewThreads":null,"updatedAt":null,"url":null}',
    'closed without merging':
      '{"accountLabel":null,"baseRef":null,"checksRollup":null,"closedAt":"2026-10-24T10:00:00.000Z","createdAt":null,"discoveryRole":null,"draft":null,"headRef":null,"host":"github.com","machineId":"machine-a","mergeable":null,"mergeStateStatus":null,"mergedAt":null,"number":42,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"repository":"test/repo","reviewDecision":null,"state":"CLOSED","title":null,"unresolvedReviewThreads":null,"updatedAt":null,"url":null}',
    'an empty history':
      '{"accountLabel":null,"baseRef":null,"checksRollup":null,"closedAt":null,"createdAt":null,"discoveryRole":null,"draft":null,"headRef":null,"history":{"complete":false,"items":[]},"host":"github.com","machineId":"machine-a","mergeable":null,"mergeStateStatus":null,"mergedAt":null,"number":42,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"repository":"test/repo","reviewDecision":null,"state":null,"title":null,"unresolvedReviewThreads":null,"updatedAt":null,"url":null}',
    'unknown keys at every level, dropped':
      '{"accountLabel":null,"baseRef":null,"checksRollup":null,"closedAt":null,"createdAt":null,"discoveryRole":null,"draft":null,"headRef":null,"history":{"complete":true,"items":[{"actor":null,"at":"2026-10-24T10:00:00.000Z","kind":"closed"}]},"host":"github.com","machineId":"machine-a","mergeable":null,"mergeStateStatus":null,"mergedAt":null,"number":42,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"repository":"test/repo","reviewDecision":null,"state":null,"title":null,"unresolvedReviewThreads":null,"updatedAt":null,"url":null}',
    'an own __proto__ key carrying a title':
      '{"accountLabel":null,"baseRef":null,"checksRollup":null,"closedAt":null,"createdAt":null,"discoveryRole":null,"draft":null,"headRef":null,"host":"github.com","machineId":"machine-a","mergeable":null,"mergeStateStatus":null,"mergedAt":null,"number":42,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"repository":"test/repo","reviewDecision":null,"state":null,"title":null,"unresolvedReviewThreads":null,"updatedAt":null,"url":null}',
    'observedAt as milliseconds':
      '{"accountLabel":null,"baseRef":null,"checksRollup":null,"closedAt":null,"createdAt":null,"discoveryRole":null,"draft":null,"headRef":null,"host":"github.com","machineId":"machine-a","mergeable":null,"mergeStateStatus":null,"mergedAt":null,"number":42,"observedAt":"2025-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"repository":"test/repo","reviewDecision":null,"state":null,"title":null,"unresolvedReviewThreads":null,"updatedAt":null,"url":null}',
    'a failed read':
      '{"accountLabel":null,"baseRef":null,"checksRollup":null,"closedAt":null,"createdAt":null,"discoveryRole":null,"draft":null,"headRef":null,"host":"github.com","machineId":"machine-a","mergeable":null,"mergeStateStatus":null,"mergedAt":null,"number":42,"observedAt":"2026-10-24T10:00:00.000Z","outcome":"unauthenticated","outcomeMessage":"Sign in.","repository":"test/repo","reviewDecision":null,"state":null,"title":null,"unresolvedReviewThreads":null,"updatedAt":null,"url":null}',
    null: 'null',
    'repository missing': null,
    'host blank': null,
    'title one over its bound': null,
    'number zero': null,
    'number fractional': null,
    'an unknown outcome': null,
    'an unknown state': null,
    'an unknown mergeable answer': null,
    'crossRepository null': null,
    'a lifecycle date with an offset': null,
    'a milestone of an unknown kind': null,
    'one milestone over the history bound': null,
    'a history without its completeness': null,
    'unresolved threads negative': null,
    'observedAt not an instant': null,
  },
  'Jira issue': {
    'every optional key absent':
      '{"assigneeLabel":null,"commentCount":null,"comments":[],"key":"ABC-1","machineId":"machine-a","observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"parentKey":null,"sprint":null,"status":null,"statusCategory":null,"summary":null,"updatedAt":null}',
    'every optional key null':
      '{"assigneeLabel":null,"commentCount":null,"comments":[],"key":"ABC-1","machineId":"machine-a","observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"parentKey":null,"sprint":null,"status":null,"statusCategory":null,"summary":null,"updatedAt":null}',
    'every field, texts and lists at their bounds':
      '{"assigneeLabel":"«a×64»","commentCount":12,"comments":[{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"0"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"1"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"2"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"3"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"4"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"5"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"6"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"7"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"8"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"9"}],"handedOff":true,"key":"ABC-1","machineId":"machine-a","observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"parentKey":"ABC-0","sprint":"Sprint 1","status":"In Review","statusCategory":"in-progress","summary":"«s×256»","updatedAt":"2026-10-24T10:00:00.000Z","url":"https://example.atlassian.net/browse/ABC-1"}',
    'keys in reverse order':
      '{"assigneeLabel":"«a×64»","commentCount":12,"comments":[{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"0"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"1"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"2"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"3"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"4"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"5"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"6"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"7"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"8"},{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"«e×280»","id":"9"}],"handedOff":true,"key":"ABC-1","machineId":"machine-a","observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"parentKey":"ABC-0","sprint":"Sprint 1","status":"In Review","statusCategory":"in-progress","summary":"«s×256»","updatedAt":"2026-10-24T10:00:00.000Z","url":"https://example.atlassian.net/browse/ABC-1"}',
    'a browse link kept as a browse link':
      '{"assigneeLabel":null,"commentCount":null,"comments":[],"key":"ABC-1","machineId":"machine-a","observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"parentKey":null,"sprint":null,"status":null,"statusCategory":null,"summary":null,"updatedAt":null,"url":"https://example.atlassian.net/browse/ABC-1"}',
    'a link that is not a Jira link, dropped':
      '{"assigneeLabel":null,"commentCount":null,"comments":[],"key":"ABC-1","machineId":"machine-a","observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"parentKey":null,"sprint":null,"status":null,"statusCategory":null,"summary":null,"updatedAt":null}',
    'a link that is not a string, dropped':
      '{"assigneeLabel":null,"commentCount":null,"comments":[],"key":"ABC-1","machineId":"machine-a","observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"parentKey":null,"sprint":null,"status":null,"statusCategory":null,"summary":null,"updatedAt":null}',
    'an empty comment list':
      '{"assigneeLabel":null,"commentCount":null,"comments":[],"key":"ABC-1","machineId":"machine-a","observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"parentKey":null,"sprint":null,"status":null,"statusCategory":null,"summary":null,"updatedAt":null}',
    'unknown keys at every level, dropped':
      '{"assigneeLabel":null,"commentCount":null,"comments":[{"authorLabel":"Reviewer","createdAt":"2026-10-24T10:00:00.000Z","excerpt":"Looks good.","id":"10001"}],"key":"ABC-1","machineId":"machine-a","observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"parentKey":null,"sprint":null,"status":null,"statusCategory":null,"summary":null,"updatedAt":null}',
    'an own __proto__ key carrying a summary':
      '{"assigneeLabel":null,"commentCount":null,"comments":[],"key":"ABC-1","machineId":"machine-a","observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"parentKey":null,"sprint":null,"status":null,"statusCategory":null,"summary":null,"updatedAt":null}',
    'instants spelled with an offset and as milliseconds':
      '{"assigneeLabel":null,"commentCount":null,"comments":[{"authorLabel":"Reviewer","createdAt":"2025-10-24T10:00:00.000Z","excerpt":"Looks good.","id":"10001"}],"key":"ABC-1","machineId":"machine-a","observedAt":"2026-10-24T10:00:00.000Z","outcome":"observed","outcomeMessage":null,"parentKey":null,"sprint":null,"status":null,"statusCategory":null,"summary":null,"updatedAt":null}',
    'a failed read':
      '{"assigneeLabel":null,"commentCount":null,"comments":[],"key":"ABC-1","machineId":"machine-a","observedAt":"2026-10-24T10:00:00.000Z","outcome":"network","outcomeMessage":"Offline.","parentKey":null,"sprint":null,"status":null,"statusCategory":null,"summary":null,"updatedAt":null}',
    null: 'null',
    'key missing': null,
    'key in lower case': null,
    'an assignee that is an address': null,
    'an assignee one over its bound': null,
    'one comment over the list bound': null,
    'a comment with a blank id': null,
    'a comment excerpt one over its bound': null,
    'handedOff false': null,
    'a parent key that is not a key': null,
    'an unknown status category': null,
    'an unknown outcome': null,
    'observedAt not an instant': null,
  },
  'API value': {
    zero: '{"knownCost":0,"state":"zero","unpricedFreshTokens":0}',
    measured: '{"knownCost":1.25,"state":"measured","unpricedFreshTokens":0}',
    'partially measured': '{"knownCost":1.25,"state":"partially measured","unpricedFreshTokens":400}',
    'partially measured at zero': '{"knownCost":0,"state":"partially measured","unpricedFreshTokens":0}',
    'keys in reverse order': '{"knownCost":1.25,"state":"partially measured","unpricedFreshTokens":400}',
    'the largest values':
      '{"knownCost":1.7976931348623157e+308,"state":"partially measured","unpricedFreshTokens":9007199254740991}',
    null: null,
    'a list': null,
    'an extra key': null,
    'a key missing': null,
    'a negative cost': null,
    'a cost as text': null,
    'fractional unpriced tokens': null,
    'negative unpriced tokens': null,
    'unpriced tokens past the safe integers': null,
    'an unknown state': null,
    'zero with a cost': null,
    'measured at zero': null,
    'measured with unpriced tokens': null,
    'zero with unpriced tokens': null,
  },
};

interface Answer {
  readonly label: string;
  readonly parse: (value: unknown) => unknown;
  readonly schema: StandardSchemaLike;
}

const answers: Readonly<Record<Placement['answer'], Answer>> = {
  detail: { label: 'Work thread detail', parse: parseWorkThreadsDetailOutput, schema: workThreadsDetailOutputSchema },
  list: { label: 'Work threads list', parse: parseWorkThreadsListOutput, schema: workThreadsListOutputSchema },
};

const thrownMessage = (run: () => unknown): string | null => {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

describe('Work thread values the contract reads through report-core', () => {
  for (const family of valueFamilies) {
    describe(family.name, () => {
      const recorded = RECORDED[family.name] ?? {};

      test('every case is recorded, once', () => {
        const names = family.cases.map((testCase) => testCase.name);
        expect(new Set(names).size).toBe(names.length);
        expect(names.toSorted()).toStrictEqual(Object.keys(recorded).toSorted());
      });

      for (const testCase of family.cases) {
        for (const placement of family.placements) {
          test(`${testCase.name}, at ${placement.answer} ${placement.path}`, () => {
            const expected = recorded[testCase.name];
            const answer = answers[placement.answer];
            const input = placement.place(testCase.value);
            const outcome = standardOutcome(answer.schema, input);
            if (expected === null) {
              expect(outcome).toStrictEqual({ issues: [{ message: REFUSAL, path: placement.path }], ok: false });
              expect(thrownMessage(() => answer.parse(input))).toBe(`${answer.label}: ${placement.path} ${REFUSAL}`);
              return;
            }
            if (!outcome.ok) {
              throw new Error(`Refused: ${JSON.stringify(outcome.issues)}`);
            }
            const value = valueAt(outcome.value, placement.path);
            expect(compact(JSON.stringify(value))).toBe(String(expected));
            expect(outcome.value).toStrictEqual(placement.place(value));
            if (typeof value === 'object' && value !== null) {
              // Only the API value comes out frozen, as `parseApiPriceMeasurement` returns it.
              expect(Object.isFrozen(value)).toBe(family.name === 'API value');
            }
            const browser = valueAt(answer.parse(input), placement.path);
            expect(compact(JSON.stringify(browser))).toBe(String(expected));
          });
        }
      }
    });
  }
});
