import path from 'node:path';
import { VerificationRefusal } from '../refusal';
import type { ProductTree } from '../sandbox/namespace';

/** One place of an implementation's own source and what it says instead. */
export interface Alteration {
  readonly file: string;
  readonly from: string;
  readonly to: string;
}

/** The text with one place altered. An alteration that no longer applies must be seen, not silently skipped. */
export const alterOnce = (text: string, from: string, to: string): string => {
  const occurrences = text.split(from).length - 1;
  if (occurrences !== 1 || from === to) {
    throw new VerificationRefusal('fault.not-applicable', `The altered text occurs ${occurrences} times.`);
  }
  return text.replace(from, () => to);
};

/** Where an implementation can be killed: a line put into its source, or a point it was built with. */
export type Interruption = Alteration | 'built-in';

export const withInterruption = async (tree: ProductTree, interruption: Interruption): Promise<ProductTree> =>
  interruption === 'built-in' ? tree : withAlteration(tree, interruption);

/** The product with one more place altered, whatever was altered before. The shared tree stays as it is. */
export const withAlteration = async (tree: ProductTree, { file, from, to }: Alteration): Promise<ProductTree> => {
  const text = tree.replacements?.[file] ?? (await Bun.file(path.join(tree.directory, file)).text());
  return { ...tree, replacements: { ...tree.replacements, [file]: alterOnce(text, from, to) } };
};
