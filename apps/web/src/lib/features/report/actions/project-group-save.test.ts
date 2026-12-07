import { afterEach, describe, expect, test } from 'bun:test';
import type { ProjectGroupConfig } from '@ai-usage/report-core/project-group';
import type { UsageReportWarning } from '@ai-usage/report-core/report-data';
import type { SaveProjectGroupsInput } from '@ai-usage/web-contract/report';
import { MutationObserver, onlineManager, QueryObserver } from '@tanstack/svelte-query';
import { createWebQueryClient } from '../../../query/client';
import { saveProjectGroupsMutationOptions } from '../../../query/options/report';
import {
  reportDestinationKey,
  reportDestinationReadSinceInvalidation,
} from '../../../query/options/report-destination';
import { queryPolicy } from '../../../query/policies';
import { buildProjectGroupReferenceCommand } from '../project-group-control';
import { projectGroupsAfterWarningCleanup, type ReportGroupsRead, saveProjectGroupsAtRevision } from './project';
import { createProjectGroupSave, createProjectWarningCleanup, type ProjectGroupSaveResult } from './project-group-save';

// A test that times out must not leave the process offline for the next one.
afterEach(() => {
  onlineManager.setOnline(true);
});

const groups: readonly ProjectGroupConfig[] = [{ id: 'group-1', name: 'Fixture group', sources: [] }];

/** The refusal of a project group save while another is in flight, from the editor or a cleanup. */
const alreadySaving = { kind: 'busy', message: 'Project groups are already being saved.' } as const;

/** An `onSave` that answers only when the test releases it, in call order. */
const heldSave = () => {
  const settles: { reject: (error: Error) => void; resolve: () => void }[] = [];
  return {
    get calls(): number {
      return settles.length;
    },
    onSave: (_next: readonly ProjectGroupConfig[]): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        settles.push({ reject, resolve });
      }),
    reject: (index: number, error: Error) => settles[index]?.reject(error),
    resolve: (index: number) => settles[index]?.resolve(),
  };
};

