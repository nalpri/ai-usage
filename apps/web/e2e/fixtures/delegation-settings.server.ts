import type {
  DelegationConfig,
  DelegationConfigIssue,
  DelegationEvaluation,
  DelegationJob,
  DelegationModelEntry,
  DelegationRequest,
  DelegationRouteAnnotation,
} from '@ai-usage/report-core/delegation-contracts';
import { type DelegationJobView, projectDelegationJobView } from '@ai-usage/report-core/delegation-job';
import { DELEGATION_QUALIFICATION_BOUNDS } from '@ai-usage/report-core/delegation-qualification';
import type { DelegationExecutorHarness } from '@ai-usage/report-core/delegation-vocabulary';
import type { ProviderStatus } from '@ai-usage/report-core/provider-status';
import type { ReviewTargetDeclaration } from '@ai-usage/report-core/work-attempts';
import {
  EXECUTOR_HARNESS_PROFILES,
  type ExecutorDeclaration,
  type ExecutorObservation,
} from '@ai-usage/report-core/work-executors';
import {
  type CandidateProvenance,
  qualifyReviewCandidates,
  quotaWindowAppliesToModel,
  type ReviewCandidate,
} from '@ai-usage/report-core/work-routing';
import {
  DELEGATION_WEB_BOUNDS,
  type DelegationHarnessSupport,
  type DelegationRouteStatus,
  type DelegationSettingsView,
  type DelegationSimulateInput,
  parseDelegationSettingsView,
} from '@ai-usage/web-contract/delegation';

/**
 * The rules that turn declarations, observations and jobs into what the Delegation page is given. The Rust server has the
 * same rules for the configuration and the store of a reader (`crates/ai-usage-web/src/delegation`).
 */

/** The jobs that ran with one model, as the harness was asked for it and as it reported it. */
export interface DelegationModelTallyRow {
  readonly harness: DelegationExecutorHarness;
  readonly jobs: number;
  readonly lastSeenAt: string;
  readonly modelRequested: string;
  /** `null` when the harness did not report the model it ran. */
  readonly modelResolved: string | null;
}

interface DelegationModelTally {
  readonly omitted: number;
  /** Ordered by harness, model requested, then model resolved with `null` last; never by a count. */
  readonly rows: readonly DelegationModelTallyRow[];
  readonly skipped: number;
}

/** An entry of the catalog, by what a job may have asked for. */
export interface DelegationCatalogTallyEntry {
  readonly alias: string | null;
  readonly harnesses: readonly string[];
  readonly nativeId: string;
}

/** What the harness reported on the newest job of an entry, and how many jobs there are. */
export interface DelegationCatalogObservation {
  readonly jobs: number;
  readonly lastSeenAt: string;
  readonly modelResolved: string;
}

/** The declarations the settings view rests on, as one read of the home config. */
export interface DelegationDeclarationsRead {
  readonly configPath: string;
  readonly delegation: { readonly config: DelegationConfig; readonly issues: readonly DelegationConfigIssue[] };
  readonly executors: {
    readonly declarations: readonly ExecutorDeclaration[];
    readonly issues: readonly { readonly path: string; readonly reason: string }[];
  };
  readonly githubAccounts: readonly { readonly ghUser: string; readonly owner: string }[];
  readonly machineId: string | null;
  readonly reviewTargets: {
    readonly issues: readonly { readonly path: string; readonly reason: string }[];
    readonly targets: readonly ReviewTargetDeclaration[];
  };
  readonly revisions: { readonly catalogRevision: string; readonly policyRevision: string };
}

/** Which harnesses this version launches and why the others are catalogued only; any MCP client calls. */
export const DELEGATION_HARNESS_SUPPORT: readonly DelegationHarnessSupport[] = [
  {
    caller: 'any MCP client',
    executor: 'supported',
    harness: 'claude-code',
    reason:
      'read-only enforced by harness controls: tools Read, Grep and Glob only, safe mode, plan mode, no settings sources, no MCP servers, no web',
  },
  {
    caller: 'any MCP client',
    executor: 'supported',
    harness: 'codex',
    reason: 'read-only enforced by harness controls: sandbox read-only, approvals never, no MCP servers, no web search',
  },
  {
    caller: 'any MCP client',
    executor: 'not-supported',
    harness: 'opencode',
    reason: 'no per-invocation read-only mode in this version',
  },
  {
    caller: 'any MCP client',
    executor: 'not-supported',
    harness: 'cursor',
    reason: 'no per-invocation read-only mode in this version',
  },
];

