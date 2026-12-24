import { concurrently } from '../concurrently';
import type { JsonValue } from '../digest';
import type { HttpRequest, Step, StepsAction } from './action';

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

/** Performs several things as one action, whatever the implementation, and answers what came of each by its name. */
export const performSteps = async (
  { atOnce, besideEngine, steps }: StepsAction,
  { beside, perform }: StepPerformer,
): Promise<JsonValue> => {
  const performAll = async (performStep: StepPerformer['perform']): Promise<Results> => {
    const names = Object.keys(steps);
    const results = await concurrently(Object.values(steps), atOnce === undefined ? 1 : AT_ONCE, performStep);
    return Object.fromEntries(names.map((name, index) => [name, results[index] as JsonValue]));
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
