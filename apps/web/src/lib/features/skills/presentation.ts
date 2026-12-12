import type { SkillManagementSnapshot } from '@ai-usage/skills';
import type { SkillObservations } from '@ai-usage/web-contract/skills';
import {
  buildGlobalSkillExposure,
  buildSkillHealthSummary,
  describeProjectSkillPlacement,
  type GlobalSkillExposure,
  groupUnmanagedEntries,
  type ProjectSkillRow,
  type SkillHealthSummary,
  type UnmanagedGroup,
} from '../../foundation/skills-page-model';
import { matrixDotTone } from './management/model';
import {
  buildSkillObservationsView,
  homonymNote,
  installVerdictText,
  managedVerdictDescribesInstall,
  observedHarnessSummary,
  type SkillInstallScope,
  type SkillObservationRow,
  type SkillObservationsPresentationState,
  type SkillObservationsView,
  skillObservationsPresentationState,
} from './observations/model';
import type { SkillsShellViewModel } from './shell/model';
import {
  deriveInstallationAction,
  type GroupedSkillDiagnostic,
  groupSkillDiagnostics,
  type InstallationAction,
} from './skill-document-inspector-model';

type GlobalSkill = SkillManagementSnapshot['skills'][number];

export interface SkillsObservationPresentation {
  readonly errorMessage: string | undefined;
  readonly omittedSkillNames: ReadonlySet<string>;
  readonly rowsByName: ReadonlyMap<string, SkillObservationRow>;
  readonly state: SkillObservationsPresentationState;
  readonly view: SkillObservationsView | undefined;
}

export interface SkillsSelectedPresentation {
  readonly diagnostics: readonly GroupedSkillDiagnostic[];
  readonly exposure: readonly GlobalSkillExposure[];
  readonly exposureSummaryText: string;
  readonly exposureTones: Readonly<Record<'broken' | 'copy' | 'linked' | 'missing', number>>;
  readonly globalSkill: GlobalSkill | undefined;
  readonly homonym: string | undefined;
  readonly installationAction: InstallationAction | undefined;
  readonly installScope: SkillInstallScope;
  readonly managedClaimApplies: boolean;
  readonly name: string | undefined;
  readonly observationRow: SkillObservationRow | undefined;
  readonly observationRowOmitted: boolean;
  readonly observedSummary: string;
  readonly projectPlacementSummary: readonly string[];
  readonly projectSkill: ProjectSkillRow | undefined;
  readonly verdict: string | undefined;
}

export interface SkillsPresentationProjection {
  readonly globalIssueCounts: ReadonlyMap<string, number>;
  readonly health: SkillHealthSummary;
  readonly observations: SkillsObservationPresentation;
  readonly selected: SkillsSelectedPresentation;
  readonly unmanagedGroups: readonly UnmanagedGroup[];
  readonly unmanagedUsageByName:
    | ReadonlyMap<string, { readonly lastObservedAt: string | null; readonly summary: string }>
    | undefined;
}

const buildObservationPresentation = (
  observations: SkillObservations | undefined,
  errorMessage: string | undefined,
  expectedSkillNames: ReadonlySet<string>,
  producerProofCurrent: boolean,
): SkillsObservationPresentation => {
  // TanStack retains the previous successful value during revalidation and after a background
  // failure. Positive observations in that value remain facts. Only the time-bounded producer proof
  // is invalidated, so absence-derived verdicts become provisional until a current answer settles.
  const view =
    observations === undefined
      ? undefined
      : buildSkillObservationsView(observations, { producerProofCurrent: producerProofCurrent && !errorMessage });
  const rowsByName = new Map((view?.rows ?? []).map((row) => [row.skillName, row]));
  return {
    errorMessage,
    omittedSkillNames:
      view === undefined
        ? new Set()
        : new Set([...expectedSkillNames].filter((skillName) => !rowsByName.has(skillName))),
    rowsByName,
    state: skillObservationsPresentationState(observations, errorMessage),
    view,
  };
};

const buildSelectedPresentation = (
  view: SkillsShellViewModel,
  observations: SkillsObservationPresentation,
): SkillsSelectedPresentation => {
  const globalSkill = view.selectionDetail.kind === 'global-skill' ? view.selectionDetail.skill : undefined;
  const projectSkill = view.selectionDetail.kind === 'project-skill' ? view.selectionDetail.skill : undefined;
  const name = globalSkill?.name ?? projectSkill?.name;
  const installScope: SkillInstallScope = projectSkill === undefined ? 'global' : 'project';
  const observationRow = name === undefined ? undefined : observations.rowsByName.get(name);
  const observationRowOmitted = name !== undefined && observations.omittedSkillNames.has(name);
  const exposure = globalSkill === undefined ? [] : buildGlobalSkillExposure(view.snapshot, globalSkill.name);
  const exposureTones = { broken: 0, copy: 0, linked: 0, missing: 0 };
  for (const item of exposure) {
    const tone = matrixDotTone(item.state);
    if (tone !== 'none') {
      exposureTones[tone] += 1;
    }
  }
  const exposureSummaryText = [
    exposureTones.missing > 0 ? `${exposureTones.missing} to link` : undefined,
    exposureTones.broken > 0 ? `${exposureTones.broken} to repair` : undefined,
    exposureTones.copy > 0 ? `${exposureTones.copy} blocked` : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(' · ');
  const verdict = observationRow === undefined ? undefined : installVerdictText(observationRow, installScope);
  return {
    diagnostics: globalSkill === undefined ? [] : groupSkillDiagnostics(globalSkill.diagnostics),
    exposure,
    exposureSummaryText,
    exposureTones,
    globalSkill,
    homonym: observationRow === undefined ? undefined : homonymNote(observationRow, installScope),
    installScope,
    installationAction: globalSkill === undefined ? undefined : deriveInstallationAction(globalSkill, exposure),
    name,
    observationRow,
    observationRowOmitted,
    observedSummary: observationRow === undefined ? '' : observedHarnessSummary(observationRow),
    projectPlacementSummary:
      projectSkill === undefined
        ? []
        : [...new Set(projectSkill.observations.map((observation) => describeProjectSkillPlacement(observation)))],
    projectSkill,
    managedClaimApplies: observationRow === undefined || managedVerdictDescribesInstall(observationRow, installScope),
    verdict,
  };
};

export const createSkillsPresentationProjection = (input: {
  readonly observations: SkillObservations | undefined;
  readonly observationsError: string | undefined;
  readonly producerProofCurrent?: boolean;
  readonly view: SkillsShellViewModel;
}): SkillsPresentationProjection => {
  const expectedObservationSkillNames = new Set<string>();
  const globalIssueCounts = new Map<string, number>();
  for (const scope of input.view.tree.scopes) {
    for (const skill of scope.skills) {
      expectedObservationSkillNames.add(skill.name);
      if (scope.type === 'global') {
        globalIssueCounts.set(skill.name, skill.issueCount);
      }
    }
  }
  const observations = buildObservationPresentation(
    input.observations,
    input.observationsError,
    expectedObservationSkillNames,
    input.producerProofCurrent ?? true,
  );
  const unmanagedUsageByName =
    observations.view === undefined
      ? undefined
      : new Map(
          observations.view.rows.map((row) => [
            row.skillName,
            { lastObservedAt: row.lastObservedAt, summary: observedHarnessSummary(row) },
          ]),
        );
  return {
    globalIssueCounts,
    health: buildSkillHealthSummary(input.view.snapshot),
    observations,
    selected: buildSelectedPresentation(input.view, observations),
    unmanagedGroups: groupUnmanagedEntries(input.view.snapshot),
    unmanagedUsageByName,
  };
};
