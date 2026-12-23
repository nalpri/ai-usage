import type { JsonValue } from '../digest';
import { type Observation, recordOf, type Step, type StepsAction, valueAt } from '../replay/action';

export const cli = (...words: readonly string[]) => ({ arguments: words, kind: 'cli' }) as const;

/** Things that change nothing for each other, which are therefore asked for together. */
export const atOnce = (steps: Readonly<Record<string, Step>>): StepsAction => ({
  atOnce: true,
  kind: 'steps',
  steps,
});

/** What came of each step of an action, by its name. An engine that ended before them leaves none. */
export const stepsOf = (observation: Observation, action: string): Readonly<Record<string, JsonValue>> =>
  (valueAt(recordOf(observation, action).result, ['steps']) ?? {}) as Readonly<Record<string, JsonValue>>;

/** What a process wrote for people, without its colours: those of one line begin and end where they please. */
export const textOf = (result: JsonValue | undefined, stream: 'stderr' | 'stdout' = 'stdout'): string => {
  const text = valueAt(result ?? null, [stream]);
  return typeof text === 'string' ? Bun.stripANSI(text) : '';
};
