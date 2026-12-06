import type { PullRequestLink } from '@ai-usage/local-collectors/github-pull-requests';
import type { ClaudeDesktopSessionObservation } from '@ai-usage/report-core/work-attention';
import { explicitJiraKeys } from '@ai-usage/report-core/work-attention-facts';
import {
  parseWorkThreadLinkKey,
  sessionLinkKey,
  pullRequestLinkKey as workThreadPullRequestKey,
} from '@ai-usage/report-core/work-thread';
import { MAX_CLAUDE_DESKTOP_SESSION_READ, queryClaudeDesktopSessions } from '@ai-usage/usage-store/writer';
import { Effect } from 'effect';
import type { SanitizableSourceWarning } from './source-warnings';

// The Claude Desktop targets the fact producers read, and which producers a changed Desktop registry wakes.
// Split out of source-adapters.ts, whose size is legacy debt (plan 127), so it does not grow.

/** Desktop sessions active within this window name the checkouts and pull requests to observe. */
export const DESKTOP_WORK_FACT_WINDOW_MS = 14 * 86_400_000;

/**
 * The Desktop sessions the fact producers read: this machine's, active within the window, the
 * `MAX_CLAUDE_DESKTOP_SESSION_READ` most recent in the store's order. The wake decision reads the same
 * selection after an import, so it sees exactly what the producers will read.
 */
export const queryDesktopWorkFactSessions = (input: {
  readonly dbPath: string;
  readonly machineId: string;
  readonly now: Date;
}) =>
  queryClaudeDesktopSessions({
    dbPath: input.dbPath,
    limit: MAX_CLAUDE_DESKTOP_SESSION_READ,
    machineId: input.machineId,
    sinceLastActivityAt: new Date(input.now.getTime() - DESKTOP_WORK_FACT_WINDOW_MS).toISOString(),
  });

export const pullRequestLinkKey = (link: PullRequestLink): string =>
  JSON.stringify([link.host, link.repository, link.number]);

export interface DesktopWorkFactTargets {
  readonly declarations: readonly { readonly pullRequestKey: string; readonly sessionKey: string }[];
  /** A session's own pull request whose pull request or session key does not parse: not declared. */
  readonly invalidDeclarations: boolean;
  readonly jiraKeys: readonly string[];
  readonly links: readonly PullRequestLink[];
  readonly paths: readonly string[];
}

const appendOnce = <A>(values: A[], seen: Set<string>, key: string, value: A): void => {
  if (!seen.has(key)) {
    seen.add(key);
    values.push(value);
  }
};

/**
 * The fact targets the given Desktop sessions name, in their order, each once: the checkout
 * (`worktreePath ?? cwd`), the Jira keys of their branch names, every listed pull request, and a
 * declaration (pull request key, session key) for each pull request a session declares as its own.
 * Desktop also lists pull requests observed in a shared checkout: only its own one is evidence of
 * continuity, while observing one still makes it eligible for facts.
 */
export const desktopWorkFactTargets = (
  observations: readonly ClaudeDesktopSessionObservation[],
): DesktopWorkFactTargets => {
  const paths: string[] = [];
  const seenPaths = new Set<string>();
  const jiraKeys: string[] = [];
  const seenJiraKeys = new Set<string>();
  const links: PullRequestLink[] = [];
  const seenLinks = new Set<string>();
  const declarations: { pullRequestKey: string; sessionKey: string }[] = [];
  const seenDeclarations = new Set<string>();
  let invalidDeclarations = false;
  for (const observation of observations) {
    const checkoutPath = observation.worktreePath ?? observation.cwd;
    appendOnce(paths, seenPaths, checkoutPath, checkoutPath);
    for (const key of explicitJiraKeys(observation)) {
      appendOnce(jiraKeys, seenJiraKeys, key, key);
    }
    const sessionKey = sessionLinkKey({
      machineId: observation.machineId,
      harness: 'claude',
      sessionId: observation.cliSessionId,
    });
    for (const pullRequest of observation.declaredPullRequests) {
      const link: PullRequestLink = {
        host: pullRequest.host,
        number: pullRequest.number,
        repository: pullRequest.repository,
      };
      if (pullRequest.own === true) {
        const declaration = { pullRequestKey: workThreadPullRequestKey(link), sessionKey };
        if (
          parseWorkThreadLinkKey('pull-request', declaration.pullRequestKey) &&
          parseWorkThreadLinkKey('session', declaration.sessionKey)
        ) {
          appendOnce(declarations, seenDeclarations, JSON.stringify(declaration), declaration);
        } else {
          invalidDeclarations = true;
        }
      }
      appendOnce(links, seenLinks, pullRequestLinkKey(link), link);
    }
  }
  return { declarations, invalidDeclarations, jiraKeys, links, paths };
};

