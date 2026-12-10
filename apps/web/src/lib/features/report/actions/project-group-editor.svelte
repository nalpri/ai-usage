<script lang="ts">
  import {
    type ProjectGroupConfig,
    type ProjectSourceSelector,
    projectLabelWithMachine,
    projectSourceSelectorFor,
    projectSourceSelectorsEqual,
  } from '@ai-usage/report-core/project-group';
  import type { UsageReportProjectSource } from '@ai-usage/report-core/report-data';
  import { useQueryClient } from '@tanstack/svelte-query';
  import { untrack } from 'svelte';
  import { button, field, item, list, muted, panel, panelHeader, row, stack, title } from '../breakdown/styles';
  import { moveProjectSourcesToGroup } from '../project-group-actions';
  import {
    projectGroupEditorListAfterSave,
    projectGroupEditorListAfterView,
    projectGroupEditorListFrom,
  } from './project-group-editor-list';
  import { createProjectGroupSave } from './project-group-save';

  let {
    createGroupId = () => globalThis.crypto.randomUUID(),
    disabled = false,
    initialGroups,
    onSave,
    revision,
    sources,
  }: {
    createGroupId?: () => string;
    disabled?: boolean;
    initialGroups: readonly ProjectGroupConfig[];
    onSave: (groups: readonly ProjectGroupConfig[]) => Promise<void>;
    /** The revision `initialGroups` were read at: the one the editor's next save names. */
    revision: string;
    sources: readonly UsageReportProjectSource[];
  } = $props();

  let editorList = $state(untrack(() => projectGroupEditorListFrom({ groups: initialGroups, revision })));
  const configs = $derived(editorList.groups);
  let selectedIds = $state<string[]>([]);
  let draftName = $state('');
  let renames = $state<Record<string, string>>({});
  const save = createProjectGroupSave({ onSave: (groups) => onSave(groups), queryClient: useQueryClient() });
  const saving = $derived(save.saving);
  let status = $state<string | null>(null);
  // The list is read again from the view when the revision on screen or its groups change. Only the list:
  // the name being typed, the selected sources, the renames being typed and the focus stay.
  $effect(() => {
    const view = { groups: initialGroups, revision };
    editorList = projectGroupEditorListAfterView(
      untrack(() => editorList),
      view,
    );
  });

  const sortedSources = $derived(
    [...sources].sort((left, right) => sourceLabel(left).localeCompare(sourceLabel(right))),
  );
  const selectedSources = $derived(sortedSources.filter((source) => selectedIds.includes(source.id)));
  const sourceLabel = (source: UsageReportProjectSource): string =>
    projectLabelWithMachine(source.project, source.machineLabel);
  const selectorLabel = (selector: ProjectSourceSelector): string =>
    [selector.sourcePath, selector.project, selector.machineId].filter(Boolean).join(' · ');
  const matchingSource = (selector: ProjectSourceSelector): UsageReportProjectSource | undefined =>
    sortedSources.find((source) => projectSourceSelectorsEqual(selector, projectSourceSelectorFor(source)));
  const selectSource = (id: string, checked: boolean): void => {
    selectedIds = checked ? [...new Set([...selectedIds, id])] : selectedIds.filter((value) => value !== id);
  };
  /** Saves `next` and says what happened; true only when the groups were saved. */
  const persist = async (next: readonly ProjectGroupConfig[], message: string): Promise<boolean> => {
    status = null;
    // The revision this save names, read before it is sent: the prop may change while the save is pending.
    const savedAt = revision;
    const result = await save.save(next);
    // A refusal (another project group save in flight) or a failure, said in the same status line.
    if (result.kind !== 'saved') {
      status = result.message;
      return false;
    }
    // Its own write only while the list is still the one read at that revision; once the view has moved,
    // the list it gave stays (ADR 0116).
    editorList = projectGroupEditorListAfterSave(editorList, next, savedAt);
    status = message;
    return true;
  };
  const createOrExtend = async (): Promise<void> => {
    const name = draftName.trim();
    if (!(name && selectedSources.length > 0)) {
      return;
    }
    const next = moveProjectSourcesToGroup({
      createGroupId: createGroupId(),
      groupName: name,
      projectGroups: [...configs],
      projectSources: [...sources],
      selectedSources,
    });
    if (await persist(next, `Saved ${name}`)) {
      draftName = '';
      selectedIds = [];
    }
  };
  const rename = async (group: ProjectGroupConfig): Promise<void> => {
    const name = (renames[group.id] ?? group.name).trim();
    if (!name || name === group.name) {
      return;
    }
    await persist(
      configs.map((config) => (config.id === group.id ? { ...config, name } : config)),
      `Renamed ${group.name}`,
    );
  };
  const deleteGroup = async (group: ProjectGroupConfig): Promise<void> => {
    await persist(
      configs.filter((config) => config.id !== group.id),
      `Deleted ${group.name}`,
    );
  };
  const removeSelector = async (group: ProjectGroupConfig, selector: ProjectSourceSelector): Promise<void> => {
    const remaining = group.sources.filter((candidate) => !projectSourceSelectorsEqual(candidate, selector));
    await persist(
      remaining.length > 0
        ? configs.map((config) => (config.id === group.id ? { ...config, sources: remaining } : config))
        : configs.filter((config) => config.id !== group.id),
      `Updated ${group.name}`,
    );
  };
