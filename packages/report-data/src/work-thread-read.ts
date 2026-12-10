import { type CanonicalInstant, canonicalInstantFromDate } from '@ai-usage/report-core/canonical-instant';
import type {
  CheckoutStatusObservation,
  JiraIssueObservation,
  PullRequestObservation,
} from '@ai-usage/report-core/work-attention';
import { jiraKeysInBranch } from '@ai-usage/report-core/work-attention-facts';
import {
  parseWorkThreadLinkKey,
  WORK_THREAD_BOUNDS,
  type WorkThreadEvent,
  type WorkThreadLink,
} from '@ai-usage/report-core/work-thread';
import {
  WORK_THREAD_VIEW_BOUNDS,
  type WorkThreadDetailDataset,
  type WorkThreadListDataset,
  type WorkThreadListQuery,
  type WorkThreadReference,
  type WorkThreadSourceStatus,
} from '@ai-usage/report-core/work-thread-view';
import {
  countWorkThreads,
  queryJiraIntake,
  queryLatestCheckoutStatusObservations,
  queryLatestJiraIssueObservations,
  queryLatestPullRequestObservations,
  queryUsageLocalMachine,
  queryWorkFactRunStates,
  queryWorkThreadById,
  queryWorkThreadCombinations,
  queryWorkThreadCombineSuggestions,
  queryWorkThreadEvents,
  queryWorkThreadLinks,
  queryWorkThreadProjects,
  queryWorkThreadSessionEvidence,
  queryWorkThreadsPage,
  UsageStoreError,
  withUsageStoreReadSnapshot,
} from '@ai-usage/usage-store/reader';
import { Effect } from 'effect';
import {
  assembleWorkThreadDetail,
  assembleWorkThreadPage,
  assembleWorkThreadRows,
  checkoutPathsOf,
  identityOf,
  mergeWorkThreadEvents,
  mergeWorkThreadLinks,
  pullRequestIdentity,
  type WorkThreadCombinedMembers,
  type WorkThreadRowFacts,
  type WorkThreadRowScope,
  workThreadRowFacts,
} from './work-thread-assembly';
import { readWorkThreadNativeRequests } from './work-thread-requests';

// The pure assembly, reachable from this entry for the synthetic runtime (no new package entry point).
export {
  assembleWorkThreadDetail,
  assembleWorkThreadPage,
  assembleWorkThreadRows,
  assembleWorkThreadSources,
  mergeWorkThreadEvents,
  mergeWorkThreadLinks,
  type WorkThreadCombinedMembers,
  type WorkThreadDetailRecords,
  type WorkThreadFactRecords,
  type WorkThreadRowFacts,
  type WorkThreadRowRead,
  type WorkThreadRowScope,
  type WorkThreadRunStates,
  type WorkThreadSourcesScope,
  workThreadRowFacts,
} from './work-thread-assembly';

const error = (message: string) =>
  new UsageStoreError({ message, operation: 'queryWorkThreads', reason: 'invalid-input' });
const nowOf = (now?: Date): Effect.Effect<CanonicalInstant, UsageStoreError> =>
  Effect.try({
    try: () => canonicalInstantFromDate(now ?? new Date()),
    catch: () => error('now must be a valid instant'),
  });

const chunks = <Value>(values: readonly Value[], size: number): Value[][] =>
  Array.from({ length: Math.ceil(values.length / size) }, (_, index) => values.slice(index * size, (index + 1) * size));

/** The members combined into these tasks, with their own links and events, read once. */
const readCombinedMembers = (
  dbPath: string,
  threadIds: readonly string[],
): Effect.Effect<WorkThreadCombinedMembers, UsageStoreError> =>
  Effect.gen(function* () {
    const membersOf = new Map<string, WorkThreadReference[]>();
    const keptOf = new Map<string, WorkThreadReference>();
    for (const batch of chunks(threadIds, WORK_THREAD_VIEW_BOUNDS.maxPageSize)) {
      for (const combination of yield* queryWorkThreadCombinations({ dbPath, threadIds: batch })) {
        const kept = { threadId: combination.keptThreadId, title: combination.keptTitle };
        const member = { threadId: combination.memberThreadId, title: combination.memberTitle };
        keptOf.set(member.threadId, kept);
        const group = membersOf.get(kept.threadId) ?? [];
        if (!group.some((item) => item.threadId === member.threadId)) {
          group.push(member);
        }
        membersOf.set(kept.threadId, group);
      }
    }
    const memberIds = [...membersOf.values()].flat().map((member) => member.threadId);
    const linksByThread = new Map<string, WorkThreadLink[]>();
    const eventsByThread = new Map<string, WorkThreadEvent[]>();
    let skippedEvents = 0;
    for (const batch of chunks(memberIds, WORK_THREAD_VIEW_BOUNDS.maxPageSize)) {
      for (const link of yield* queryWorkThreadLinks({ dbPath, threadIds: batch })) {
        linksByThread.set(link.threadId, [...(linksByThread.get(link.threadId) ?? []), link]);
      }
      const read = yield* queryWorkThreadEvents({ dbPath, threadIds: batch });
      skippedEvents += read.skipped;
      for (const event of read.events) {
        eventsByThread.set(event.threadId, [...(eventsByThread.get(event.threadId) ?? []), event]);
      }
    }
    return { eventsByThread, keptOf, linksByThread, membersOf, skippedEvents };
  });

