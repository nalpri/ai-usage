<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import {
    actionRow,
    groupCount,
    groupHeader,
    groupPanel,
    groupTitle,
    searchInput,
  } from '@ai-usage/design-system/svelte';
  import { projectBreakdownCsv, reportCsvFilename } from '@ai-usage/report-core/csv';
  import type { FocusedProjectGroup } from '@ai-usage/report-core/focused-report-query';
  import type { ProjectGroupConfig } from '@ai-usage/report-core/project-group';
  import { fmtNum } from '../../../foundation/presentation/format';
  import ProjectGroupEditor from '../actions/project-group-editor.svelte';
  import ReportSharingActions from '../actions/report-sharing-actions.svelte';
  import { projectSearchRows, projectsEmptyMessage } from '../project-presentation';
  import type { ReportEmptyState } from '../report-empty-state';
  import type { WebReportPayloadWithoutRows } from '../web-report-payload';
  import ProjectSummary from './project-summary.svelte';
  import { analysisActions } from './styles';

  let {
    disabled,
    emptyState = null,
    generatedAt,
    groups,
    machineCount = null,
    onProjectFilter,
    onSave,
    payload,
    revision,
  }: {
    disabled: boolean;
    emptyState?: ReportEmptyState | null;
    generatedAt: string;
    groups: readonly FocusedProjectGroup[];
    /** Store-wide machine count when known exactly; null when unknown or truncated. */
    machineCount?: number | null;
    onProjectFilter: (value: string) => void;
    onSave: (projectGroups: readonly ProjectGroupConfig[]) => Promise<void>;
    payload: Pick<WebReportPayloadWithoutRows, 'projectGroupConfigs' | 'projectGroups'>;
    /** The revision `payload`'s project groups were read at. */
    revision: string;
  } = $props();

  let disclosure = $state<HTMLDetailsElement>();
  const findInTable = css({
    '& summary': { cursor: 'pointer', color: 'muted', fontSize: '13px', py: '8px' },
    '& input': { maxW: 'full' },
  });
  let query = $state('');
  let summary = $state<HTMLElement>();
  const sources = $derived((payload.projectGroups ?? []).flatMap(({ sources: groupSources }) => groupSources));
  const visible = $derived(projectSearchRows(groups, query, payload.projectGroups));
  const openManagement = (): void => {
    if (!(disclosure && summary)) {
      return;
    }
    disclosure.open = true;
    summary.focus();
  };
  const createExport = async (): Promise<{ csv: string; filename: string }> => ({
    csv: projectBreakdownCsv(visible),
    filename: reportCsvFilename('projects', generatedAt),
  });
  const disclosureClass = css({
    mt: '28px',
    '& > summary': {
      p: '16px 0',
      borderTop: '1px solid token(colors.line)',
      color: 'ink',
      cursor: 'pointer',
      fontSize: '13px',
      fontWeight: 500,
      _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
    },
    '&[open] > summary': { mb: '10px' },
  });
  const projectsPanel = css({ minW: 0 });
</script>

<section class={projectsPanel} data-projects-panel>
  <section class={groupPanel} data-breakdown-panel="projects">
    <header class={groupHeader}>
      <h2 class={groupTitle}>Projects</h2>
      <span class={groupCount} title={`${fmtNum(visible.length)} projects`}
        >{fmtNum(visible.length)}{query ? ` of ${fmtNum(groups.length)}` : ''}
        projects</span
      >
      <div class={cx(actionRow, analysisActions)}>
        <details class={findInTable}>
          <summary>Find in projects{query ? ' · active' : ''}</summary>
          <input
            aria-label="Find in projects"
            class={searchInput}
            placeholder="Find in projects"
            type="search"
            bind:value={query}
          >
        </details>
        <ReportSharingActions {createExport} />
      </div>
    </header>
    <ProjectSummary
      {...payload.projectGroups === undefined ? {} : { catalogue: payload.projectGroups }}
      emptyMessage={projectsEmptyMessage(query, emptyState)}
      groups={visible}
      onManageProjectGroups={openManagement}
      {onProjectFilter}
      showMachines={machineCount !== 1}
    />
  </section>
  <details class={disclosureClass} bind:this={disclosure}>
    <summary bind:this={summary}>Manage project groups</summary>
    <ProjectGroupEditor {disabled} initialGroups={payload.projectGroupConfigs ?? []} {onSave} {revision} {sources} />
  </details>
</section>