/** The fact producers a Desktop registry change can wake, in wake order. */
const DESKTOP_WAKE_TARGETS = ['checkouts.status', 'github.pull-requests', 'jira.issues'] as const;

export type DesktopWakeTarget = (typeof DESKTOP_WAKE_TARGETS)[number];

const desktopWakeTargetKeys = (targets: DesktopWorkFactTargets): Readonly<Record<DesktopWakeTarget, Set<string>>> => ({
  'checkouts.status': new Set(targets.paths),
  // A new declaration of an already listed pull request is new input for the pull request
  // source: it seeds threads and attaches the declaring session on every run.
  'github.pull-requests': new Set([
    ...targets.links.map((link) => `link:${pullRequestLinkKey(link)}`),
    ...targets.declarations.map((declaration) => `declaration:${JSON.stringify(declaration)}`),
  ]),
  'jira.issues': new Set(targets.jiraKeys),
});

/**
 * What each fact producer consumed of the Desktop targets, and which producers a changed registry wakes.
 * A producer's targets count as consumed only when a run of it read them and then succeeded, so a wake the
 * scheduler did not follow (a foreground collection, a producer already running on older inputs, a failed
 * run) is asked again by the next changed registry. Kept in memory for one source registry, that is one
 * engine process: after a restart the ledger is empty, so the first changed run asks every producer that
 * has not had a successful run since the restart to wake.
 */
export interface DesktopWakeLedger {
  /** Runs one producer run: the targets it read count as consumed only if it succeeds. */
  readonly consuming: <A, E, R>(producer: DesktopWakeTarget, run: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>;
  /** A producer run read these Desktop targets. */
  readonly read: (producer: DesktopWakeTarget, targets: DesktopWorkFactTargets) => void;
  /**
   * The producers a changed registry wakes: each that never consumed the Desktop targets, or for which
   * the given sessions name a target it has not consumed. The sessions are the ones the producers read
   * (`queryDesktopWorkFactSessions`), not the sweep: a sweep can hold a candidate the store refused, two
   * files of one session, or miss a stored session whose file is gone, and it does not carry the store's
   * tie order at the read bound.
   */
  readonly wake: (observations: readonly ClaudeDesktopSessionObservation[]) => readonly DesktopWakeTarget[];
}

export interface DesktopWakeDecision {
  readonly wake: readonly DesktopWakeTarget[];
  readonly warnings: readonly SanitizableSourceWarning[];
}

/**
 * The producers to wake after an import, decided on the sessions the producers will read. An import that
 * changed no row wakes none and reads nothing. A failed read cannot tell which targets are new, so it
 * asks every producer to wake and read the sessions itself, and says so in a warning rather than lose
 * a wake.
 */
export const decideDesktopWake = (input: {
  readonly changedRows: number;
  readonly dbPath: string;
  readonly desktopWake: DesktopWakeLedger;
  readonly machine: { readonly id: string };
  readonly now: Date;
}): Effect.Effect<DesktopWakeDecision> =>
  input.changedRows === 0
    ? Effect.succeed({ wake: [], warnings: [] })
    : queryDesktopWorkFactSessions({ dbPath: input.dbPath, machineId: input.machine.id, now: input.now }).pipe(
        Effect.map(
          ({ observations }): DesktopWakeDecision => ({ wake: input.desktopWake.wake(observations), warnings: [] }),
        ),
        Effect.catch(() =>
          Effect.succeed<DesktopWakeDecision>({
            wake: DESKTOP_WAKE_TARGETS,
            warnings: [{ operation: 'claudeDesktopSessions.wakeReadFailed' }],
          }),
        ),
      );

export const createDesktopWakeLedger = (): DesktopWakeLedger => {
  const consumed = new Map<DesktopWakeTarget, ReadonlySet<string>>();
  const pending = new Map<DesktopWakeTarget, ReadonlySet<string>>();
  return {
    consuming: (producer, run) =>
      Effect.suspend(() => {
        pending.delete(producer);
        return run.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              const keys = pending.get(producer);
              pending.delete(producer);
              if (keys !== undefined) {
                consumed.set(producer, keys);
              }
            }),
          ),
        );
      }),
    read: (producer, targets) => {
      pending.set(producer, desktopWakeTargetKeys(targets)[producer]);
    },
    wake: (observations) => {
      const current = desktopWakeTargetKeys(desktopWorkFactTargets(observations));
      return DESKTOP_WAKE_TARGETS.filter((producer) => {
        const seen = consumed.get(producer);
        return seen === undefined || [...current[producer]].some((key) => !seen.has(key));
      });
    },
  };
};
