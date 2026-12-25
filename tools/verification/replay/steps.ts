import { concurrently } from '../concurrently';
import { canonicalJson, type JsonValue } from '../digest';
import { type Action, type HttpRequest, type Step, type StepsAction, valueAt } from './action';
import { mapStrings } from './opaque';

/** Processes of one sandbox at once. More would only wait for each other. */
const AT_ONCE = 8;

export type Ask = (requests: readonly HttpRequest[]) => Promise<Readonly<Record<string, JsonValue>>>;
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

/** The name of a step, after that of its action when it is one of an earlier action. */
const ANSWERED = /<from (?:([^:/<>]+)\/)?([^:/<>]+): ([^<>]+)>/g;

/** What is not repeated yet, or was before. */
const ELSEWHERE = Symbol('elsewhere');

/** One that is not there is said, and the application is asked all the same. */
const answerAt = (result: JsonValue, location: string): string => {
  const value = valueAt(result, location.split('/'));
  return typeof value === 'string' ? value : 'nothing-was-answered';
};

const repeating = (step: Step, resultOf: (name: string, action?: string) => JsonValue | typeof ELSEWHERE): Step =>
  mapStrings(step as unknown as JsonValue, (text) =>
    text.replaceAll(ANSWERED, (whole, action: string | undefined, name: string, location: string) => {
      const result = resultOf(name, action);
      return result === ELSEWHERE ? whole : answerAt(result, location);
    }),
  ) as unknown as Step;

/** What it repeats of the answers before it in the same action. */
export const withAnswers = (step: Step, results: Results): Step =>
  repeating(step, (name, action) => (action === undefined ? (results[name] ?? null) : ELSEWHERE));

/** An action with what its steps repeat of the actions before it, by the results of those. The order of its steps stays. */
export const withEarlierAnswers = <Asked extends Action>(asked: Asked, earlier: Results): Asked => {
  if (asked.kind !== 'steps') {
    return asked;
  }
  const repeat = (step: Step): Step =>
    repeating(step, (name, action) =>
      action === undefined ? ELSEWHERE : (valueAt(earlier[action] ?? null, ['steps', name]) ?? null),
    );
  return {
    ...asked,
    steps: Object.fromEntries(Object.entries(asked.steps).map(([name, step]) => [name, repeat(step)])),
  };
};

/** Whether an answer has one of the values given for each place. */
const hasOneOf = (answer: JsonValue, places: Readonly<Record<string, readonly JsonValue[]>>): boolean =>
  Object.entries(places).every(([location, values]) => {
    const found = valueAt(answer, location.split('/'));
    return found !== undefined && values.some((value) => canonicalJson(value) === canonicalJson(found));
  });

/** The answer that was waited for, the first one that does not lead there, or the last one before time was up. */
const performUntil = async (step: Step, performStep: StepPerformer['perform']): Promise<JsonValue> => {
  const { holds = {}, meanwhile = {}, without = [] } = step.until ?? {};
  const awaited = Object.fromEntries(Object.entries(holds).map(([location, value]) => [location, [value]]));
  const isOnTheWay = (answer: JsonValue): boolean =>
    hasOneOf(answer, meanwhile) && without.every((location) => valueAt(answer, location.split('/')) === undefined);
  const deadline = performance.now() + ASK_AGAIN_FOR_MS;
  for (;;) {
    const answer = await performStep(step);
    if (hasOneOf(answer, awaited) || !isOnTheWay(answer) || performance.now() > deadline) {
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
        return await ask(step.requests);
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
