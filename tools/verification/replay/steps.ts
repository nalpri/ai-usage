import { concurrently } from '../concurrently';
import type { JsonValue } from '../digest';
import { type HttpRequest, type Step, type StepsAction, valueAt } from './action';
import { mapStrings } from './opaque';

/** Processes of one sandbox at once. More would only wait for each other. */
const AT_ONCE = 8;

export type Ask = (requests: readonly HttpRequest[]) => Promise<JsonValue>;
type Results = Readonly<Record<string, JsonValue>>;

export interface StepPerformer {
  /** Runs an engine meanwhile. `ask` sends it requests, and waits before and after them until it has nothing left to do. */
  readonly beside: (
    during: (ask: Ask) => Promise<Results>,
  ) => Promise<{ readonly result: Results | null; readonly server: JsonValue }>;
  readonly perform: (step: Step) => Promise<JsonValue>;
}

const ASK_AGAIN_EVERY_MS = 50;
const ASK_AGAIN_FOR_MS = 10_000;

const ANSWERED = /<from ([^:<>]+): ([^<>]+)>/g;

/** What it repeats of the answers before it. One that is not there is said, and the application is asked all the same. */
export const withAnswers = (step: Step, results: Results): Step =>
  mapStrings(step as unknown as JsonValue, (text) =>
    text.replaceAll(ANSWERED, (_, name: string, location: string) => {
      const value = valueAt(results[name] ?? null, location.split('/'));
      return typeof value === 'string' ? value : 'nothing-was-answered';
    }),
  ) as unknown as Step;

/** The answer that was waited for, or the last one before time was up. */
const performUntil = async (step: Step, performStep: StepPerformer['perform']): Promise<JsonValue> => {
  const awaited = Object.entries(step.until ?? {});
  const deadline = performance.now() + ASK_AGAIN_FOR_MS;
  for (;;) {
    const answer = await performStep(step);
    const isThere = awaited.every(([location, value]) => valueAt(answer, location.split('/')) === value);
    if (isThere || performance.now() > deadline) {
      return answer;
    }
    await Bun.sleep(ASK_AGAIN_EVERY_MS);
  }
};

/** Performs several things as one action, whatever the implementation, and answers what came of each by its name. */
export const performSteps = async (
  { atOnce, besideEngine, steps }: StepsAction,
  { beside, perform }: StepPerformer,
): Promise<JsonValue> => {
  const performAll = async (performStep: StepPerformer['perform']): Promise<Results> => {
    const names = Object.keys(steps);
    const results: Record<string, JsonValue> = {};
    await concurrently(Object.entries(steps), atOnce === undefined ? 1 : AT_ONCE, async ([name, step]) => {
      results[name] = await performUntil(withAnswers(step, results), performStep);
    });
    return Object.fromEntries(names.map((name) => [name, results[name] as JsonValue]));
  };
  if (besideEngine === undefined) {
    return { steps: await performAll(perform) };
  }
  const { result, server } = await beside(async (ask) => {
    const settle = () => ask([]);
    await settle();
    const results = await performAll(async (step) => {
      if (step.kind === 'engine-http') {
        return { responses: await ask(step.requests) };
      }
      const answer = await perform(step);
      if (atOnce === undefined) {
        await settle();
      }
      return answer;
    });
    await settle();
    return results;
  });
  // Without results the engine ended by itself or could not be asked, which its own description tells.
  return { engine: server, steps: result };
};
