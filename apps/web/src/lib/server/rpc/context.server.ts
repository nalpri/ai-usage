import {
  parseSessionCampaignChildrenRequest,
  parseSessionLookupRequest,
  parseSessionNeighborRequest,
  parseSessionQueryRequest,
} from '@ai-usage/report-core/session-query';
import { assembleWorkJournal, unreadWorkJournalSources } from '@ai-usage/report-core/work-journal';
import { parseWebUsageEngineCommand } from '@ai-usage/usage-engine-control';
import { ownedParser } from '@ai-usage/web-contract/schema-conventions';
import {
  knownSkillProjectPathsSchema,
  projectSkillInventoriesSchema,
  projectSkillMarkdownDocumentSchema,
  skillManagementSnapshotSchema,
  skillMarkdownDocumentSchema,
  skillMarkdownSaveResultSchema,
  skillObservationsSchema,
  skillReconcileResultSchema,
} from '@ai-usage/web-contract/skills';
import type { SkillsServerAdapter, SkillsServerAdapterResult } from '../../../server/skills-contracts';
import type { RuntimeMode } from '../../foundation/runtime-mode';
import { type E2ESkillsFixtureVariant, e2eSkillsFixtureVariantForHeaders } from './e2e-fixture-profile';
import type { WebRpcRouterDependencies } from './router';
import type { SkillsCallOptions, SkillsCapability, SkillsCapabilityResult } from './skills';

// One throwing parser per Skills answer schema; a refused answer throws (the procedure answers Unavailable).
const parseWith = {
  knownSkillProjectPathsSchema: ownedParser(knownSkillProjectPathsSchema, 'Skills known project paths'),
  projectSkillInventoriesSchema: ownedParser(projectSkillInventoriesSchema, 'Skills project inventories'),
  projectSkillMarkdownDocumentSchema: ownedParser(projectSkillMarkdownDocumentSchema, 'Project Skills markdown'),
  skillManagementSnapshotSchema: ownedParser(skillManagementSnapshotSchema, 'Skills snapshot'),
  skillMarkdownDocumentSchema: ownedParser(skillMarkdownDocumentSchema, 'Managed Skills markdown'),
  skillMarkdownSaveResultSchema: ownedParser(skillMarkdownSaveResultSchema, 'Managed Skills markdown save'),
  skillObservationsSchema: ownedParser(skillObservationsSchema, 'Skill observations'),
  skillReconcileResultSchema: ownedParser(skillReconcileResultSchema, 'Skills reconcile result'),
} as const;

const phaseBound = async <Result>(
  signal: AbortSignal | undefined,
  operation: () => Promise<Result> | Result,
): Promise<Result> => {
  signal?.throwIfAborted();
  const result = await operation();
  signal?.throwIfAborted();
  return result;
};

const abortOptions = (signal: AbortSignal | undefined): { readonly signal?: AbortSignal } =>
  signal === undefined ? {} : { signal };

const normalizeSkillsResult = async <Output>(
  result: SkillsServerAdapterResult<unknown>,
  normalize: (value: unknown) => Output,
): Promise<SkillsCapabilityResult<Output>> => {
  const settled = await result;
  return settled.ok ? { data: normalize(settled.data), ok: true } : settled;
};