const DECLARED_CANDIDATE_PREFIX = 'declared:';

const compareText = (left: string, right: string): number => {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
};

const boundedText = (text: string): string =>
  text.length <= DELEGATION_QUALIFICATION_BOUNDS.maxText
    ? text
    : `${text.slice(0, DELEGATION_QUALIFICATION_BOUNDS.maxText - 1)}…`;
const boundedList = (values: readonly string[]): string[] =>
  [...new Set(values)].slice(0, DELEGATION_QUALIFICATION_BOUNDS.maxEntries).map(boundedText);

const freshness = (provenance: CandidateProvenance): DelegationRouteStatus['availability']['provenance'] =>
  provenance === 'observed-now' || provenance === 'stale' ? provenance : 'unknown';

const windowScope = (scope: ProviderStatus['windows'][number]['scope']): 'account' | 'model' | 'unknown' => {
  if (scope === 'model') {
    return 'model';
  }
  return scope === 'unknown' ? 'unknown' : 'account';
};

const latestObservationFor = (
  observations: readonly ExecutorObservation[],
  machineId: string | null,
  harness: DelegationExecutorHarness,
): ExecutorObservation | null =>
  observations
    .filter((observation) => observation.harness === harness && observation.machineId === machineId)
    .sort((left, right) => compareText(right.observedAt, left.observedAt))[0] ?? null;

const routeStatusOf = (
  candidate: ReviewCandidate,
  annotations: readonly DelegationRouteAnnotation[],
  observations: readonly ExecutorObservation[],
  defaultMachineId: string | null,
): DelegationRouteStatus | null => {
  if (!candidate.id.startsWith(DECLARED_CANDIDATE_PREFIX) || candidate.accountScope === null) {
    return null;
  }
  const accountScope = candidate.accountScope;
  const annotation = annotations.find(
    (entry) =>
      entry.harness === candidate.harness &&
      entry.accountScope === accountScope &&
      (entry.machineId ?? defaultMachineId) === candidate.machineId,
  );
  const observation = latestObservationFor(observations, candidate.machineId, candidate.harness);
  const quota = candidate.quota;
  return {
    accountScope,
    availability: {
      authMethod: observation?.authMethod ?? null,
      authState: observation?.authState ?? null,
      observedAt: observation?.observedAt ?? null,
      provenance: freshness(candidate.provenance.availability),
      state: candidate.availability,
      version: observation?.version ?? null,
    },
    context: annotation?.context ?? null,
    effort: candidate.effort,
    harness: candidate.harness,
    identity: {
      declared: candidate.identity?.declared ?? null,
      observed: candidate.identity?.observed ?? null,
      observedAt: candidate.identity?.observedAt ?? null,
      state: candidate.identity?.state ?? 'unobserved',
    },
    label: boundedText(
      annotation?.label ?? `${candidate.harness} · ${accountScope} · ${candidate.model ?? 'default model'}`,
    ),
    lastCheckedAt: observation?.observedAt ?? null,
    missing: boundedList(candidate.qualificationActions),
    model: candidate.model,
    poolId: candidate.resourceId ?? candidate.id,
    provider: EXECUTOR_HARNESS_PROFILES[candidate.harness].provider,
    quota: {
      observedAt: quota?.generatedAt ?? null,
      provenance: freshness(candidate.provenance.quota),
      windows: (quota?.windows ?? [])
        .filter((window) => quotaWindowAppliesToModel(window, candidate.model))
        .slice(0, DELEGATION_QUALIFICATION_BOUNDS.maxEntries)
        .map((window) => ({
          label: boundedText(window.label),
          remainingPercent: window.remainingPercent ?? (window.usedPercent === null ? null : 100 - window.usedPercent),
          resetsAt: window.resetsAt,
          scope: windowScope(window.scope),
        })),
    },
    routeId: candidate.id,
    subscription: candidate.subscription,
  };
};

interface DelegationModelRow {
  readonly entry: DelegationModelEntry;
  readonly observed: DelegationCatalogObservation | null;
}

/** The catalog entries a catalog tally counts for, in the config's order. */
export const catalogTallyEntries = (config: DelegationConfig): readonly DelegationCatalogTallyEntry[] =>
  config.models.map((entry) => ({ alias: entry.alias, harnesses: entry.harnesses, nativeId: entry.nativeId }));

