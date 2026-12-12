import { describe, expect, test } from 'bun:test';
import type { SkillObservations } from '@ai-usage/web-contract/skills';
import { syntheticManagementSnapshot } from '../management/synthetic-fixture.test-helper';
import { OBSERVATION_ROW_OMITTED_TEXT, skillObservationReadQualifications } from '../observations/model';
import { createSkillsPresentationProjection } from '../presentation';
import { createSkillsShellViewModel } from '../shell/model';
import { skillObservationQueryPresentation } from '../shell/observation-query-presentation';
import {
  syntheticCodexRejectedObservations,
  syntheticExposureTruncatedObservations,
  syntheticInventories,
  syntheticKnownPaths,
  syntheticObservations,
  syntheticProvisionalObservations,
  syntheticRepairSnapshot,
  syntheticSnapshot,
  syntheticTarget,
} from '../shell/synthetic-fixture.test-helper';
import { createSkillsWorktableModel, worktableHistorySentence, worktableManagedEmptyText } from './model';

const projection = (
  observations: SkillObservations | undefined,
  observationsError?: string,
  snapshot: unknown = syntheticSnapshot(),
  producerProofCurrent = true,
) => {
  const view = createSkillsShellViewModel({
    inventories: syntheticInventories,
    knownProjectPaths: syntheticKnownPaths,
    pathname: '/skills',
    snapshot,
  });
  const presentation = createSkillsPresentationProjection({
    observations,
    observationsError,
    producerProofCurrent,
    view,
  });
  return { model: createSkillsWorktableModel({ presentation, view }), presentation };
};