const adaptSkillsCapability = (adapter: SkillsServerAdapter): SkillsCapability => ({
  createTargetDirectory: async (input, options) =>
    await phaseBound(
      options.signal,
      async () =>
        await normalizeSkillsResult(adapter.createTargetDirectory(input), parseWith.skillManagementSnapshotSchema),
    ),
  previewReconcileAll: async (options) =>
    await phaseBound(
      options.signal,
      async () => await normalizeSkillsResult(adapter.previewReconcileAll(), parseWith.skillReconcileResultSchema),
    ),
  readKnownProjectPaths: async (options) =>
    await phaseBound(
      options.signal,
      async () => await normalizeSkillsResult(adapter.readKnownProjectPaths(), parseWith.knownSkillProjectPathsSchema),
    ),
  readMarkdown: async (skillName, options) =>
    await phaseBound(
      options.signal,
      async () => await normalizeSkillsResult(adapter.readMarkdown(skillName), parseWith.skillMarkdownDocumentSchema),
    ),
  readObservations: async (options) =>
    await phaseBound(
      options.signal,
      async () => await normalizeSkillsResult(adapter.readObservations(), parseWith.skillObservationsSchema),
    ),
  readProjectInventories: async (options) =>
    await phaseBound(
      options.signal,
      async () =>
        await normalizeSkillsResult(adapter.readProjectInventories(), parseWith.projectSkillInventoriesSchema),
    ),
  readProjectMarkdown: async (input, options) =>
    await phaseBound(
      options.signal,
      async () =>
        await normalizeSkillsResult(adapter.readProjectMarkdown(input), parseWith.projectSkillMarkdownDocumentSchema),
    ),
  readSnapshot: async (options) =>
    await phaseBound(
      options.signal,
      async () => await normalizeSkillsResult(adapter.readSnapshot(), parseWith.skillManagementSnapshotSchema),
    ),
  reconcileAll: async (options) =>
    await phaseBound(
      options.signal,
      async () => await normalizeSkillsResult(adapter.reconcileAll(), parseWith.skillReconcileResultSchema),
    ),
  reconcileSkill: async (skillName, options) =>
    await phaseBound(
      options.signal,
      async () => await normalizeSkillsResult(adapter.reconcileSkill(skillName), parseWith.skillReconcileResultSchema),
    ),
  refreshSnapshot: async (options) =>
    await phaseBound(
      options.signal,
      async () => await normalizeSkillsResult(adapter.refreshSnapshot(), parseWith.skillManagementSnapshotSchema),
    ),
  saveConfig: async (config, options) =>
    await phaseBound(
      options.signal,
      async () => await normalizeSkillsResult(adapter.saveConfig(config), parseWith.skillManagementSnapshotSchema),
    ),
  saveMarkdown: async (input, options) =>
    await phaseBound(
      options.signal,
      async () => await normalizeSkillsResult(adapter.saveMarkdown(input), parseWith.skillMarkdownSaveResultSchema),
    ),
  toggleSkill: async (input, options) =>
    await phaseBound(
      options.signal,
      async () => await normalizeSkillsResult(adapter.toggleSkill(input), parseWith.skillReconcileResultSchema),
    ),
});

const e2eSkillsAdapter = async (variant: E2ESkillsFixtureVariant = 'extended'): Promise<SkillsServerAdapter> => {
  const fixture = await import('../../../server/skills-e2e-fixture.server');
  const extended = variant === 'extended';
  return {
    createTargetDirectory: fixture.createE2ESkillTargetDirectory,
    previewReconcileAll: fixture.previewE2EReconcileAllSkills,
    readKnownProjectPaths: extended
      ? fixture.readExtendedE2EKnownSkillProjectPaths
      : fixture.readE2EKnownSkillProjectPaths,
    readMarkdown: fixture.readE2ESkillMarkdown,
    readObservations: fixture.readE2ESkillObservations,
    readProjectInventories: extended
      ? fixture.readExtendedE2ESkillProjectInventories
      : fixture.readE2ESkillProjectInventories,
    readProjectMarkdown: fixture.readE2EProjectSkillMarkdown,
    readSnapshot: fixture.readE2ESkillManagementSnapshot,
    reconcileAll: fixture.reconcileAllE2ESkills,
    reconcileSkill: fixture.reconcileE2ESkill,
    refreshSnapshot: fixture.readE2ERefreshedSkillManagementSnapshot,
    saveConfig: fixture.writeE2ESkillManagementConfig,
    saveMarkdown: fixture.writeE2ESkillMarkdown,
    toggleSkill: fixture.toggleE2ESkill,
  };
};

export const createE2ESkillsCapability = async (variant: E2ESkillsFixtureVariant): Promise<SkillsCapability> =>
  adaptSkillsCapability(await e2eSkillsAdapter(variant));

const runtimeMode = async (options: SkillsCallOptions): Promise<RuntimeMode> =>
  await phaseBound(options.signal, async () => {
    const { getServerRuntimeMode } = await import('../../../server/runtime-mode.server');
    return getServerRuntimeMode();
  });

const selectSkillsCapability = async (
  options: SkillsCallOptions,
  fixtureVariant: E2ESkillsFixtureVariant,
): Promise<SkillsCapability> => {
  const mode = await runtimeMode(options);
  if (mode === 'e2e') {
    return adaptSkillsCapability(await phaseBound(options.signal, () => e2eSkillsAdapter(fixtureVariant)));
  }
  const server = await phaseBound(options.signal, async () => await import('../../../server/skills.server'));
  return adaptSkillsCapability(server.createSkillsServerAdapter(server.createSkillsServerDependencies()));
};

const preflightSkills = async (options: SkillsCallOptions) => {
  const mode = await runtimeMode(options);
  return mode === 'demo' ? ({ allowed: false, tag: 'ForbiddenDemo' } as const) : ({ allowed: true } as const);
};