describe('createProjectGroupSave', () => {
  test('a second save in the same task is refused as busy without calling onSave again', async () => {
    const held = heldSave();
    const save = createProjectGroupSave({ onSave: held.onSave, queryClient: createWebQueryClient() });
    const first = save.save(groups);
    expect(save.saving).toBe(true);

    expect(await save.save(groups)).toEqual(alreadySaving);
    await Bun.sleep(0);
    expect(held.calls).toBe(1);

    held.resolve(0);
    expect(await first).toEqual({ kind: 'saved' });
    expect(save.saving).toBe(false);
  });

  test('an editor mounted again while an earlier save runs shows it as saving and refuses another', async () => {
    const queryClient = createWebQueryClient();
    const held = heldSave();
    const earlier = createProjectGroupSave({ onSave: held.onSave, queryClient });
    const earlierSave = earlier.save(groups);

    const remounted = createProjectGroupSave({ onSave: held.onSave, queryClient });
    expect(remounted.saving).toBe(true);
    expect(await remounted.save(groups)).toEqual(alreadySaving);
    await Bun.sleep(0);
    expect(held.calls).toBe(1);

    held.resolve(0);
    expect(await earlierSave).toEqual({ kind: 'saved' });
    expect(remounted.saving).toBe(false);
  });

  test('a failed save ends with its message and leaves nothing in flight', async () => {
    const held = heldSave();
    const save = createProjectGroupSave({ onSave: held.onSave, queryClient: createWebQueryClient() });
    const run = save.save(groups);
    await Bun.sleep(0);
    held.reject(0, new Error('engine refused the groups'));
    expect(await run).toEqual({ kind: 'failed', message: 'engine refused the groups' });
    expect(save.saving).toBe(false);
  });

  test('a settled save, successful or failed, leaves the mutation cache once its gcTime has passed', async () => {
    const queryClient = createWebQueryClient();
    const mutationKey = ['web', 'mutation', 'project-group-save'];
    queryClient.setMutationDefaults(mutationKey, { gcTime: 10 });
    const held = heldSave();
    const save = createProjectGroupSave({ onSave: held.onSave, queryClient });

    const saved = save.save(groups);
    await Bun.sleep(0);
    held.resolve(0);
    expect(await saved).toEqual({ kind: 'saved' });
    const failed = save.save(groups);
    await Bun.sleep(0);
    held.reject(1, new Error('engine refused the groups'));
    expect(await failed).toEqual({ kind: 'failed', message: 'engine refused the groups' });

    await Bun.sleep(100);
    expect(queryClient.getMutationCache().findAll({ exact: true, mutationKey })).toHaveLength(0);
  });

  /** Groups the engine's command accepts: a group needs at least one source. */
  const liveGroups = (id: string): readonly ProjectGroupConfig[] => [
    { id, name: 'Fixture group', sources: [{ machineId: 'machine-fixture', project: 'fixture-project' }] },
  ];

  const shownWithStaleSource: readonly ProjectGroupConfig[] = [
    {
      id: 'group-1',
      name: 'Fixture group',
      sources: [
        { machineId: 'machine-fixture', project: 'fixture-project' },
        { machineId: 'machine-fixture', project: 'stale-project' },
      ],
    },
  ];
  const staleSourceWarning: UsageReportWarning = {
    groupId: 'group-1',
    message: 'One selector is stale.',
    reason: 'partial-group',
    selectors: [{ machineId: 'machine-fixture', project: 'stale-project' }],
  };

  /** Waits, a task at a time, until `condition` holds; fails the test if it never does. */
  const until = async (condition: () => boolean): Promise<void> => {
    for (let turn = 0; turn < 100 && !condition(); turn += 1) {
      await Bun.sleep(0);
    }
    if (!condition()) {
      throw new Error('The awaited condition never held.');
    }
  };

  interface DestinationRead {
    readonly revision: string;
  }

  /**
   * As the live report composes the editor's save: `onSave` runs `saveProjectGroupsAtRevision` with
   * the report's revision probe, builds the reference command and runs the report's project group
   * mutation (real options) while the report destination query (real key and policy) is mounted.
   * The mutation's success invalidates the current report aliases, the family of that query, and
   * waits for it to be read again. Each destination read answers at once, unless the test holds it.
   * Each accepted save publishes a new revision, as the engine does before it completes the command.
   * A destination read answers at that publication, or at the revision shown while an open session
   * detail preserves it.
   */
  const liveReport = () => {
    const queryClient = createWebQueryClient();
    queryClient.mount();
    const sent: SaveProjectGroupsInput[] = [];
    const reads: { reject: (error: Error) => void; resolve: (value: DestinationRead) => void }[] = [];
    let hold = false;
    let failNext = false;
    let preserve = false;
    let detailOpen = false;
    let publication = 1;
    let holdCommands = false;
    let failNextCommand = false;
    const heldCommands: (() => void)[] = [];
    // The engine checks no revision: the last command it accepts replaces the list.
    let engineGroupIds: readonly string[] = ['base'];
    const accept = (input: SaveProjectGroupsInput): void => {
      engineGroupIds = input.projectGroups.map((group) => group.id);
      publication += 1;
    };
    const transport = new MutationObserver(
      queryClient,
      saveProjectGroupsMutationOptions(
        {
          saveProjectGroups: (input) => {
            sent.push(input);
            if (failNextCommand) {
              failNextCommand = false;
              return Promise.reject(new Error('The engine refused the project groups.'));
            }
            if (!holdCommands) {
              accept(input);
              return Promise.resolve({ accepted: true });
            }
            return new Promise((resolve) => {
              heldCommands.push(() => {
                accept(input);
                resolve({ accepted: true });
              });
            });
          },
        },
        queryClient,
      ),
    );
    queryClient.setQueryData<DestinationRead>(reportDestinationKey(), { revision: 'revision-1' });
    const answer = (): DestinationRead => ({ revision: preserve ? currentRevision() : `revision-${publication}` });
    const destination = new QueryObserver<DestinationRead>(queryClient, {
      ...queryPolicy('current-alias-swr'),
      queryFn: () =>
        new Promise<DestinationRead>((resolve, reject) => {
          reads.push({ reject, resolve });
          if (failNext) {
            failNext = false;
            reject(new Error('the report could not be read'));
          } else if (!hold) {
            resolve(answer());
          }
        }),
      queryKey: reportDestinationKey(),
    });
    const unsubscribe = destination.subscribe(() => undefined);
    const currentRevision = (): string => destination.getCurrentResult().data?.revision ?? 'revision-1';
    // The component's `newerSessionRevision`: a preserved read answers at a revision the engine has
    // published past.
    const newerSessionRevision = (): boolean => preserve && currentRevision() !== `revision-${publication}`;
    // The report's probe, as the component writes it: older than the publication while a preserved
    // read keeps a revision the engine has published past, not read again while the destination is
    // invalidated.
    const readRevision = (): ReportGroupsRead => {
      if (newerSessionRevision()) {
        return { kind: 'older-than-publication', detailOpen };
      }
      return reportDestinationReadSinceInvalidation(queryClient)
        ? { kind: 'read', revision: currentRevision() }
        : { kind: 'not-read-again' };
    };
    /** The report's `persistProjectGroups`, shared by the editor and the warning cleanup. */
    const persist = async (next: readonly ProjectGroupConfig[], revision = currentRevision()): Promise<void> => {
      await saveProjectGroupsAtRevision(next, revision, readRevision, async (groupsToSend, current) => {
        await transport.mutate(await buildProjectGroupReferenceCommand(groupsToSend, current));
      });
    };
    /** One mounted editor: each call is a new `createProjectGroupSave`, as a remount makes. */
    const editor = () => createProjectGroupSave({ onSave: (next) => persist(next), queryClient });
    /**
     * The report's warning cleanup, through the same save guard as the editor: the shown groups less the
     * warning's selectors, saved at the revision they were read at. The save's success reads the
     * destination again.
     */
    const warningCleanup = createProjectWarningCleanup({
      onSave: async (warning) => {
        const revision = currentRevision();
        await persist(projectGroupsAfterWarningCleanup(shownWithStaleSource, warning), revision);
      },
      queryClient,
    });
    /** A Cleanup press on `warning`, as the report's warnings send it. */
    const cleanupWarning = (warning = staleSourceWarning): Promise<ProjectGroupSaveResult> =>
      warningCleanup.cleanup(warning);
    return {
      cleanupWarning,
      warningCleanup,
      destination,
      get destinationReads(): number {
        return reads.length;
      },
      dispose: () => {
        unsubscribe();
        queryClient.unmount();
        queryClient.clear();
      },
      editor,
      get engineGroupIds(): readonly string[] {
        return engineGroupIds;
      },
      /** The next command the engine receives is refused. */
      failNextCommand: () => {
        failNextCommand = true;
      },
      /** Commands from now on stay unanswered until `releaseCommand`. */
      holdCommands: () => {
        holdCommands = true;
      },
      releaseCommand: (index: number) => {
        holdCommands = false;
        heldCommands[index]?.();
      },
      /** The next destination read fails. */
      failNextRead: () => {
        failNext = true;
      },
      /**
       * Reads keep the shown revision (`true`) or follow the publication (`false`). A session detail
       * keeps it while open; Sessions keeps it after its detail closed, until the new data is applied.
       */
      preserveRevision: (next: boolean, detail: 'closed' | 'open' = 'open') => {
        preserve = next;
        detailOpen = next && detail === 'open';
      },
      /** Destination reads from now on wait for `release`. */
      holdReads: () => {
        hold = true;
      },
      queryClient,
      release: (index: number) => {
        hold = false;
        reads[index]?.resolve(answer());
      },
      sentGroupIds: () => sent.map((input) => input.projectGroups.map((group) => group.id)),
    };
  };

  type LiveReport = ReturnType<typeof liveReport>;

  const notReadAgain = {
    kind: 'failed',
    message: 'Project groups can be saved again once the report has been read again.',
  } as const;

  const olderWithDetailOpen = {
    kind: 'failed',
    message: 'Project groups can be saved once the report shows the new data: close the session detail.',
  } as const;

  const olderUntilApplied = {
    kind: 'failed',
    message: 'Project groups can be saved once the report shows the new data: apply the new session data.',
  } as const;

  /** Save B, from an editor mounted now or from a warning cleanup; each sends `['group-1']`'s id list. */
  const saveB = {
    cleanup: (live: LiveReport) => live.cleanupWarning(),
    editor: (live: LiveReport) => live.editor().save(liveGroups('group-1')),
  } as const;

  interface SequenceRow {
    /** Runs save A and leaves the destination read in the row's state; resolves to what lands it. */
    readonly act: (live: LiveReport) => Promise<() => Promise<void>>;
    /** What happens to the destination read after save A, which `act` runs. */
    readonly name: string;
    /** What B answers while the read has not landed, per path. */
    readonly refused: Record<keyof typeof saveB, ProjectGroupSaveResult>;
  }

  /** Throws unless a save ended saved: the sequence's setup, not what a row asserts. */
  const requireSaved = (result: ProjectGroupSaveResult): void => {
    if (result.kind !== 'saved') {
      throw new Error(`Save A did not end saved: ${JSON.stringify(result)}`);
    }
  };

  const savedA = async (live: LiveReport): Promise<void> => {
    requireSaved(await live.editor().save(liveGroups('group-a')));
  };

  const sequence: readonly SequenceRow[] = [
    {
      act: async (live) => {
        live.holdReads();
        const a = live.editor().save(liveGroups('group-a'));
        await until(() => live.destinationReads === 1);
        return async () => {
          live.release(0);
          requireSaved(await a);
        };
      },
      name: 'its own read again is in flight, so save A still runs',
      refused: { cleanup: alreadySaving, editor: alreadySaving },
    },
    {
      act: async (live) => {
        live.holdReads();
        const a = live.editor().save(liveGroups('group-a'));
        await until(() => live.destinationReads === 1);
        // Another read supersedes it (a navigation, a Retry): Query hands save A's wait over to it.
        live.destination.refetch().catch(() => undefined);
        await until(() => live.destinationReads === 2);
        return async () => {
          live.release(1);
          requireSaved(await a);
        };
      },
      name: 'a read that superseded its own is in flight, and save A waits for it',
      refused: { cleanup: alreadySaving, editor: alreadySaving },
    },
    {
      act: async (live) => {
        live.failNextRead();
        await savedA(live);
        if (live.destination.getCurrentResult().status !== 'error') {
          throw new Error('The read after save A did not fail.');
        }
        return async () => {
          await live.destination.refetch();
        };
      },
      name: 'the read failed; a later read succeeds',
      refused: { cleanup: notReadAgain, editor: notReadAgain },
    },
    {
      act: async (live) => {
        await savedA(live);
        live.holdReads();
        // A new publication: the report invalidates its destination and reads it again.
        live.queryClient.invalidateQueries({ exact: true, queryKey: reportDestinationKey() }).catch(() => undefined);
        await until(() => live.destinationReads === 2);
        return async () => {
          live.release(1);
          await until(() => live.destination.getCurrentResult().fetchStatus === 'idle');
        };
      },
      name: 'the destination was invalidated by a new publication and is in flight',
      refused: { cleanup: notReadAgain, editor: notReadAgain },
    },
    {
      act: async (live) => {
        live.preserveRevision(true);
        await savedA(live);
        if (live.destination.getCurrentResult().data?.revision !== 'revision-1') {
          throw new Error('The read after save A did not keep the preserved revision.');
        }
        return async () => {
          // The detail closes: the report reads its destination at the current publication.
          live.preserveRevision(false);
          await live.destination.refetch();
        };
      },
      name: 'an open session detail kept the read at the revision shown before it',
      refused: { cleanup: olderWithDetailOpen, editor: olderWithDetailOpen },
    },
    {
      act: async (live) => {
        // Sessions keeps the shown revision after its detail closes, until the new session data is
        // applied (the component's `pendingRevisionApply`): preservation outlives the detail.
        live.preserveRevision(true, 'closed');
        await savedA(live);
        if (live.destination.getCurrentResult().data?.revision !== 'revision-1') {
          throw new Error('The read after save A did not keep the preserved revision.');
        }
        return async () => {
          // Apply the new session data: the report reads its destination at the current publication.
          live.preserveRevision(false);
          await live.destination.refetch();
        };
      },
      name: 'the session detail closed but Sessions keeps the revision shown before it until the new data is applied',
      refused: { cleanup: olderUntilApplied, editor: olderUntilApplied },
    },
  ];

  for (const path of ['editor', 'cleanup'] as const) {
    test(`after save A, the read landed: save B from the ${path} is sent, one read per save`, async () => {
      const live = liveReport();
      try {
        await savedA(live);
        expect(live.destinationReads).toBe(1);
        expect(await saveB[path](live)).toEqual({ kind: 'saved' });
        expect(live.sentGroupIds()).toEqual([['group-a'], ['group-1']]);
        expect(live.destinationReads).toBe(2);
      } finally {
        live.dispose();
      }
    });

    for (const row of sequence) {
      test(`after save A, ${row.name}: save B from the ${path} is refused until the read lands`, async () => {
        const live = liveReport();
        try {
          const land = await row.act(live);
          const sentBefore = live.sentGroupIds().length;
          expect(await saveB[path](live)).toEqual(row.refused[path]);
          expect(live.sentGroupIds()).toHaveLength(sentBefore);

          await land();
          expect(await saveB[path](live)).toEqual({ kind: 'saved' });
          expect(live.sentGroupIds().at(-1)).toEqual(['group-1']);
        } finally {
          live.dispose();
        }
      });
    }
  }

  // One project group save at a time on this client, whoever sends it: while a save is unanswered (or
  // its read again has not landed), a second one from the editor or from a warning cleanup is refused
  // with the editor's in-flight sentence and sends nothing; the engine keeps the first save's groups.
  test('while an editor save is unanswered, a warning cleanup is refused and the engine keeps its groups', async () => {
    const live = liveReport();
    try {
      live.holdCommands();
      const a = live.editor().save(liveGroups('group-a'));
      await until(() => live.sentGroupIds().length === 1);
      const b = live.cleanupWarning();
      // A command B sent would stay unanswered too: look at what was sent before awaiting B.
      await Promise.race([b, Bun.sleep(50)]);
      expect(live.sentGroupIds()).toEqual([['group-a']]);
      expect(await b).toEqual(alreadySaving);
      live.releaseCommand(0);
      requireSaved(await a);
      expect(live.engineGroupIds).toEqual(['group-a']);
    } finally {
      live.dispose();
    }
  });

  test('a warning cleanup refused while an editor save is unanswered leaves the status empty once that save has landed', async () => {
    const live = liveReport();
    try {
      live.holdCommands();
      const a = live.editor().save(liveGroups('group-a'));
      await until(() => live.sentGroupIds().length === 1);
      expect(await live.cleanupWarning()).toEqual(alreadySaving);
      expect(live.warningCleanup.error).toBe(alreadySaving.message);
      live.releaseCommand(0);
      requireSaved(await a);
      // No save is in flight any more, so the status no longer says one is.
      expect(live.warningCleanup.error).toBeUndefined();
      // A later save from the editor does not bring the old refusal back.
      live.holdCommands();
      const c = live.editor().save(liveGroups('group-c'));
      await until(() => live.sentGroupIds().length === 2);
      expect(live.warningCleanup.error).toBeUndefined();
      live.releaseCommand(1);
      requireSaved(await c);
    } finally {
      live.dispose();
    }
  });

  test('while a warning cleanup is unanswered, an editor save is refused and the engine keeps its groups', async () => {
    const live = liveReport();
    try {
      live.holdCommands();
      const a = live.cleanupWarning();
      await until(() => live.sentGroupIds().length === 1);
      const b = live.editor().save(liveGroups('group-b'));
      await Promise.race([b, Bun.sleep(50)]);
      expect(live.sentGroupIds()).toEqual([['group-1']]);
      expect(await b).toEqual(alreadySaving);
      live.releaseCommand(0);
      requireSaved(await a);
      expect(live.engineGroupIds).toEqual(['group-1']);
    } finally {
      live.dispose();
    }
  });

  test('while a warning cleanup is unanswered, a cleanup of another warning is refused in the cleanup status', async () => {
    const live = liveReport();
    try {
      live.holdCommands();
      const a = live.cleanupWarning();
      await until(() => live.sentGroupIds().length === 1);
      expect(live.warningCleanup.cleaningGroupId).toBe('group-1');
      const b = live.cleanupWarning({ ...staleSourceWarning, groupId: 'group-2' });
      await Promise.race([b, Bun.sleep(50)]);
      expect(live.sentGroupIds()).toEqual([['group-1']]);
      expect(await b).toEqual(alreadySaving);
      // The refusal is the cleanup's status; the label stays on the cleanup that is still pending.
      expect(live.warningCleanup.error).toBe(alreadySaving.message);
      expect(live.warningCleanup.cleaningGroupId).toBe('group-1');
      live.releaseCommand(0);
      requireSaved(await a);
      expect(live.warningCleanup.cleaningGroupId).toBeUndefined();
      // A busy refusal lasts only while a save is in flight: once A has landed, none is.
      expect(live.warningCleanup.error).toBeUndefined();
      expect(live.engineGroupIds).toEqual(['group-1']);
    } finally {
      live.dispose();
    }
  });

  test('a warning cleanup stays pending until the read its success triggers has landed', async () => {
    const live = liveReport();
    try {
      live.holdReads();
      const a = live.cleanupWarning();
      await until(() => live.destinationReads === 1);
      // Answered, but its read again is in flight: the cleanup is still the pending save.
      expect(live.sentGroupIds()).toEqual([['group-1']]);
      expect(await live.editor().save(liveGroups('group-b'))).toEqual(alreadySaving);
      expect(live.sentGroupIds()).toHaveLength(1);
      live.release(0);
      requireSaved(await a);
      expect(await live.editor().save(liveGroups('group-b'))).toEqual({ kind: 'saved' });
      expect(live.sentGroupIds()).toEqual([['group-1'], ['group-b']]);
    } finally {
      live.dispose();
    }
  });

  for (const [first, second] of [
    ['editor', 'cleanup'],
    ['cleanup', 'editor'],
  ] as const) {
    test(`a failed ${first} save releases the guard: the ${second} save is sent`, async () => {
      const live = liveReport();
      try {
        live.failNextCommand();
        const a = first === 'editor' ? live.editor().save(liveGroups('group-a')) : live.cleanupWarning();
        expect(await a).toEqual({ kind: 'failed', message: 'The engine refused the project groups.' });
        expect(await saveB[second](live)).toEqual({ kind: 'saved' });
        expect(live.sentGroupIds()).toHaveLength(2);
        expect(live.engineGroupIds).toEqual(['group-1']);
      } finally {
        live.dispose();
      }
    });
  }

  test('a save from the live report settles and reads the destination again while the browser reports itself offline', async () => {
    const live = liveReport();
    onlineManager.setOnline(false);
    try {
      const save = live.editor();
      expect(await save.save(liveGroups('group-1'))).toEqual({ kind: 'saved' });
      expect(live.sentGroupIds()).toEqual([['group-1']]);
      expect(save.saving).toBe(false);
      expect(live.destinationReads).toBe(1);
      expect(live.queryClient.getQueryState(reportDestinationKey())?.isInvalidated).toBe(false);
    } finally {
      live.dispose();
    }
  });

  test('a warning cleanup from the live report settles and reads the destination again while offline', async () => {
    const live = liveReport();
    onlineManager.setOnline(false);
    try {
      expect(await live.cleanupWarning()).toEqual({ kind: 'saved' });
      expect(live.sentGroupIds()).toEqual([['group-1']]);
      expect(live.destinationReads).toBe(1);
      expect(live.queryClient.getQueryState(reportDestinationKey())?.isInvalidated).toBe(false);
    } finally {
      live.dispose();
    }
  });
});
