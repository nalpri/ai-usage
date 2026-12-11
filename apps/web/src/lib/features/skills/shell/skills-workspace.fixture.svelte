<script lang="ts">
  import { syntheticManagementOperationEpisode } from '../management/synthetic-fixture.test-helper';
  import { createSkillsPresentationProjection } from '../presentation';
  import { createSkillsShellViewModel } from './model';
  import SkillsWorkspace from './skills-workspace.svelte';
  import type { SkillsShellSlotContext, SkillsSnapshotUpdatePort } from './slot-context';
  import {
    syntheticInventories,
    syntheticKnownPaths,
    syntheticManagedDocument,
    syntheticProjectDocument,
    syntheticSnapshot,
  } from './synthetic-fixture.test-helper';

  let {
    includeEmptyScope = false,
    pathname = '/skills/global/alpha-skill',
  }: {
    includeEmptyScope?: boolean;
    pathname?: string;
  } = $props();

  const wireSnapshot = syntheticSnapshot();
  const knownProjectPaths = $derived(
    includeEmptyScope
      ? [
          ...syntheticKnownPaths,
          {
            label: 'Synthetic empty project',
            path: '/synthetic/empty-project',
            project: 'synthetic-empty-project',
            sessions: 1,
          },
        ]
      : syntheticKnownPaths,
  );

  const view = $derived(
    createSkillsShellViewModel({
      inventories: syntheticInventories,
      knownProjectPaths,
      pathname,
      snapshot: wireSnapshot,
    }),
  );
  const selectedDocument = $derived(
    view.selectionDetail.kind === 'project-skill' ? syntheticProjectDocument : syntheticManagedDocument,
  );
  const presentation = $derived(
    createSkillsPresentationProjection({ observations: undefined, observationsError: undefined, view }),
  );
  const management = syntheticManagementOperationEpisode();
  const snapshotUpdates: SkillsSnapshotUpdatePort = {
    pendingDecision: undefined,
    registerDraft: () => undefined,
    unregisterDraft: () => undefined,
  };
</script>

{#snippet editorSlot(
  _context: SkillsShellSlotContext,
)}
  <section aria-label="Synthetic editor slot">
    <h3>Editable SKILL.md</h3>
    <pre>{_context.document?.content}</pre>
    <span data-p9-slot-contract>{_context.snapshotUpdates.pendingDecision ? 'pending' : 'settled'}</span>
  </section>
{/snippet}
{#snippet healthSlot(
  _context: SkillsShellSlotContext,
)}
  <section aria-label="Synthetic health slot">Health integration · {_context.snapshot.summary.skillCount}</section>
{/snippet}
<SkillsWorkspace
  {editorSlot}
  {healthSlot}
  linkTo={(destination) => destination}
  {management}
  {presentation}
  {selectedDocument}
  snapshot={view.snapshot}
  {snapshotUpdates}
  {view}
/>