</script>

<section class={panel} data-project-group-editor>
  <header class={panelHeader}>
    <div>
      <h2 class={title}>Project groups</h2>
      <p class={muted}>Persisted locally without changing report identity.</p>
    </div>
  </header>
  <div class={stack}>
    <h3>Sources</h3>
    {#if sortedSources.length === 0}
      <p class={muted}>No project sources</p>
    {/if}
    <div class={list}>
      {#each sortedSources as source (source.id)}
        <label class={item}>
          <span
            ><input
              checked={selectedIds.includes(source.id)}
              disabled={disabled || saving}
              onchange={(event) => selectSource(source.id, event.currentTarget.checked)}
              type="checkbox"
            > {sourceLabel(source)}</span
          >
          <span class={muted}>{source.sourcePath} · {source.sessions} sessions</span>
        </label>
      {/each}
    </div>
    <div class={row}>
      <input
        aria-label="Project group name"
        class={field}
        disabled={disabled || saving}
        placeholder="Group name"
        bind:value={draftName}
      >
      <button
        class={button}
        disabled={disabled || saving || !draftName.trim() || selectedSources.length === 0}
        onclick={createOrExtend}
        type="button"
      >
        Group selected
      </button>
    </div>
    <h3>Persisted groups</h3>
    {#if configs.length === 0}
      <p class={muted}>No persisted project groups</p>
    {/if}
    <div class={list}>
      {#each configs as group (group.id)}
        <article class={panel}>
          <div class={row}>
            <input
              aria-label={`Name for ${group.name}`}
              class={field}
              disabled={disabled || saving}
              oninput={(event) => (renames = { ...renames, [group.id]: event.currentTarget.value })}
              value={renames[group.id] ?? group.name}
            >
            <button
              class={button}
              disabled={disabled || saving || (renames[group.id] ?? group.name).trim() === group.name}
              onclick={() => rename(group)}
              type="button"
            >
              Rename
            </button>
            <button class={button} disabled={disabled || saving} onclick={() => deleteGroup(group)} type="button">
              Delete
            </button>
          </div>
          {#each group.sources as selector (selectorLabel(selector))}
            {@const source = matchingSource(selector)}
            <div class={item}>
              <span
                >{source ? sourceLabel(source) : 'Missing source'}
                <span class={muted}> · {source ? source.sourcePath : selectorLabel(selector)}</span></span
              >
              <button
                class={button}
                disabled={disabled || saving}
                onclick={() => removeSelector(group, selector)}
                type="button"
              >
                Remove
              </button>
            </div>
          {/each}
        </article>
      {/each}
    </div>
    <div aria-live="polite" class={muted}>
      {status ?? (disabled ? 'Editing is available from the live web dashboard.' : '')}
    </div>
  </div>
</section>