const readFacts = (
  dbPath: string,
  scopes: readonly Pick<WorkThreadRowScope, 'evidence' | 'links' | 'thread'>[],
): Effect.Effect<WorkThreadRowFacts, UsageStoreError> =>
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
  Effect.gen(function* () {
    const pullRequests = new Map<
      string,
      Pick<PullRequestObservation, 'machineId' | 'host' | 'repository' | 'number'>
    >();
    const jiraIssues = new Map<string, Pick<JiraIssueObservation, 'machineId' | 'key'>>();
    const checkouts = new Map<string, Pick<CheckoutStatusObservation, 'machineId' | 'checkoutPath'>>();
    for (const { thread, links, evidence } of scopes) {
      for (const link of links) {
        if (link.detachedAt !== null) {
          continue;
        }
        const parsed = parseWorkThreadLinkKey(link.kind, link.key);
        if (parsed?.kind === 'pull-request') {
          const target = {
            machineId: thread.machineId,
            host: parsed.host,
            repository: parsed.repository,
            number: parsed.number,
          };
          pullRequests.set(pullRequestIdentity(target), target);
        } else if (parsed?.kind === 'jira-issue' && parsed.site === 'default') {
          const target = { machineId: thread.machineId, key: parsed.key };
          jiraIssues.set(identityOf(target.machineId, target.key), target);
        }
      }
      for (const checkout of checkoutPathsOf(evidence).slice(0, WORK_THREAD_BOUNDS.maxLinksPerThread)) {
        // An empty stored path names no checkout: there is no observation to ask for, and the fact
        // store refuses the whole batch for one empty key.
        if (checkout.checkoutPath.length === 0) {
          continue;
        }
        checkouts.set(identityOf(checkout.machineId, checkout.checkoutPath), {
          machineId: checkout.machineId,
          checkoutPath: checkout.checkoutPath,
        });
      }
    }
    const prs = yield* queryLatestPullRequestObservations({ dbPath, batch: [...pullRequests.values()] });
    for (const item of prs.items) {
      const fact = item.latest.outcome === 'observed' ? item.latest : item.latestObserved;
      for (const key of jiraKeysInBranch(fact?.headRef ?? '')) {
        const target = { machineId: item.latest.machineId, key };
        jiraIssues.set(identityOf(target.machineId, key), target);
      }
    }
    const jira = yield* queryLatestJiraIssueObservations({ dbPath, batch: [...jiraIssues.values()] });
    const local = yield* queryLatestCheckoutStatusObservations({ dbPath, batch: [...checkouts.values()] });
    const truncated = new Set<WorkThreadSourceStatus['source']>();
    if (prs.skipped || prs.truncated) {
      truncated.add('github');
    }
    if (jira.skipped || jira.truncated) {
      truncated.add('jira');
    }
    if (local.skipped || local.truncated) {
      truncated.add('checkouts');
    }
    const nativeRequests = yield* readWorkThreadNativeRequests(
      dbPath,
      scopes.map((scope) => scope.evidence),
    );
    return workThreadRowFacts({
      nativeRequests,
      pullRequests: prs.items,
      jiraIssues: jira.items,
      checkouts: local.items,
      truncated,
    });
  });

/** Assigned issues no open task follows, with their latest successful Jira read. */
const readJiraIntake = (
  dbPath: string,
  machineId: string,
): Effect.Effect<WorkThreadListDataset['jiraIntake'], UsageStoreError> =>
  Effect.gen(function* () {
    const intake = yield* queryJiraIntake({ dbPath, machineId, limit: WORK_THREAD_VIEW_BOUNDS.maxJiraIntake });
    const keys = intake.items.flatMap((item) => {
      const parsed = parseWorkThreadLinkKey('jira-issue', item.key);
      return parsed?.kind === 'jira-issue' && parsed.site === 'default' ? [{ key: parsed.key, machineId }] : [];
    });
    const facts = yield* queryLatestJiraIssueObservations({ dbPath, batch: keys });
    const issues = new Map(
      facts.items.map((item) => [
        item.latest.key,
        item.latest.outcome === 'observed' ? item.latest : (item.latestObserved ?? null),
      ]),
    );
    return {
      items: intake.items.map((item) => ({
        firstSeenAt: item.firstSeenAt,
        issue: issues.get(item.key.slice(item.key.lastIndexOf('/') + 1)) ?? null,
        key: item.key,
      })),
      truncated: intake.truncated || facts.truncated,
    };
  });

