import type { WebContractClient } from '@ai-usage/web-contract';
import { parseWorkAttentionOutput } from '@ai-usage/web-contract/work';
import { createE2EProviderQuotaHistoryFixture } from '../../src/lib/features/report/composition/provider-quota-e2e-fixture';
import { createE2EReportActivityRangeFixture } from '../../src/lib/features/report/composition/report-activity-range-e2e-fixture';
import { API_PATH_PREFIX, type ApiOperation, type ApiRefusal, refusalStatus } from '../web-api';
import {
  e2eDelegationJobs,
  e2eDelegationSettings,
  saveE2EDelegationSettings,
  simulateE2EDelegation,
} from './delegation-e2e-fixture.server';
import {
  createE2ESkillTargetDirectory,
  previewE2EReconcileAllSkills,
  readE2EKnownSkillProjectPaths,
  readE2EProjectSkillMarkdown,
  readE2ERefreshedSkillManagementSnapshot,
  readE2ESkillManagementSnapshot,
  readE2ESkillMarkdown,
  readE2ESkillObservations,
  readE2ESkillProjectInventories,
  readExtendedE2EKnownSkillProjectPaths,
  readExtendedE2ESkillProjectInventories,
  reconcileAllE2ESkills,
  reconcileE2ESkill,
  toggleE2ESkill,
  writeE2ESkillManagementConfig,
  writeE2ESkillMarkdown,
} from './skills-e2e-fixture.server';
import recordedAttention from './work-attention.json' with { type: 'json' };
import { e2eWorkRoutingContext, e2eWorkRoutingQualification } from './work-routing-fixture.server';
import { createSyntheticWorkThreadStore } from './work-threads-e2e-fixture.server';

/** The answers of the web API in the browser tests. The report is no part of them: these pages make it up themselves. */

/** A spec sends it with its pages for a Skills library whose names fit the pictures it compares. */
export const SKILLS_FIXTURE_HEADER = 'x-ai-usage-e2e-skills-fixture';

/** What an operation says instead of an answer. */
class Refused extends Error {
  readonly refusal: ApiRefusal;

  constructor(refusal: ApiRefusal) {
    super(refusal.message);
    this.refusal = refusal;
  }
}

type Operation<Procedure> = Procedure extends (input: infer Input, ...rest: never[]) => Promise<infer Answer>
  ? (input: Input, headers: Headers) => Answer | Promise<Answer>
  : never;
type AnyOperation = (input: unknown, headers: Headers) => unknown;
type Operations<Client> = {
  readonly [Namespace in keyof Client]: {
    readonly [Name in keyof Client[Namespace]]: Operation<Client[Namespace][Name]>;
  };
};

const UNCACHED = { 'cache-control': 'no-store' } as const;
const failure = (status: number, error: ApiRefusal): Response =>
  Response.json({ error }, { headers: UNCACHED, status });

const refuse =
  (code: string, message: string, data: unknown = {}) =>
  (): never => {
    throw new Refused({ code, data, message });
  };
const noReport = refuse('IncompatibleStore', 'These pages make up their report. No server has it.');
const noEngine = refuse('EngineUnavailable', 'Execution is not available in this runtime.');
const noDelegationCommand = refuse('Unavailable', 'Delegation commands are not available in this runtime.', {
  reason: 'not-available-in-runtime',
});

const hasSkillsOfPictures = (headers: Headers): boolean => headers.get(SKILLS_FIXTURE_HEADER) === 'visual';