describe('Skills worktable observation presentation', () => {
  test('keeps positive facts visible and absence claims provisional after a retained Query refetch error', () => {
    const { model, presentation } = projection(syntheticObservations, 'Synthetic background refetch failure.');

    expect(presentation.observations.view).toMatchObject({
      invocationEvidenceComplete: false,
      producerProofCurrent: false,
    });
    expect(model.filters.find((filter) => filter.id === 'all')?.value).not.toBe('—');
    expect(model.filters.find((filter) => filter.id === 'to-delete')?.value).toContain('provisional');
    expect(model.managedRows.find((row) => row.name === 'alpha-skill')).toMatchObject({
      lastSignalText: 'last 2026-08-02',
    });
    expect(model.projectRows.at(0)).toMatchObject({
      lastSignalText: 'last 2026-08-03',
      observedCount: 2,
    });
    expect(
      model.managedRows.find((row) => row.name === 'alpha-skill')?.cells.flatMap((cell) => cell.evidence),
    ).not.toEqual([]);
  });

  test('retains observation facts while making absence-based claims provisional during refresh', () => {
    const queryPresentation = skillObservationQueryPresentation({
      data: syntheticObservations,
      error: null,
      isFetching: true,
      isStale: true,
    });
    const { model, presentation } = projection(
      queryPresentation.observations,
      queryPresentation.observationsError,
      syntheticSnapshot(),
      queryPresentation.producerProofCurrent,
    );

    expect(presentation.observations.state).toBe('ready');
    expect(presentation.observations.view?.producerProofCurrent).toBe(false);
    expect(model.filters.find((filter) => filter.id === 'all')?.value).not.toBe('—');
    expect(model.filters.find((filter) => filter.id === 'to-delete')?.value).toContain('provisional');
    expect(model.managedRows.find((row) => row.name === 'alpha-skill')?.lastSignalText).not.toContain('loading');
    const retainedEvidence = model.managedRows
      .find((row) => row.name === 'alpha-skill')
      ?.cells.flatMap((cell) => cell.evidence);
    expect(retainedEvidence).not.toEqual([]);
    expect(retainedEvidence?.map((evidence) => evidence.text)).toContain('~1');
    expect(retainedEvidence?.map((evidence) => evidence.text)).not.toContain('~≥1');
    expect(presentation.observations.rowsByName.get('alpha-skill')?.verdictProvisional).toBe(false);
    expect(presentation.observations.rowsByName.get('beta-skill')?.verdictProvisional).toBe(true);
  });

  test('keeps durable project-owned observations when the current project inventory is empty', () => {
    const view = createSkillsShellViewModel({
      inventories: [],
      knownProjectPaths: syntheticKnownPaths,
      pathname: '/skills',
      snapshot: syntheticSnapshot(),
    });
    const presentation = createSkillsPresentationProjection({
      observations: syntheticObservations,
      observationsError: undefined,
      view,
    });
    const model = createSkillsWorktableModel({ presentation, view });

    expect(view.tree.emptyScopes).toHaveLength(1);
    expect(model.projectRows).toHaveLength(1);
    expect(model.projectRows[0]).toMatchObject({
      label: 'Synthetic group',
      observedCount: 1,
      skillCount: 1,
    });
    expect(model.projectRows[0]?.expandedRows).toEqual([
      expect.objectContaining({
        href: undefined,
        kind: 'project-observation',
        name: 'project-review',
        residence: expect.stringContaining('retained project-owned observation'),
      }),
    ]);
  });

  test('marks an expected managed row omitted even when the joined response claims to be exact', () => {
    const { model } = projection(
      {
        ...syntheticObservations,
        invocationLowerBound: false,
        lowerBound: false,
        skills: syntheticObservations.skills.filter((skill) => skill.skillName !== 'beta-skill'),
      },
      undefined,
      syntheticManagementSnapshot(),
    );

    expect(model.managedRows.find((row) => row.name === 'beta-skill')?.lastSignalText).toBe(
      OBSERVATION_ROW_OMITTED_TEXT,
    );
    expect(model.deletionCandidatesProvisional).toBe(true);
    expect(model.filters.find((filter) => filter.id === 'to-delete')).toMatchObject({
      accessibleValue: '0 provisional managed deletion candidates',
      value: '0 provisional',
    });
    expect(
      worktableManagedEmptyText({
        deletionCandidatesProvisional: model.deletionCandidatesProvisional,
        filter: 'to-delete',
        observationsState: 'ready',
      }),
    ).toBe('Deletion candidates are provisional because the loaded observation history is incomplete.');
  });

  test('does not blame omitted rows when bounded invocation history makes deletion candidates provisional', () => {
    const { model } = projection(syntheticProvisionalObservations, undefined, syntheticManagementSnapshot());

    expect(model.deletionCandidatesProvisional).toBe(true);
    expect(
      worktableManagedEmptyText({
        deletionCandidatesProvisional: model.deletionCandidatesProvisional,
        filter: 'to-delete',
        observationsState: 'ready',
      }),
    ).toBe('Deletion candidates are provisional because the loaded observation history is incomplete.');
  });

  test('makes the catalogue provisional when an expected project-owned name is omitted', () => {
    const { model } = projection({
      ...syntheticObservations,
      invocationLowerBound: false,
      lowerBound: false,
      skills: syntheticObservations.skills.filter(
        (skill) => skill.skillName !== 'project-review' && skill.verdict !== 'offered-only',
      ),
    });

    expect(model.filters.find((filter) => filter.id === 'catalogue-only')).toMatchObject({
      accessibleValue: '0 names provisionally classified as offered-only',
      value: '0 provisional',
    });
    expect(model.catalogue).toMatchObject({
      description: expect.stringContaining('classification is provisional'),
      emptyText: 'No catalogue-only row appears in loaded history; classification remains provisional.',
    });
  });

  test('labels bounded dates as retained and explains incompleteness without guessing its cause', () => {
    const exposure = projection(syntheticExposureTruncatedObservations);
    const invocation = projection(syntheticProvisionalObservations);
    const row = exposure.presentation.observations.rowsByName.get('alpha-skill');

    expect(exposure.model.managedRows.find((candidate) => candidate.name === 'alpha-skill')?.lastSignalText).toBe(
      'latest retained 2026-08-02',
    );
    expect(exposure.model.filters.find((filter) => filter.id === 'catalogue-only')?.value).toBe('≥1');
    expect(exposure.model.catalogue.foldSummary).toContain('≥1 skill name');
    expect(exposure.model.catalogue.rollups.at(0)?.entryCountText).toBe('≥1 skill name');
    expect(invocation.model.filters.find((filter) => filter.id === 'all')?.value).toBe('≥4');
    expect(invocation.model.headline).toContain('At least 4 skill names');
    expect(invocation.model.filters.find((filter) => filter.id === 'to-adopt')?.value).toBe('≥0');
    expect(invocation.model.adoption.emptyText).toBe(
      'No runtime-installed adoption candidate appears in loaded history.',
    );
    expect(invocation.model.filters.find((filter) => filter.id === 'to-delete')?.value).toBe('1 provisional');
    expect(invocation.model.filters.find((filter) => filter.id === 'catalogue-only')?.value).toBe('1 provisional');
    expect(invocation.model.filters.find((filter) => filter.id === 'catalogue-only')?.accessibleValue).toBe(
      '1 name provisionally classified as offered-only',
    );
    expect(invocation.model.catalogue.description).toContain('classification is provisional');
    expect(invocation.model.catalogue.foldSummary).toContain('1 provisional skill name');
    expect(invocation.model.catalogue.rollups.at(0)?.entryCountText).toBe('1 provisional skill name');
    expect(invocation.model.projectRows.at(0)).toMatchObject({
      observedCount: 2,
      observedCountLowerBound: true,
      summary: expect.stringContaining('At least 2 with invocation evidence — top retained:'),
    });
    expect(exposure.model.projectRows.at(0)?.summary).toContain('project-review (~4 Codex · 2 OpenCode)');
    expect(worktableHistorySentence(row, exposure.presentation.observations.view)).toContain(
      'Latest retained signal 2026-08-02.',
    );
    expect(
      worktableHistorySentence(
        invocation.presentation.observations.rowsByName.get('alpha-skill'),
        invocation.presentation.observations.view,
      ),
    ).toContain('at least 2 recorded');
    expect(skillObservationReadQualifications(exposure.presentation.observations.view!)).toEqual([
      {
        channel: 'exposure',
        message:
          'Exposure evidence has an unattributed gap, so affected exposed counts are lower bounds. Invocation verdicts are not affected.',
      },
    ]);
    expect(skillObservationReadQualifications(invocation.presentation.observations.view!)).toEqual([
      {
        channel: 'invocations',
        message:
          'Invocation evidence has an unattributed gap, so affected declared or inferred counts are lower bounds and cross-harness absence verdicts are provisional.',
      },
      {
        channel: 'exposure',
        message:
          'Exposure evidence has an unattributed gap, so affected exposed counts are lower bounds. Invocation verdicts are not affected.',
      },
    ]);

    const exposureSilentRow = exposure.presentation.observations.rowsByName.get('beta-skill');
    const invocationSilentRow = invocation.presentation.observations.rowsByName.get('beta-skill');
    expect(worktableHistorySentence(exposureSilentRow, exposure.presentation.observations.view)).toContain(
      'No invocation recorded by any harness that can report.',
    );
    expect(worktableHistorySentence(exposureSilentRow, exposure.presentation.observations.view)).toContain(
      'No signal in loaded history for Claude Code, Codex, OpenCode.',
    );
    expect(worktableHistorySentence(invocationSilentRow, invocation.presentation.observations.view)).toContain(
      'No invocation in loaded history by any harness that can report.',
    );
  });
});

