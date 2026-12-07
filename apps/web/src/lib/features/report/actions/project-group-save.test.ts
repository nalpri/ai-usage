import { describe, expect, test } from 'bun:test';
import type { ProjectGroupConfig } from '@ai-usage/report-core/project-group';
import type { SaveProjectGroupsInput } from '@ai-usage/web-contract/report';
import { MutationObserver, onlineManager } from '@tanstack/svelte-query';
import { createWebQueryClient } from '../../../query/client';
import { saveProjectGroupsMutationOptions } from '../../../query/options/report';
import { createProjectGroupSave } from './project-group-save';

const groups: readonly ProjectGroupConfig[] = [{ id: 'group-1', name: 'Fixture group', sources: [] }];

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

    expect(await save.save(groups)).toEqual({ kind: 'busy' });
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
    expect(await remounted.save(groups)).toEqual({ kind: 'busy' });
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
    const mutationKey = ['web', 'mutation', 'project-group-editor'];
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

  test('a save reaches the transport and settles while the browser reports itself offline', async () => {
    // As the live report composes it: the editor's save runs the report's project group mutation.
    const queryClient = createWebQueryClient();
    const sent: SaveProjectGroupsInput[] = [];
    const transport = new MutationObserver(
      queryClient,
      saveProjectGroupsMutationOptions(
        {
          saveProjectGroups: (input) => {
            sent.push(input);
            return Promise.resolve({ accepted: true });
          },
        },
        queryClient,
      ),
    );
    const command: SaveProjectGroupsInput = {
      command: 'replace-project-groups-by-reference',
      projectGroups: [],
      revision: 'revision-1',
    };
    const save = createProjectGroupSave({
      onSave: async () => {
        await transport.mutate(command);
      },
      queryClient,
    });
    onlineManager.setOnline(false);
    try {
      const run = save.save(groups);
      await Bun.sleep(0);
      expect(sent).toEqual([command]);
      expect(await run).toEqual({ kind: 'saved' });
      expect(save.saving).toBe(false);
    } finally {
      onlineManager.setOnline(true);
    }
  });
});