const createReportDependencies = (request: Request): WebRpcRouterDependencies['report'] => ({
  getCampaignLabelOverrides: async ({ signal }) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/campaign-labels.server');
      return await server.getCampaignLabelOverridesForServer();
    }),
  getProviderQuotaHistory: async (input, { signal }) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/provider-quota-resolver.server');
      return await server.resolveProviderQuotaHistoryForServer(input, undefined, undefined, abortOptions(signal));
    }),
  getReportActivityRange: async ({ signal }) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/report-activity-range-resolver.server');
      return await server.resolveReportActivityRangeForServer(undefined, undefined, abortOptions(signal));
    }),
  getReportPerfEnabled: async ({ signal }) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/report-payload.server');
      return server.reportPerfEnabled();
    }),
  getReportRevisionBootstrap: async ({ signal }) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/report-payload.server');
      return await server.getReportRevisionBootstrapForServer(undefined, undefined, abortOptions(signal));
    }),
  getReportRevisionManifest: async ({ signal }) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/report-payload.server');
      return await server.getReportRevisionManifestForServer(undefined, undefined, abortOptions(signal));
    }),
  runFocusedBreakdown: async (input, { signal }) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/revision-query-runner.server');
      return await server.runRevisionQueryForServer('breakdown', input, undefined, abortOptions(signal));
    }),
  runFocusedOverview: async (input, { signal }) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/revision-query-runner.server');
      return await server.runRevisionQueryForServer('overview', input, undefined, abortOptions(signal));
    }),
  runFocusedSupport: async (input, { signal }) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/revision-query-runner.server');
      return await server.runRevisionQueryForServer('support', input, undefined, abortOptions(signal));
    }),
  saveProjectGroups: async (input, { signal }) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/report-payload.server');
      const command = parseWebUsageEngineCommand(input);
      if (command.command !== 'replace-project-groups-by-reference') {
        throw new Error('Expected a project group reference command.');
      }
      const result = await server.saveProjectGroupsFromRequestForServer(request, command);
      if (!result.accepted) {
        throw new Error('The project group command was not accepted.');
      }
      return { accepted: true };
    }),
  setCampaignLabelOverride: async (input, { signal }) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/campaign-labels.server');
      return await server.setCampaignLabelOverrideFromRequestForServer(request, input);
    }),
});

const createSessionDependencies = (): WebRpcRouterDependencies['session'] => ({
  getDetail: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/session-detail.server');
      return await server.getLocalSessionDetailForServer(input, undefined, abortOptions(signal));
    }),
  resolveVcs: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/session-vcs.server');
      return await server.resolveSessionVcsForServer(input, undefined, abortOptions(signal));
    }),
  runRevisionQuery: async (kind, input, signal): Promise<unknown> =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/revision-query-runner.server');
      if (kind === 'campaign-children') {
        return await server.runRevisionQueryForServer(
          kind,
          parseSessionCampaignChildrenRequest(input),
          undefined,
          abortOptions(signal),
        );
      }
      if (kind === 'neighbors') {
        return await server.runRevisionQueryForServer(
          kind,
          parseSessionNeighborRequest(input),
          undefined,
          abortOptions(signal),
        );
      }
      if (kind === 'session-lookup') {
        return await server.runRevisionQueryForServer(
          kind,
          parseSessionLookupRequest(input),
          undefined,
          abortOptions(signal),
        );
      }
      return await server.runRevisionQueryForServer(
        kind,
        parseSessionQueryRequest(input),
        undefined,
        abortOptions(signal),
      );
    }),
});

const createSyncDependencies = (request: Request): WebRpcRouterDependencies['sync'] => ({
  getFleet: async (signal) =>
    await phaseBound(signal, async () => {
      const [{ getSyncFleetForServer }, { resolveUsageReadModelForServer }] = await Promise.all([
        import('../../../server/sync-data.server'),
        import('../../../server/usage-read-model-resolver.server'),
      ]);
      return await getSyncFleetForServer(
        await resolveUsageReadModelForServer(),
        signal === undefined ? {} : { signal },
      );
    }),
  setMachineLabel: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/machine-label.server');
      return await server.setMachineLabelFromRequestForServer(request, input);
    }),
});

const DEMO_JOURNAL_MESSAGE = 'The isolated demo reads no local history.';

