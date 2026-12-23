import path from 'node:path';
import type { JsonValue } from '../digest';
import { VerificationRefusal } from '../refusal';
import { INNER } from '../sandbox/environment';
import type { ProductTree } from '../sandbox/namespace';
import type { ProductAction } from './action';
import type { Adapter } from './adapter';

/** One deliberate fault of the implementation under test. Nothing else about it changes. */
export type Fault =
  /** Its source says something else at one place. The engine, the command line and both seams run their source. */
  | { readonly file: string; readonly from: string; readonly kind: 'source'; readonly to: string }
  /** It gives another answer to one action. */
  | { readonly action: string; readonly change: (answer: JsonValue) => JsonValue; readonly kind: 'answer' }
  /** It does something else than what one action asks. */
  | {
      readonly action: string;
      readonly change: (asked: ProductAction, answers: ReadonlyMap<string, JsonValue>) => ProductAction;
      readonly kind: 'confusion';
    }
  /** It does something more, once one action has its answer. The program finds the home directory in `HOME`. */
  | { readonly action: string; readonly kind: 'excess'; readonly program: string };

const EXCESS_TIMEOUT_MS = 10_000;

/** The text with one place altered. A fault that no longer applies must be seen, not silently skipped. */
export const alterOnce = (text: string, from: string, to: string): string => {
  const occurrences = text.split(from).length - 1;
  if (occurrences !== 1 || from === to) {
    throw new VerificationRefusal('fault.not-applicable', `The altered text occurs ${occurrences} times.`);
  }
  return text.replace(from, () => to);
};

const altered = async (tree: ProductTree, fault: Fault): Promise<ProductTree> => {
  if (fault.kind !== 'source') {
    return tree;
  }
  const text = await Bun.file(path.join(tree.directory, fault.file)).text();
  return { ...tree, replacements: { ...tree.replacements, [fault.file]: alterOnce(text, fault.from, fault.to) } };
};

const misbehaving = (adapter: Adapter, fault: Fault): Adapter => {
  const answers = new Map<string, JsonValue>();
  return {
    ...adapter,
    perform: async (sandbox, asked, moment) => {
      const isTarget = fault.kind !== 'source' && fault.action === moment.action;
      const action = isTarget && fault.kind === 'confusion' ? fault.change(asked, answers) : asked;
      const answer = await adapter.perform(sandbox, action, moment);
      answers.set(moment.action, answer);
      if (isTarget && fault.kind === 'excess') {
        const { exitCode } = await sandbox.run({
          command: [INNER.bun, '-e', fault.program],
          timeoutMs: EXCESS_TIMEOUT_MS,
        });
        if (exitCode !== 0) {
          throw new VerificationRefusal('fault.not-applicable', 'The excess program failed.');
        }
      }
      return isTarget && fault.kind === 'answer' ? fault.change(answer) : answer;
    },
  };
};

/** The implementation with the fault in it. */
export const withFault = async (
  { adapter, tree }: { readonly adapter: Adapter; readonly tree: ProductTree },
  fault: Fault,
): Promise<{ readonly adapter: Adapter; readonly tree: ProductTree }> => ({
  adapter: misbehaving(adapter, fault),
  tree: await altered(tree, fault),
});