/** Tickets split across several open tasks, previewed with each participant (ADR 0080). */
const readCombineSuggestions = (
  dbPath: string,
  machineId: string,
): Effect.Effect<WorkThreadListDataset['combineSuggestions'], UsageStoreError> =>
  Effect.gen(function* () {
    const suggestions = yield* queryWorkThreadCombineSuggestions({ dbPath, machineId });
    const keys = suggestions.items.flatMap((item) => {
      const parsed = parseWorkThreadLinkKey('jira-issue', item.ticketKey);
      return parsed?.kind === 'jira-issue' && parsed.site === 'default' ? [{ key: parsed.key, machineId }] : [];
    });
    const facts = yield* queryLatestJiraIssueObservations({ dbPath, batch: keys });
    const issues = new Map(
      facts.items.map((item) => [
        item.latest.key,
        item.latest.outcome === 'observed' ? item.latest : (item.latestObserved ?? null),
      ]),
    );
    return {
      items: suggestions.items.map((item) => ({
        blockers: item.blockers,
        issue: issues.get(item.ticketKey.slice(item.ticketKey.lastIndexOf('/') + 1)) ?? null,
        keptThreadId: item.keptThreadId,
        participants: item.participants.map(({ thread, pullRequestKeys, sessionCount }) => ({
          followRevision: thread.followRevision,
          origin: thread.origin,
          pullRequestKeys,
          sessionCount,
          threadId: thread.threadId,
          title: thread.title,
        })),
        ticketKey: item.ticketKey,
      })),
      truncated: suggestions.truncated,
    };
  });

interface WorkThreadListInput {
  readonly dbPath: string;
  readonly now?: Date;
  readonly query: WorkThreadListQuery;
}

/**
 * One list page, read on one store snapshot: its rows, facts, counts and sources agree with each other. `now` is
 * read and checked when the read runs, before the store opens.
 */
export const queryWorkThreadList = (
  input: WorkThreadListInput,
): Effect.Effect<WorkThreadListDataset, UsageStoreError> =>
  Effect.suspend(() =>
    Effect.flatMap(nowOf(input.now), (generatedAt) =>
      withUsageStoreReadSnapshot(input.dbPath, readWorkThreadList(input, generatedAt)),
    ),
  );