export interface DelegationSettingsInputs {
  /** Per entry of `declared.delegation.config.models`, in order: what jobs ran it, counted over every job. */
  readonly catalogObserved: readonly (DelegationCatalogObservation | null)[];
  readonly declared: DelegationDeclarationsRead;
  readonly now: string;
  readonly observations: readonly ExecutorObservation[];
  /** Model groups over every job (deterministic order, never a ranking) and the store's counts of groups left out. */
  readonly observedModels: DelegationModelTally;
  readonly providers: readonly ProviderStatus[];
}

/**
 * The settings view from its inputs: routes are the declared candidates `qualifyReviewCandidates`
 * sees without a target (so authorization stays unbound and nothing is a decision for a task),
 * annotated with the `delegation.routes[]` context and label.
 */
export const assembleDelegationSettings = (inputs: DelegationSettingsInputs): DelegationSettingsView => {
  const { declared, observedModels: tally } = inputs;
  const candidates = qualifyReviewCandidates({
    declarations: declared.executors.declarations,
    executorObservations: inputs.observations,
    now: inputs.now,
    providers: inputs.providers,
    target: null,
  });
  const routes = candidates
    .map((candidate) =>
      routeStatusOf(candidate, declared.delegation.config.routes, inputs.observations, declared.machineId),
    )
    .filter((route): route is DelegationRouteStatus => route !== null)
    .slice(0, DELEGATION_QUALIFICATION_BOUNDS.maxRoutes);
  return parseDelegationSettingsView({
    catalogRevision: declared.revisions.catalogRevision,
    configPath: declared.configPath,
    delegation: {
      config: declared.delegation.config,
      issues: declared.delegation.issues.slice(0, DELEGATION_WEB_BOUNDS.maxIssues),
    },
    executors: {
      declarations: declared.executors.declarations,
      issues: declared.executors.issues.slice(0, DELEGATION_WEB_BOUNDS.maxIssues),
    },
    githubAccounts: declared.githubAccounts.map((account) => ({ ghUser: account.ghUser, owner: account.owner })),
    harnesses: DELEGATION_HARNESS_SUPPORT,
    machineId: declared.machineId,
    models: declared.delegation.config.models.map(
      (entry, index): DelegationModelRow => ({ entry, observed: inputs.catalogObserved[index] ?? null }),
    ),
    observedModels: tally.rows.slice(0, DELEGATION_WEB_BOUNDS.maxListLimit),
    omittedObservedModels: tally.omitted + tally.skipped + tally.rows.slice(DELEGATION_WEB_BOUNDS.maxListLimit).length,
    reviewTargets: {
      issues: declared.reviewTargets.issues.slice(0, DELEGATION_WEB_BOUNDS.maxIssues),
      targets: declared.reviewTargets.targets,
    },
    revision: declared.revisions.policyRevision,
    routes,
  });
};

const viewEncoder = new TextEncoder();

/** A job view as the web wire carries it: the shared view plus the served Session row of the worker's own session. */
export type DelegationJobWebView = DelegationJobView & { readonly nativeSessionRowId: string | null };

/**
 * Projects one job for the web edge. The row id is appended after the projection, so the projection
 * reserves its serialized bytes: the enriched view stays under the same `maxJobViewBytes` bound the
 * wire schema checks.
 */
export const projectDelegationJobWebView = (
  job: DelegationJob,
  evaluations: readonly DelegationEvaluation[],
  now: string,
  nativeSessionRowId: string | null,
): DelegationJobWebView => {
  const reservedBytes = viewEncoder.encode(`,"nativeSessionRowId":${JSON.stringify(nativeSessionRowId)}`).byteLength;
  return { ...projectDelegationJobView(job, evaluations, { now, reservedBytes }), nativeSessionRowId };
};

const SIMULATION_OBJECTIVE = 'Policy simulation';

/** The request a simulation sends: read-only review, empty criteria and constraints, no client metadata. */
export const simulationRequest = (input: DelegationSimulateInput): DelegationRequest => ({
  action: 'read-only-review',
  checkout: { path: input.checkoutPath },
  constraints: [],
  criteria: [],
  objective: input.objective ?? SIMULATION_OBJECTIVE,
  schemaVersion: 1,
  scope: input.scope,
  taskCategory: input.taskCategory,
});
