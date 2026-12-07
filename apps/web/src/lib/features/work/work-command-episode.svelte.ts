import { MutationObserver, type QueryClient } from '@tanstack/svelte-query';

/** The Work forms that send commands, one mutation key each: `['web', 'mutation', <name>]`. */
export type WorkCommandMutationName =
  | 'work-combine-suggestions'
  | 'work-jira-intake'
  | 'work-thread-follow-restore'
  | 'work-thread-intake'
  | 'work-thread-task-command';

/** What a run answers: `busy` when this form's earlier command is still pending, so nothing was sent. */
export type WorkCommandRun<Result> = { readonly kind: 'busy' } | { readonly kind: 'settled'; readonly result: Result };

export interface WorkCommandEpisode<Variables, Result> {
  /** True while this form's command, and the reads its `mutationFn` awaits after it, are pending. */
  readonly pending: boolean;
  /** Sends `variables` unless a command of this form is pending; a thrown answer rejects with the same error. */
  readonly run: (variables: Variables) => Promise<WorkCommandRun<Result>>;
}

/**
 * One command at a time per mounted Work form (ADR 0076: commands are Query mutations).
 *
 * The command, its ID included, is the mutation's variables, so a caller that keeps it after a
 * thrown answer re-sends the same object and the store never applies it twice. `mutationFn` awaits
 * whatever reads the command's success triggers, so `pending` covers them too.
 *
 * The guard is the form's own observer, not a client-wide key: another task's pane keeps its own
 * episode, and the store refuses a stale `expectedRevision` on its own. The guard reads the
 * observer's `getCurrentResult()` so that it does not depend on how observer updates reach
 * listeners (query-core calls them synchronously, svelte-query's `useMutation` one task late):
 * the old busy flags refused a second submit in the same task. The client is an option, not a
 * context lookup, so the unit tests can call this outside a component.
 */
export const createWorkCommandEpisode = <Variables, Result>(options: {
  readonly mutationFn: (variables: Variables) => Promise<Result>;
  readonly name: WorkCommandMutationName;
  readonly queryClient: QueryClient;
}): WorkCommandEpisode<Variables, Result> => {
  const observer = new MutationObserver<Result, Error, Variables>(options.queryClient, {
    mutationFn: (variables) => options.mutationFn(variables),
    mutationKey: ['web', 'mutation', options.name],
    retry: false,
  });
  /** The observer's last result, as a rune so the form re-renders when a command starts and ends. */
  let observed = $state.raw(observer.getCurrentResult());

  return {
    get pending(): boolean {
      return observed.isPending;
    },
    async run(variables: Variables): Promise<WorkCommandRun<Result>> {
      if (observer.getCurrentResult().isPending) {
        return { kind: 'busy' };
      }
      const unsubscribe = observer.subscribe((result) => {
        observed = result;
      });
      try {
        const settled = observer.mutate(variables);
        // The mutation turned pending inside `mutate`; read it from the observer itself, so the
        // mirror does not depend on how observer updates reach listeners.
        observed = observer.getCurrentResult();
        return { kind: 'settled', result: await settled };
      } finally {
        unsubscribe();
        observed = observer.getCurrentResult();
      }
    },
  };
};