export const createWebApiFixture = () => {
  const tasks = createSyntheticWorkThreadStore();
  const operations = {
    campaign: {
      labelOverrides: () => ({ campaignLabelOverrides: [] }),
      setLabelOverride: refuse('InvalidInput', 'These pages have no configuration to write.'),
    },
    delegation: {
      cancel: noDelegationCommand,
      jobs: async (input) => ({ ...(await e2eDelegationJobs(input)), omitted: 0 }),
      recordAcceptance: noDelegationCommand,
      saveSettings: async (input) => {
        const saved = await saveE2EDelegationSettings(input);
        switch (saved.kind) {
          case 'ok':
            return saved.data;
          case 'conflict':
            throw new Refused({ code: 'Conflict', data: { revision: saved.revision }, message: saved.message });
          default:
            throw new Refused({
              code: 'InvalidInput',
              data: { issues: saved.issues, reason: saved.reason },
              message: saved.message,
            });
        }
      },
      settings: () => e2eDelegationSettings(),
      simulate: (input) => simulateE2EDelegation(input),
    },
    projectGroup: { save: noEngine },
    quota: {
      announcements: () => ({
        checkedAt: '2026-07-15T10:40:00.000Z',
        events: [{ announcedAt: '2026-07-15T09:32:00.000Z', id: 'fixture', kind: 'automatic', url: null }],
        stale: false,
      }),
      history: () => createE2EProviderQuotaHistoryFixture(),
    },
    report: {
      activityRange: (selection) => ({ ok: true, range: createE2EReportActivityRangeFixture(selection) }),
      focusedBreakdown: noReport,
      focusedOverview: noReport,
      focusedSupport: noReport,
      revisionBootstrap: noReport,
      revisionManifest: noReport,
    },
    runtime: { reportPerfEnabled: () => false },
    session: {
      campaignChildren: noReport,
      detail: refuse('Unavailable', 'These pages make up their Sessions. No server has them.'),
      lookup: noReport,
      neighbors: noReport,
      page: noReport,
      vcs: refuse('Unavailable', 'These pages make up their Sessions. No server has them.'),
    },
    skills: {
      createTargetDirectory: (input) => createE2ESkillTargetDirectory(input).data,
      knownProjectPaths: (_input, headers) => [
        ...(hasSkillsOfPictures(headers) ? readE2EKnownSkillProjectPaths() : readExtendedE2EKnownSkillProjectPaths())
          .data,
      ],
      managedMarkdown: ({ skillName }) => readE2ESkillMarkdown(skillName).data,
      observations: () => readE2ESkillObservations().data,
      previewReconcileAll: () => previewE2EReconcileAllSkills().data,
      projectInventories: (_input, headers) => [
        ...(hasSkillsOfPictures(headers) ? readE2ESkillProjectInventories() : readExtendedE2ESkillProjectInventories())
          .data,
      ],
      projectMarkdown: (input) => readE2EProjectSkillMarkdown(input).data,
      reconcileAll: () => reconcileAllE2ESkills().data,
      reconcileOne: ({ skillName }) => reconcileE2ESkill(skillName).data,
      refreshSnapshot: () => readE2ERefreshedSkillManagementSnapshot().data,
      saveConfig: (config) => writeE2ESkillManagementConfig(config).data,
      saveManagedMarkdown: (input) => writeE2ESkillMarkdown(input).data,
      snapshot: () => readE2ESkillManagementSnapshot().data,
      toggleProjection: (input) => toggleE2ESkill(input).data,
    },
    sync: {
      fleet: () => ({
        currentMachine: { id: 'e2e-current-machine', label: 'E2E current machine' },
        machines: [],
        omittedMachines: 0,
        skipped: 0,
      }),
      setMachineLabel: noEngine,
    },
    work: { attention: () => parseWorkAttentionOutput(recordedAttention) },
    workAttempts: {
      list: () => ({
        attempts: [],
        generatedAt: new Date().toISOString(),
        skipped: 0,
        target: null,
        truncated: false,
        unreadable: [],
      }),
      release: noEngine,
      start: noEngine,
      stop: noEngine,
    },
    workRouting: {
      context: () => e2eWorkRoutingContext(),
      qualify: (input) => e2eWorkRoutingQualification(input),
    },
    workThreads: {
      command: (input) => tasks.executeCommand(input),
      detail: ({ threadId }) => tasks.readDetail(threadId),
      list: (query) => tasks.readList(query),
    },
  } satisfies Operations<WebContractClient>;

  const byPath = new Map<string, readonly [ApiOperation, AnyOperation]>(
    Object.entries(operations).flatMap(([namespace, group]) =>
      Object.entries(group).map(([name, operation]) => {
        const named = `${namespace}/${name}`;
        // The table has an operation for each procedure and no other. A page sends what the procedure takes.
        return [`${API_PATH_PREFIX}${named}`, [named as ApiOperation, operation as AnyOperation]] as const;
      }),
    ),
  );

  return async (request: Request, pathname: string): Promise<Response> => {
    const [named, operation] = byPath.get(pathname) ?? [];
    if (named === undefined || operation === undefined) {
      return failure(404, { code: 'NOT_FOUND', data: null, message: 'No procedure matched' });
    }
    if (request.method !== 'POST') {
      return new Response(null, { headers: { allow: 'POST' }, status: 405 });
    }
    try {
      return Response.json(await operation(await request.json(), request.headers), { headers: UNCACHED });
    } catch (cause) {
      if (cause instanceof Refused) {
        return failure(refusalStatus(named, cause.refusal.code), cause.refusal);
      }
      process.stderr.write(`${named} failed: ${Bun.inspect(cause)}\n`);
      return failure(500, { code: 'INTERNAL_SERVER_ERROR', data: null, message: 'Internal server error' });
    }
  };
};