const createWorkDependencies = (): WebRpcRouterDependencies['work'] => ({
  readAttention: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/work-attention.server');
      return await server.readWorkAttentionForServer(input, abortOptions(signal));
    }),
  // The demo answers an empty Journal without loading the local-history reader (ADR 0003); the e2e
  // runtime reads its disposable fixture home, never the operator's.
  readJournal: async (signal) =>
    await phaseBound(signal, async () => {
      const mode = await runtimeMode(abortOptions(signal));
      if (mode === 'demo') {
        return assembleWorkJournal(unreadWorkJournalSources(DEMO_JOURNAL_MESSAGE), Date.now());
      }
      const server = await import('../../../server/work-journal.server');
      if (mode === 'e2e') {
        const fixture = await import('../../../server/work-journal-e2e-fixture.server');
        const now = Date.now();
        const homeDirectory = await fixture.e2eWorkJournalHome(now);
        return await server.readWorkJournalForServer({ homeDirectory, now: () => now, ...abortOptions(signal) });
      }
      return await server.readWorkJournalForServer(abortOptions(signal));
    }),
  readJournalSession: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/work-journal-session.server');
      return await server.readWorkJournalSessionForServer(input, abortOptions(signal));
    }),
});

const createWorkAttemptsDependencies = (request: Request): WebRpcRouterDependencies['workAttempts'] => ({
  stop: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/work-attempts.server');
      return await server.stopWorkAttemptFromRequestForServer(request, input);
    }),
  list: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/work-attempts.server');
      return await server.listWorkAttemptsForServer(input, abortOptions(signal));
    }),
  release: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/work-attempts.server');
      return await server.releaseWorkAttemptReservationFromRequestForServer(request, input);
    }),
  start: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/work-attempts.server');
      return await server.startWorkAttemptFromRequestForServer(request, input);
    }),
});

const createWorkThreadsDependencies = (request: Request): WebRpcRouterDependencies['workThreads'] => ({
  list: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/work-threads.server');
      return await server.readWorkThreadListForServer(input, abortOptions(signal));
    }),
  detail: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/work-threads.server');
      return await server.readWorkThreadDetailForServer(input, abortOptions(signal));
    }),
  command: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/work-threads.server');
      return await server.executeWorkThreadCommandFromRequestForServer(request, input);
    }),
});

const createWorkRoutingDependencies = (request: Request): WebRpcRouterDependencies['workRouting'] => ({
  isDemo: async (signal) => (await runtimeMode(abortOptions(signal))) === 'demo',
  qualify: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/work-routing-context.server');
      return await server.qualifyWorkRoutingFromRequestForServer(request, input);
    }),
  readContext: async (signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/work-routing-context.server');
      if ((await runtimeMode(abortOptions(signal))) === 'e2e') {
        return server.e2eWorkRoutingContext();
      }
      return await server.getWorkRoutingContextForServer(undefined, abortOptions(signal));
    }),
});

// Delegation (ADR 0077): reads go to the config and the query-only store, writes to the engine; the
// server module answers typed outcomes and selects the e2e fixture itself.
const createDelegationDependencies = (request: Request): WebRpcRouterDependencies['delegation'] => ({
  cancel: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/delegation.server');
      return await server.cancelDelegationFromRequestForServer(request, input);
    }),
  readJobs: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/delegation.server');
      return await server.listDelegationJobsForServer(input, abortOptions(signal));
    }),
  readSettings: async (signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/delegation.server');
      return await server.getDelegationSettingsForServer(abortOptions(signal));
    }),
  recordAcceptance: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/delegation.server');
      return await server.recordDelegationAcceptanceFromRequestForServer(request, input);
    }),
  saveSettings: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/delegation.server');
      return await server.saveDelegationSettingsFromRequestForServer(request, input);
    }),
  simulate: async (input, signal) =>
    await phaseBound(signal, async () => {
      const server = await import('../../../server/delegation.server');
      return await server.simulateDelegationFromRequestForServer(request, input);
    }),
});

export interface WebRpcRouterDependencyOptions {
  /** The e2e Skills fixture to serve; by default the one the request's own header selects. */
  readonly skillsFixtureVariant?: E2ESkillsFixtureVariant;
}

/** The services one request's router calls; `/rpc` and the in-process SSR client build the same ones. */
export const createWebRpcRouterDependencies = (
  request: Request,
  dependencyOptions: WebRpcRouterDependencyOptions = {},
): Promise<WebRpcRouterDependencies> => {
  const fixtureVariant = dependencyOptions.skillsFixtureVariant ?? e2eSkillsFixtureVariantForHeaders(request.headers);
  return Promise.resolve({
    delegation: createDelegationDependencies(request),
    report: createReportDependencies(request),
    session: createSessionDependencies(),
    skills: {
      preflight: preflightSkills,
      selectCapability: async (options) => await selectSkillsCapability(options, fixtureVariant),
    },
    sync: createSyncDependencies(request),
    work: createWorkDependencies(),
    workAttempts: createWorkAttemptsDependencies(request),
    workRouting: createWorkRoutingDependencies(request),
    workThreads: createWorkThreadsDependencies(request),
  });
};
