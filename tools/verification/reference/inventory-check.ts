import path from 'node:path';
import { readRecordFile } from '../decode';
import { canonicalJson } from '../digest';
import { VerificationRefusal } from '../refusal';
import { type Inventory, type InventoryItem, InventoryRecord, sealInventory } from './inventory';

export const REGISTERED_INVENTORY_PATH = path.join(import.meta.dir, 'inventory.json');

export type InventoryDifferenceCode =
  | 'inventory.changed-operation'
  | 'inventory.missing-operation'
  | 'inventory.missing-surface'
  | 'inventory.unknown-operation'
  | 'inventory.unknown-surface';

export interface InventoryDifference {
  readonly code: InventoryDifferenceCode;
  /** `<surface>/<id>`, or the surface alone. */
  readonly identity: string;
  readonly observed?: InventoryItem['attributes'];
  readonly registered?: InventoryItem['attributes'];
}

const itemsById = (inventory: Inventory, surface: string): Map<string, InventoryItem> =>
  new Map((inventory.surfaces[surface]?.items ?? []).map((entry) => [entry.id, entry]));

const surfaceDifferences = (surface: string, registered: Inventory, observed: Inventory): InventoryDifference[] => {
  const registeredItems = itemsById(registered, surface);
  const observedItems = itemsById(observed, surface);
  const differences: InventoryDifference[] = [];
  for (const [id, { attributes }] of observedItems) {
    const known = registeredItems.get(id);
    if (known === undefined) {
      differences.push({ code: 'inventory.missing-operation', identity: `${surface}/${id}`, observed: attributes });
    } else if (canonicalJson(known.attributes) !== canonicalJson(attributes)) {
      differences.push({
        code: 'inventory.changed-operation',
        identity: `${surface}/${id}`,
        observed: attributes,
        registered: known.attributes,
      });
    }
  }
  for (const [id, { attributes }] of registeredItems) {
    if (!observedItems.has(id)) {
      differences.push({ code: 'inventory.unknown-operation', identity: `${surface}/${id}`, registered: attributes });
    }
  }
  return differences;
};

/**
 * What the register lacks (`missing-*`: the product exposes it, no register entry covers it) and what it
 * claims without support (`unknown-*`: registered, absent from the product).
 */
export const compareInventories = (registered: Inventory, observed: Inventory): InventoryDifference[] => {
  const surfaces = [...new Set([...Object.keys(registered.surfaces), ...Object.keys(observed.surfaces)])].sort();
  return surfaces.flatMap((surface) => {
    if (registered.surfaces[surface] === undefined) {
      return [{ code: 'inventory.missing-surface' as const, identity: surface }];
    }
    if (observed.surfaces[surface] === undefined) {
      return [{ code: 'inventory.unknown-surface' as const, identity: surface }];
    }
    return surfaceDifferences(surface, registered, observed);
  });
};

/** Read the register and compute its counts and digests again: a hand-edited or doubled entry is refused. */
export const loadRegisteredInventory = async (filePath: string = REGISTERED_INVENTORY_PATH): Promise<Inventory> => {
  const code = 'inventory.invalid-register';
  const registered = await readRecordFile(InventoryRecord, filePath, code, 'The registered inventory');
  const items = Object.entries(registered.surfaces).map(([surface, declared]) => [surface, declared.items] as const);
  if (canonicalJson(sealInventory(registered.commit, Object.fromEntries(items))) !== canonicalJson(registered)) {
    throw new VerificationRefusal(code, 'The registered inventory does not match its own counts and digests.');
  }
  return registered;
};

export const assertInventoryRegistered = (registered: Inventory, observed: Inventory): void => {
  if (registered.commit !== observed.commit) {
    throw new VerificationRefusal(
      'inventory.other-reference',
      `The register describes ${registered.commit}, not the pinned ${observed.commit}.`,
    );
  }
  const [first, ...others] = compareInventories(registered, observed);
  if (first !== undefined) {
    const more = others.length === 0 ? '' : ` and ${others.length} more`;
    throw new VerificationRefusal(first.code, `The register and the reference disagree on ${first.identity}${more}.`);
  }
};
