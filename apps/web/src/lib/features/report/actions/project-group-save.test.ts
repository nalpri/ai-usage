import { afterEach, describe, expect, test } from 'bun:test';
import type { ProjectGroupConfig } from '@ai-usage/report-core/project-group';
import type { UsageReportWarning } from '@ai-usage/report-core/report-data';
import type { SaveProjectGroupsInput } from '@ai-usage/web-contract/report';
import { ORPCError } from '@orpc/client';
import { MutationObserver, onlineManager, QueryObserver } from '@tanstack/svelte-query';
import { createWebQueryClient } from '../../../query/client';
import { saveProjectGroupsMutationOptions } from '../../../query/options/report';
import { reportDestinationKey } from '../../../query/options/report-destination';
import { queryPolicy } from '../../../query/policies';
import { buildProjectGroupReferenceCommand } from '../project-group-control';
import { createEditorProjectGroupPersist, projectGroupsAfterWarningCleanup } from './project';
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

  /** What the web answers when the engine refuses groups that changed after they were read (ADR 0116). */
  const STALE_SENTENCE = 'Project groups changed since this report was read. Save again once it shows the new data.';
  const staleRefusal = () =>
    new ORPCError('Conflict', { data: { reason: 'project-groups-stale' }, defined: true, message: STALE_SENTENCE });

  /**
   * As the live report composes the editor's save: `onSave` builds the reference command at the revision
   * its groups were read at and runs the report's project group mutation (real options) while the report
   * destination query (real key and policy) is mounted. The mutation's success, and the engine's stale
   * refusal, invalidate the current report aliases, the family of that query, and wait for it to be read
   * again. Each destination read answers at once, unless the test holds it.
   *
   * The engine double applies the engine's rule: it replaces the groups only while they equal those of
   * the revision the command names, and otherwise refuses with the stale conflict, writing nothing. Each
   * accepted save publishes a new revision, as the engine does before it completes the command. A
   * destination read answers at the current publication, or at the revision shown while an open session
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
    let holdCommands = false;
    let failNextCommand = false;
    const heldCommands: (() => void)[] = [];
    let engineGroupIds: readonly string[] = ['base'];
    let publication = 1;
    const publishedGroupIds = new Map<string, readonly string[]>([['revision-1', engineGroupIds]]);
    const publish = (groupIds: readonly string[]): void => {
      engineGroupIds = groupIds;
      publication += 1;
      publishedGroupIds.set(`revision-${publication}`, groupIds);
    };
    /** The engine's rule, decided when the command is applied: the groups read must still be the current ones. */
    const apply = (input: SaveProjectGroupsInput): Promise<{ accepted: true }> => {
      if (publishedGroupIds.get(input.revision)?.join('\n') !== engineGroupIds.join('\n')) {
        return Promise.reject(staleRefusal());
      }
      publish(input.projectGroups.map((group) => group.id));
      return Promise.resolve({ accepted: true });
    };
    const transport = new MutationObserver(
      queryClient,
      saveProjectGroupsMutationOptions(
        {
          saveProjectGroups: (input) => {
            sent.push(input);
            if (failNextCommand) {
              failNextCommand = false;
              return Promise.reject(new Error('The engine could not be reached.'));
            }
            if (!holdCommands) {
              return apply(input);
            }
            return new Promise((resolve, reject) => {
              heldCommands.push(() => {
                apply(input).then(resolve, reject);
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
    /** The report's `persistProjectGroups`, shared by the editor and the warning cleanup. */
    const persist = async (next: readonly ProjectGroupConfig[], revision: string): Promise<void> => {
      await transport.mutate(await buildProjectGroupReferenceCommand(next, revision));
    };
    /** The editor's save, as the report composes it once for every editor it mounts. */
    const editorPersist = createEditorProjectGroupPersist(persist);
    /** One mounted editor: each call is a new `createProjectGroupSave`, as a remount makes. */
    const editor = () =>
      createProjectGroupSave({ onSave: (next) => editorPersist(next, currentRevision()), queryClient });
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
      /** The next command fails before the engine decides anything. */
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
       * A publication that writes no project group, as a collection cycle makes: the report hears of it
       * and reads its destination again (at the preserved revision while a detail is open).
       */
      publishWithoutGroupChange: async () => {
        publish(engineGroupIds);
        await queryClient.invalidateQueries({ exact: true, queryKey: reportDestinationKey() });
      },
      /** Another tab, a cleanup elsewhere or a config edit replaces the groups; this report has not heard yet. */
      replaceGroupsElsewhere: (groupIds: readonly string[]) => {
        publish(groupIds);
      },
      /**
       * Reads keep the shown revision (`true`) or follow the publication (`false`). A session detail
       * keeps it while open; Sessions keeps it after its detail closed, until the new data is applied.
       */
      preserveRevision: (next: boolean) => {
        preserve = next;
      },
      get publication(): string {
        return `revision-${publication}`;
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

  const refusedAsStale = { kind: 'failed', message: STALE_SENTENCE } as const;

  /** Save B, from an editor mounted now or from a warning cleanup; each sends `['group-1']`'s id list. */
  const saveB = {
    cleanup: (live: LiveReport) => live.cleanupWarning(),
    editor: (live: LiveReport) => live.editor().save(liveGroups('group-1')),
  } as const;

  interface SequenceRow {
    /** Runs save A and leaves the report in the row's state; resolves to what brings it the current groups. */
    readonly act: (live: LiveReport) => Promise<() => Promise<void>>;
    /** What happens after save A, which `act` runs. */
    readonly name: string;
    /**
     * Who refuses save B, per sender: the client's one-save-at-a-time guard, which sends nothing with
     * the busy sentence; the editor's base guard, which sends nothing with the stale sentence while the
     * view still shows the revision save A was built on (the editor shows A's groups, which that
     * revision does not hold); or the engine, which receives B, writes nothing and refuses it as stale.
     */
    readonly refusedBy: Readonly<Record<keyof typeof saveB, 'busy guard' | 'editor base' | 'engine'>>;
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
      refusedBy: { cleanup: 'busy guard', editor: 'busy guard' },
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
      refusedBy: { cleanup: 'busy guard', editor: 'busy guard' },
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
      name: 'the read failed, so the report still shows the groups read before A',
      refusedBy: { cleanup: 'engine', editor: 'editor base' },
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
      refusedBy: { cleanup: 'engine', editor: 'editor base' },
    },
    {
      act: async (live) => {
        // Sessions keeps the shown revision after its detail closes, until the new session data is
        // applied (the component's `pendingRevisionApply`): preservation outlives the detail.
        live.preserveRevision(true);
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
      refusedBy: { cleanup: 'engine', editor: 'editor base' },
    },
    {
      act: async (live) => {
        await savedA(live);
        live.replaceGroupsElsewhere(['group-elsewhere']);
        // The refusal reads the destination again, which brings the groups written elsewhere.
        return async () => undefined;
      },
      name: 'another writer replaced the groups before the report heard of it',
      refusedBy: { cleanup: 'engine', editor: 'engine' },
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

    test(`with a session detail open, a publication that wrote no group: save B from the ${path} is accepted`, async () => {
      const live = liveReport();
      try {
        live.preserveRevision(true);
        await live.publishWithoutGroupChange();
        expect(live.destination.getCurrentResult().data?.revision).toBe('revision-1');
        expect(live.publication).toBe('revision-2');
        expect(await saveB[path](live)).toEqual({ kind: 'saved' });
        expect(live.engineGroupIds).toEqual(['group-1']);
      } finally {
        live.dispose();
      }
    });

    for (const row of sequence) {
      test(`after save A, ${row.name}: save B from the ${path} is refused by the ${row.refusedBy[path]} until the report reads the current groups`, async () => {
        const live = liveReport();
        try {
          const land = await row.act(live);
          const sentBefore = live.sentGroupIds().length;
          const readsBefore = live.destinationReads;
          const groupsBefore = live.engineGroupIds;
          if (row.refusedBy[path] === 'busy guard') {
            expect(await saveB[path](live)).toEqual(alreadySaving);
            expect(live.sentGroupIds()).toHaveLength(sentBefore);
          } else if (row.refusedBy[path] === 'editor base') {
            expect(await saveB[path](live)).toEqual(refusedAsStale);
            // Nothing sent, nothing written.
            expect(live.sentGroupIds()).toHaveLength(sentBefore);
            expect(live.engineGroupIds).toBe(groupsBefore);
          } else {
            expect(await saveB[path](live)).toEqual(refusedAsStale);
            // Sent, refused, nothing written; the refusal asked the report again.
            expect(live.sentGroupIds()).toHaveLength(sentBefore + 1);
            expect(live.engineGroupIds).toBe(groupsBefore);
            expect(live.destinationReads).toBe(readsBefore + 1);
          }

          await land();
          expect(await saveB[path](live)).toEqual({ kind: 'saved' });
          expect(live.sentGroupIds().at(-1)).toEqual(['group-1']);
          expect(live.engineGroupIds).toEqual(['group-1']);
        } finally {
          live.dispose();
        }
      });
    }
  }

  // After its own accepted save the editor shows the groups it wrote, which no revision the view has
  // read holds. With a detail open the view keeps the older revision, whose groups another writer can put
  // back: a save from the editor's groups at that revision would then pass the engine's comparison and
  // undo that writer's change (ADR 0116, decision 6).
  test('with a session detail open, after its own accepted save and another writer putting the groups back, an editor save is refused and the engine keeps them', async () => {
    const live = liveReport();
    try {
      live.preserveRevision(true);
      await savedA(live);
      expect(live.destination.getCurrentResult().data?.revision).toBe('revision-1');
      live.replaceGroupsElsewhere(['base']);
      const sentBefore = live.sentGroupIds().length;
      // The editor's groups are those save A wrote, plus a new group.
      expect(await live.editor().save([...liveGroups('group-a'), ...liveGroups('group-x')])).toEqual(refusedAsStale);
      expect(live.sentGroupIds()).toHaveLength(sentBefore);
      expect(live.engineGroupIds).toEqual(['base']);

      // The detail closes: the view reads the current groups, and a save from them is accepted.
      live.preserveRevision(false);
      await live.destination.refetch();
      expect(await saveB.editor(live)).toEqual({ kind: 'saved' });
      expect(live.engineGroupIds).toEqual(['group-1']);
    } finally {
      live.dispose();
    }
  });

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
        expect(await a).toEqual({ kind: 'failed', message: 'The engine could not be reached.' });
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