describe('Skills worktable per-harness evidence scoping', () => {
  test('renders a clean harness exactly while its rejected sibling renders a floor', () => {
    const { model, presentation } = projection(syntheticCodexRejectedObservations);
    const alpha = model.managedRows.find((row) => row.name === 'alpha-skill');
    const evidenceByColumn = new Map(
      alpha?.cells.map((cell) => [
        model.columns.find((column) => column.key === cell.columnKey)?.harnessKey,
        cell.evidence,
      ]),
    );

    // Claude Code collected every line it had, so its two declared invocations are a number.
    expect(evidenceByColumn.get('claude')?.map((entry) => entry.text)).toEqual(['2']);
    expect(evidenceByColumn.get('claude')?.at(0)?.accessibleText).toBe('2 recorded invocations in Claude Code');
    // Codex rejected one line, so only Codex's counts are floors.
    expect(evidenceByColumn.get('codex')?.map((entry) => entry.text)).toEqual(['~≥1']);
    expect(evidenceByColumn.get('codex')?.at(0)?.accessibleText).toBe(
      'at least 1 invocation reconstructed from traces in Codex',
    );

    // The cross-harness verdicts are untouched: "invoked in no observable harness" cannot be proved
    // while Codex's invocation evidence is short, whatever Claude Code's numbers are worth.
    expect(model.deletionCandidatesProvisional).toBe(true);
    expect(model.filters.find((filter) => filter.id === 'to-delete')?.value).toBe('1 provisional');
    expect(presentation.observations.view?.invocationLowerBound).toBe(true);
    expect(presentation.observations.view?.invocationEvidenceComplete).toBe(false);
    expect(skillObservationReadQualifications(presentation.observations.view!)).toEqual([
      {
        channel: 'invocations',
        message:
          'Invocation evidence is incomplete for Codex. Only Codex declared or inferred counts are lower bounds; cross-harness absence verdicts are provisional.',
      },
      {
        channel: 'exposure',
        message:
          'Exposure evidence is incomplete for Codex. Only Codex exposed counts are lower bounds. Invocation verdicts are not affected.',
      },
    ]);
  });

  test('qualifies a per-harness absence phrase by that harness own completeness', () => {
    const { presentation } = projection(syntheticCodexRejectedObservations);
    const sentence = worktableHistorySentence(
      presentation.observations.rowsByName.get('beta-skill'),
      presentation.observations.view,
    );

    expect(sentence).toContain('No signal recorded for Claude Code, OpenCode.');
    expect(sentence).toContain('No signal in loaded history for Codex.');
    // The "any harness that can report" clause is cross-harness and stays global.
    expect(sentence).toContain('No invocation in loaded history by any harness that can report.');
  });
});

