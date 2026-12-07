import type { ProjectGroupConfig } from '@ai-usage/report-core/project-group';
import { MutationObserver, type QueryClient } from '@tanstack/svelte-query';
import { createSubscriber } from 'svelte/reactivity';

const PROJECT_GROUP_SAVE_KEY = ['web', 'mutation', 'project-group-editor'] as const;

export type ProjectGroupSaveResult =
  | { readonly kind: 'busy' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'saved' };

/**
 * The project group editor's save, as a Query mutation of `queryClient` (ADR 0076).
 *
 * Whether a save is in flight is the mutation key's state, not one editor's: `saving` and the busy
 * refusal both count the key's pending mutations in the cache, synchronously. An editor mounted
 * again while an earlier save still runs therefore shows it as saving and refuses another save,
 * so a second save cannot overwrite the first with the groups read before it.
 */
export const createProjectGroupSave = (options: {
  readonly onSave: (groups: readonly ProjectGroupConfig[]) => Promise<void>;
  readonly queryClient: QueryClient;
}) => {
  const inFlight = (): boolean =>
    options.queryClient.isMutating({ exact: true, mutationKey: [...PROJECT_GROUP_SAVE_KEY] }) > 0;
  const track = createSubscriber((update) => options.queryClient.getMutationCache().subscribe(update));

  return {
    /** Reactive inside a component: the mutation cache tells it when a save starts or ends. */
    get saving(): boolean {
      track();
      return inFlight();
    },
    async save(groups: readonly ProjectGroupConfig[]): Promise<ProjectGroupSaveResult> {
      if (inFlight()) {
        return { kind: 'busy' };
      }
      const observer = new MutationObserver(options.queryClient, {
        mutationFn: options.onSave,
        mutationKey: [...PROJECT_GROUP_SAVE_KEY],
        // The engine is on loopback: the browser's online state says nothing about whether it answers.
        networkMode: 'always',
        retry: false,
      });
      try {
        await observer.mutate(groups);
        return { kind: 'saved' };
      } catch (error) {
        return {
          kind: 'failed',
          message: error instanceof Error ? error.message : 'Project groups could not be saved.',
        };
      } finally {
        // `mutate` attached the observer to the mutation, which holds it out of garbage collection;
        // detaching it once the save has settled lets the cache drop the mutation after its gcTime.
        observer.reset();
      }
    },
  };
};
