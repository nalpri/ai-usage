import { describe, expect, test } from 'bun:test';
import { DISTINCT_REFUSED_VALUES, differencesBetweenRefusals } from './log-refusal.test-helper';

/** Builds both refusals from one call site: Bun records the caller's position on an error. */
const refusalsFor = (build: (value: string) => unknown): readonly string[] => {
  const [first, second] = DISTINCT_REFUSED_VALUES.map((value) => build(value));
  return differencesBetweenRefusals(first, second);
};

class GetterRefusal extends Error {
  readonly #value: string;

  constructor(value: string) {
    super('LOG_LEVEL is refused.');
    this.#value = value;
  }

  get detail(): string {
    return this.#value;
  }
}

describe('differencesBetweenRefusals', () => {
  test('a refusal that never carries its value gives no difference', () => {
    expect(refusalsFor(() => new Error('LOG_LEVEL is refused.'))).toEqual([]);
  });

  test('a closure that holds the value counts as a difference', () => {
    expect(
      refusalsFor((value) => Object.assign(new Error('LOG_LEVEL is refused.'), { reveal: () => value })),
    ).toContain('function-valued property');
  });

  test('a private field read through a prototype getter differs', () => {
    expect(refusalsFor((value) => new GetterRefusal(value))).toContain('own properties');
  });

  test('a prototype getter of a nested cause differs', () => {
    expect(refusalsFor((value) => new Error('LOG_LEVEL is refused.', { cause: new GetterRefusal(value) }))).toContain(
      'own properties',
    );
  });

  test('a non-enumerable symbol-keyed copy differs', () => {
    expect(
      refusalsFor((value) =>
        Object.defineProperty(new Error('LOG_LEVEL is refused.'), Symbol('copy'), { enumerable: false, value }),
      ),
    ).toEqual(['own properties']);
  });

  test('a value that is not an Error is reported', () => {
    expect(differencesBetweenRefusals('refused', new Error('refused'))).toEqual(['not an Error']);
  });
});
