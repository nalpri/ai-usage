import type { ProjectGroupConfig } from '@ai-usage/report-core/project-group';
import type { UsageReportWarning } from '@ai-usage/report-core/report-data';
import { MutationObserver, type QueryClient } from '@tanstack/svelte-query';
import { createSubscriber } from 'svelte/reactivity';

const PROJECT_GROUP_SAVE_KEY = ['web', 'mutation', 'project-group-save'] as const;

export type ProjectGroupSaveResult =
  | { readonly kind: 'busy'; readonly message: string }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'saved' };

/**
 * A project group save, as a Query mutation of `queryClient` (ADR 0076): the one guard every sender
 * goes through, the editor and the report's warning cleanup alike.
 *
 * At most one project group save is pending on the client, whoever sends it. Whether one is in flight
 * is the mutation key's state, not one sender's: `saving` and the busy refusal both count the key's
 * pending mutations in the cache, synchronously, and a save that passes the check is pending in the
 * same turn. A save stays pending until `onSave` settles, which for the live report includes the read
 * its success triggers. A second save, from an editor mounted again or from a cleanup, is therefore
 * refused and sends nothing, so it cannot overwrite the first with groups read before it.
 */
export const createProjectGroupSave = <Input = readonly ProjectGroupConfig[]>(options: {
  readonly onSave: (input: Input) => Promise<void>;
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
    async save(input: Input): Promise<ProjectGroupSaveResult> {
      if (inFlight()) {
        return { kind: 'busy', message: 'Project groups are already being saved.' };
      }
      const observer = new MutationObserver(options.queryClient, {
        mutationFn: options.onSave,
        mutationKey: [...PROJECT_GROUP_SAVE_KEY],
        retry: false,
      });
      try {
        await observer.mutate(input);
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

/**
 * The report's project warning cleanup: a project group save sent through the one guard above, with the
 * state the report's warnings show. `cleaningGroupId` names the warning whose cleanup is pending, for
 * its "Cleaning…" label; `error` is the refusal or failure of the last cleanup asked, for its status.
 * A busy refusal says a save is in flight, so it lasts only while one is: it clears once no project
 * group save is pending any more, whoever sent the save it waited for. Both are reactive inside a
 * component.
 */
export const createProjectWarningCleanup = (options: {
  readonly onSave: (warning: UsageReportWarning) => Promise<void>;
  readonly queryClient: QueryClient;
}) => {
  const guard = createProjectGroupSave<UsageReportWarning>(options);
  let cleaning: UsageReportWarning | undefined;
  let error: string | undefined;
  let asked = 0;
  let changed = (): void => undefined;
  const track = createSubscriber((update) => {
    changed = update;
    return () => {
      changed = () => undefined;
    };
  });
  /** Clears the busy refusal of cleanup `ask` once no save is pending, unless a later cleanup was asked. */
  const clearWhenNoneInFlight = (ask: number): void => {
    const clear = (): boolean => {
      if (guard.saving) {
        return false;
      }
      if (asked === ask) {
        error = undefined;
        changed();
      }
      return true;
    };
    if (clear()) {
      return;
    }
    const unsubscribe = options.queryClient.getMutationCache().subscribe(() => {
      if (asked !== ask || clear()) {
        unsubscribe();
      }
    });
  };

  return {
    get cleaningGroupId(): string | undefined {
      track();
      return cleaning?.groupId;
    },
    get error(): string | undefined {
      track();
      return error;
    },
    /**
     * Every cleanup asked goes to the guard, so one asked while any project group save is pending is
     * refused with its sentence in `error`, never dropped without a word; the label stays on the
     * cleanup that is still pending.
     */
    async cleanup(warning: UsageReportWarning): Promise<ProjectGroupSaveResult> {
      const labelled = cleaning === undefined;
      if (labelled) {
        cleaning = warning;
      }
      asked += 1;
      const ask = asked;
      error = undefined;
      changed();
      try {
        const result = await guard.save(warning);
        error = result.kind === 'saved' ? undefined : result.message;
        if (result.kind === 'busy') {
          clearWhenNoneInFlight(ask);
        }
        return result;
      } finally {
        if (labelled) {
          cleaning = undefined;
        }
        changed();
      }
    },
  };
};