describe('Skills worktable issues', () => {
  test.each([6, 7, 8])('keeps the count on every row with %i broken links', (count) => {
    const names = Array.from({ length: count }, (_, index) => `broken-${index + 1}`);
    const { model, presentation } = projection(undefined, undefined, syntheticRepairSnapshot(names));

    expect(presentation.health.toRepairCount).toBe(count);
    expect(model.managedRows.map((row) => row.issueCount)).toEqual(names.map(() => 1));
  });

  test('keeps unequal global counts separate from healthy skills and project homonyms', () => {
    const snapshot = syntheticRepairSnapshot(['two-issues', 'project-review', 'healthy']);
    const targets = [...snapshot.targets, syntheticTarget('opencode', 'OpenCode')];
    const { model } = projection(undefined, undefined, {
      ...snapshot,
      summary: { ...snapshot.summary, healthyProjectionCount: 3, targetCount: 2 },
      targets,
      projections: targets.flatMap((target) =>
        snapshot.projections.map((item) => ({
          ...item,
          expectedPath: `${target.path}/${item.skillName}`,
          targetId: target.id,
          state:
            item.skillName === 'two-issues' || (item.skillName === 'project-review' && target.id === 'codex')
              ? 'broken-link'
              : 'linked',
        })),
      ),
    });

    expect(model.managedRows.map((row) => [row.name, row.issueCount])).toEqual([
      ['healthy', 0],
      ['project-review', 1],
      ['two-issues', 2],
    ]);
    expect(model.projectRows[0]?.expandedRows).toContainEqual(
      expect.objectContaining({ name: 'project-review', issueCount: 0 }),
    );
  });
});

const snapshotWithTargets = (targets: readonly ReturnType<typeof syntheticTarget>[]) => ({
  ...syntheticSnapshot(),
  targets,
});

const evidenceIn = (
  row:
    | {
        readonly cells: readonly {
          readonly columnKey: string;
          readonly evidence: readonly { readonly text: string }[];
        }[];
      }
    | undefined,
  columnKey: string,
) => row?.cells.find((cell) => cell.columnKey === columnKey)?.evidence.map((entry) => entry.text);

describe('Skills worktable placement-target columns', () => {
  test('resolves a declared target id to its harness, without a second column of the same label', () => {
    const { model } = projection(
      syntheticObservations,
      undefined,
      snapshotWithTargets([syntheticTarget('claude-code', 'Claude Code')]),
    );

    expect(model.columns.find((column) => column.key === 'target:claude-code')?.harnessKey).toBe('claude');
    expect(model.columns.filter((column) => column.label === 'Claude Code')).toHaveLength(1);
    expect(
      evidenceIn(
        model.managedRows.find((row) => row.name === 'alpha-skill'),
        'target:claude-code',
      ),
    ).toEqual(['2']);
  });

  test('gives an unrecognised target id no harness even when its label matches one', () => {
    const { model } = projection(
      syntheticObservations,
      undefined,
      snapshotWithTargets([syntheticTarget('team-codex', 'Codex')]),
    );
    const alpha = model.managedRows.find((row) => row.name === 'alpha-skill');

    expect(model.columns.find((column) => column.key === 'target:team-codex')?.harnessKey).toBeUndefined();
    expect(evidenceIn(alpha, 'target:team-codex')).toEqual([]);
    expect(evidenceIn(alpha, 'harness:codex')).toEqual(['~1']);
  });

  test('keeps a column for every observable harness no enabled target claims', () => {
    const { model } = projection(
      syntheticObservations,
      undefined,
      snapshotWithTargets([syntheticTarget('codex', 'Codex'), syntheticTarget('opencode', 'OpenCode', false)]),
    );

    expect(model.columns.map((column) => [column.key, column.harnessKey])).toEqual([
      ['target:codex', 'codex'],
      ['harness:claude', 'claude'],
      ['harness:opencode', 'opencode'],
    ]);
  });
});