const readWorkThreadList = (
  input: WorkThreadListInput,
  generatedAt: CanonicalInstant,
): Effect.Effect<WorkThreadListDataset, UsageStoreError> =>
  Effect.gen(function* () {
    const page = yield* queryWorkThreadsPage(input);
    const machine = yield* queryUsageLocalMachine(input);
    // An empty page still reports whether a served revision exists.
    if (page.rows.length === 0) {
      const evidence = yield* queryWorkThreadSessionEvidence({
        dbPath: input.dbPath,
        machineId: machine.id,
        links: [],
      });
      const runStates = yield* queryWorkFactRunStates(input);
      const { sources } = assembleWorkThreadPage(runStates, { kind: 'empty-page', evidence }, machine.id, generatedAt);
      return {
        combineSuggestions: yield* readCombineSuggestions(input.dbPath, machine.id),
        counts: yield* countWorkThreads(input),
        generatedAt,
        jiraIntake: yield* readJiraIntake(input.dbPath, machine.id),
        machineId: machine.id,
        nextCursor: page.nextCursor,
        projects: yield* queryWorkThreadProjects(input),
        rows: [],
        skippedEvents: 0,
        sources,
      };
    }
    const links = yield* queryWorkThreadLinks({
      dbPath: input.dbPath,
      threadIds: page.rows.map(({ thread }) => thread.threadId),
    });

    const linksByThread = new Map<string, WorkThreadLink[]>();
    for (const link of links) {
      const group = linksByThread.get(link.threadId) ?? [];
      group.push(link);
      linksByThread.set(link.threadId, group);
    }
    const combined = yield* readCombinedMembers(
      input.dbPath,
      page.rows.map(({ thread }) => thread.threadId),
    );
    const scopes = page.rows.map(({ thread }) => {
      const members = combined.membersOf.get(thread.threadId) ?? [];
      return {
        thread,
        combinedThreads: members,
        links: mergeWorkThreadLinks(thread.threadId, linksByThread.get(thread.threadId) ?? [], members, combined),
      };
    });
    const evidence = yield* queryWorkThreadSessionEvidence({
      dbPath: input.dbPath,
      threads: scopes.map(({ thread, links: threadLinks }) => ({
        threadId: thread.threadId,
        machineId: thread.machineId,
        links: threadLinks.filter((link) => link.detachedAt === null),
      })),
    });
    const evidenceByThread = new Map(evidence.map((item) => [item.threadId, item.evidence]));
    const rowScopes: Omit<WorkThreadRowScope, 'events'>[] = [];
    for (const scope of scopes) {
      const threadEvidence = evidenceByThread.get(scope.thread.threadId);
      if (threadEvidence === undefined) {
        return yield* Effect.fail(error('Missing batched thread evidence'));
      }
      rowScopes.push({ ...scope, evidence: threadEvidence });
    }
    const facts = yield* readFacts(input.dbPath, rowScopes);
    const events = yield* queryWorkThreadEvents({
      dbPath: input.dbPath,
      threadIds: scopes.map(({ thread }) => thread.threadId),
    });
    const eventsByThread = new Map<string, WorkThreadEvent[]>();
    for (const event of events.events) {
      const group = eventsByThread.get(event.threadId) ?? [];
      group.push(event);
      eventsByThread.set(event.threadId, group);
    }
    const reads = assembleWorkThreadRows(
      rowScopes.map((scope, index) => ({
        ...scope,
        events: mergeWorkThreadEvents(eventsByThread.get(scope.thread.threadId) ?? [], scope.combinedThreads, combined),
        storedActivity: page.rows[index]?.lastActivityAt,
      })),
      facts,
      generatedAt,
    );
    const runStates = yield* queryWorkFactRunStates(input);
    const { rows, sources } = assembleWorkThreadPage(runStates, { kind: 'rows', reads }, machine.id, generatedAt);
    return {
      combineSuggestions: yield* readCombineSuggestions(input.dbPath, machine.id),
      counts: yield* countWorkThreads(input),
      generatedAt,
      jiraIntake: yield* readJiraIntake(input.dbPath, machine.id),
      machineId: machine.id,
      nextCursor: page.nextCursor,
      projects: yield* queryWorkThreadProjects(input),
      rows,
      skippedEvents: events.skipped + combined.skippedEvents,
      sources,
    };
  });

interface WorkThreadDetailInput {
  readonly dbPath: string;
  readonly now?: Date;
  readonly threadId: string;
}

/**
 * One task's detail, read on one store snapshot; `null` when the store has no such task. `now` is read and checked
 * when the read runs, before the store opens.
 */
export const queryWorkThreadDetail = (
  input: WorkThreadDetailInput,
): Effect.Effect<WorkThreadDetailDataset | null, UsageStoreError> =>
  Effect.suspend(() =>
    Effect.flatMap(nowOf(input.now), (generatedAt) =>
      withUsageStoreReadSnapshot(input.dbPath, readWorkThreadDetail(input, generatedAt)),
    ),
  );

const readWorkThreadDetail = (
  input: WorkThreadDetailInput,
  generatedAt: CanonicalInstant,
): Effect.Effect<WorkThreadDetailDataset | null, UsageStoreError> =>
  Effect.gen(function* () {
    const thread = yield* queryWorkThreadById(input);
    if (thread === null) {
      return null;
    }
    // A kept task reads as one with its members; a member reads alone, pointing at its kept task.
    const combined = yield* readCombinedMembers(input.dbPath, [thread.threadId]);
    const members = combined.membersOf.get(thread.threadId) ?? [];
    const links = mergeWorkThreadLinks(
      thread.threadId,
      yield* queryWorkThreadLinks({ dbPath: input.dbPath, threadIds: [thread.threadId] }),
      members,
      combined,
    );
    const own = yield* queryWorkThreadEvents(input);
    const events = mergeWorkThreadEvents(own.events, members, combined);
    const evidence = yield* queryWorkThreadSessionEvidence({
      dbPath: input.dbPath,
      machineId: thread.machineId,
      links: links.filter((link) => link.detachedAt === null),
    });
    const scope = { thread, links, evidence, combinedThreads: members, events };
    const facts = yield* readFacts(input.dbPath, [scope]);
    const runStates = yield* queryWorkFactRunStates(input);
    return assembleWorkThreadDetail(
      {
        combinedInto: combined.keptOf.get(thread.threadId) ?? null,
        facts,
        runStates,
        scope,
        skippedEvents: own.skipped + combined.skippedEvents,
      },
      generatedAt,
    );
  });
