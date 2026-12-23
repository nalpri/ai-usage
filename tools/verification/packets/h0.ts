import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { type Check, failed, judgeChallenges, passed, type Rejection, refusalOf } from '../checks';
import { collectInventory, type Inventory } from '../reference/inventory';
import { compareInventories, loadRegisteredInventory } from '../reference/inventory-check';
import { digestReferenceSource, exportReferenceSource } from '../reference/materialize';
import { assertPinnedCommit } from '../reference/pin';
import { definePacket } from './define';

const UNPINNED = ['main', '422c15c5', 'v1.0.0', 'HEAD'] as const;
const REMOVED_SURFACE = 'web.rpc';
const REMOVED_OPERATION = 'quota.announcements';

/** The first use of the reference on a new machine downloads and installs its dependencies. */
const FIRST_BUILD_TIMEOUT_MS = 600_000;

const reconstruction: Check = {
  id: 'H0.clean-reconstruction',
  kind: 'requirement',
  run: async ({ pin, repository, temporaryDirectory, tree }) => {
    const directory = path.join(temporaryDirectory, 'source');
    await exportReferenceSource(pin, repository, directory);
    const { entries, sha256: sourceSha256 } = await digestReferenceSource(directory);
    // Both the fresh export and the cached tree refuse any digest other than the pinned one.
    await tree();
    return passed('reference.reconstructed', {
      commit: pin.commit,
      dependencySha256: pin.dependencySha256,
      files: entries,
      sourceSha256,
      tree: pin.tree,
    });
  },
  timeoutMs: FIRST_BUILD_TIMEOUT_MS,
};

const closedInventory: Check = {
  id: 'H0.closed-inventory',
  kind: 'requirement',
  run: async ({ pin, temporaryDirectory, tree }) => {
    const observed = await collectInventory(await tree(), pin.commit, temporaryDirectory);
    const registered = await loadRegisteredInventory();
    const differences = compareInventories(registered, observed);
    const unmatched = observed.surfaces['web.unmatched']?.count ?? -1;
    const counts = Object.fromEntries(
      Object.entries(observed.surfaces).map(([surface, { count }]) => [surface, count]),
    );
    if (registered.commit !== pin.commit) {
      return failed('inventory.other-reference', { registered: registered.commit });
    }
    if (differences.length > 0) {
      return failed(differences[0]?.code ?? 'inventory.changed-operation', {
        differences: differences.slice(0, 10).map(({ code, identity }) => ({ code, identity })),
      });
    }
    return unmatched === 0
      ? passed('inventory.closed', { counts, sha256: observed.sha256 })
      : failed('inventory.unmatched-routes', { unmatched });
  },
};

const unpinnedReference: Check = {
  id: 'H0.rejects-unpinned-reference',
  kind: 'challenge',
  run: async () =>
    judgeChallenges(
      await Promise.all(
        UNPINNED.map(async (commit) => ({
          expected: { code: 'reference.unpinned' },
          fault: `reference named ${commit}`,
          observed: await refusalOf(async () => assertPinnedCommit(commit)),
        })),
      ),
    ),
};

const alteredSource: Check = {
  id: 'H0.rejects-altered-source',
  kind: 'challenge',
  run: async ({ pin, repository, temporaryDirectory, tree }) => {
    // Without the pinned history every export below is refused for that reason: no verdict, rather than a failure.
    await tree();
    const wrongTree = path.join(temporaryDirectory, 'wrong-tree');
    const wrongDigest = path.join(temporaryDirectory, 'wrong-digest');
    const altered = path.join(temporaryDirectory, 'altered');
    await exportReferenceSource(pin, repository, altered);
    await appendFile(path.join(altered, 'apps/cli/src/quota.ts'), '\n');
    const drifted = await digestReferenceSource(altered);
    return judgeChallenges([
      {
        expected: { code: 'reference.not-a-commit' },
        fault: 'tree object pinned as the commit',
        observed: await refusalOf(() => exportReferenceSource({ ...pin, commit: pin.tree }, repository, wrongTree)),
      },
      {
        expected: { code: 'reference.not-contained' },
        fault: 'older commit pinned, without the change the pin claims',
        observed: await refusalOf(() =>
          exportReferenceSource({ ...pin, commit: pin.planning.main }, repository, wrongTree),
        ),
      },
      {
        expected: { code: 'reference.tree-mismatch' },
        fault: 'commit pinned with another tree',
        observed: await refusalOf(() => exportReferenceSource({ ...pin, tree: '0'.repeat(40) }, repository, wrongTree)),
      },
      {
        expected: { code: 'reference.source-mismatch' },
        fault: 'one byte appended to one source file',
        observed: await refusalOf(() =>
          exportReferenceSource({ ...pin, sourceSha256: drifted.sha256 }, repository, wrongDigest),
        ),
      },
    ]);
  },
};

const withoutOperation = (inventory: Inventory, surface: string, id: string): Inventory => {
  const target = inventory.surfaces[surface];
  if (target === undefined || !target.items.some((entry) => entry.id === id)) {
    throw new Error(`The register holds no ${surface}/${id} to remove.`);
  }
  const items = target.items.filter((entry) => entry.id !== id);
  return { ...inventory, surfaces: { ...inventory.surfaces, [surface]: { ...target, count: items.length, items } } };
};

const relaxedAttribute = (inventory: Inventory): Inventory => {
  const target = inventory.surfaces[REMOVED_SURFACE];
  if (target === undefined) {
    throw new Error(`The register holds no surface ${REMOVED_SURFACE}.`);
  }
  const items = target.items.map((entry) =>
    entry.id === REMOVED_OPERATION ? { ...entry, attributes: { ...entry.attributes, demo: 'synthetic-only' } } : entry,
  );
  return { ...inventory, surfaces: { ...inventory.surfaces, [REMOVED_SURFACE]: { ...target, items } } };
};

const inventoryDrift: Check = {
  id: 'H0.rejects-inventory-drift',
  kind: 'challenge',
  run: async () => {
    const registered = await loadRegisteredInventory();
    const identity = `${REMOVED_SURFACE}/${REMOVED_OPERATION}`;
    const removed = withoutOperation(registered, REMOVED_SURFACE, REMOVED_OPERATION);
    const { [REMOVED_SURFACE]: _omitted, ...otherSurfaces } = registered.surfaces;
    const rejections = (register: Inventory, observed: Inventory): Rejection[] =>
      compareInventories(register, observed).map(({ code, identity: found }) => ({ code, identity: found }));
    return judgeChallenges([
      {
        expected: { code: 'inventory.missing-operation', identity },
        fault: 'operation missing from the register',
        observed: rejections(removed, registered),
      },
      {
        expected: { code: 'inventory.unknown-operation', identity },
        fault: 'registered operation removed from the product',
        observed: rejections(registered, removed),
      },
      {
        expected: { code: 'inventory.changed-operation', identity },
        fault: 'demo policy relaxed on one operation',
        observed: rejections(registered, relaxedAttribute(registered)),
      },
      {
        expected: { code: 'inventory.missing-surface', identity: REMOVED_SURFACE },
        fault: 'whole surface missing from the register',
        observed: rejections({ ...registered, surfaces: otherSurfaces }, registered),
      },
    ]);
  },
};

export const h0 = definePacket(import.meta.path, [
  reconstruction,
  closedInventory,
  unpinnedReference,
  alteredSource,
  inventoryDrift,
]);
