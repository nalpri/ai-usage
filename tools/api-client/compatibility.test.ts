import { describe, expect, test } from 'bun:test';
import { incompatibilities } from './compatibility';
import { readDescription } from './description';
import { type DocumentParts, documentOf, objectOf, operation, response } from './description.test-helper';

const between = (before: DocumentParts, after: DocumentParts): readonly string[] =>
  incompatibilities(readDescription(documentOf(before)), readDescription(documentOf(after)));

const text = { type: 'string' };
const count = { maximum: Number.MAX_SAFE_INTEGER, minimum: 0, type: 'integer' };
const share = { maximum: 100, minimum: 0, type: 'number' };
const states = (...values: readonly string[]) => ({ enum: values, type: 'string' });
const nullable = (type: string) => ({ type: [type, 'null'] });
const list = { items: { type: 'string' }, type: 'array' };
const none = { type: 'null' };
const choice = (...choices: readonly unknown[]) => ({ oneOf: choices });

describe('two descriptions', () => {
  // Each schema allows all that the one before it allows, and more.
  test.each([
    ['a bound', { maximum: 50, minimum: 1, type: 'number' }, share],
    ['a bound that a value may not equal', { exclusiveMinimum: 0, type: 'number' }, { minimum: 0, type: 'number' }],
    ['no bound', share, { type: 'number' }],
    ['whole numbers', count, { minimum: 0, type: 'number' }],
    ['a value', states('ok'), states('ok', 'error')],
    ['any text', states('ok'), text],
    ['a pattern', { pattern: '\\S', type: 'string' }, text],
    ['a format', { format: 'iso-instant', type: 'string' }, text],
    ['a length', { maxLength: 5, minLength: 2, type: 'string' }, { maxLength: 6, minLength: 1, type: 'string' }],
    ['null', text, nullable('string')],
    ['a schema or null', count, { oneOf: [count, { type: 'null' }] }],
    ['a member that may be left out', objectOf({ one: text }), objectOf({ one: text, two: text }, ['one'])],
    ['a member that must be there', objectOf({ one: text }), objectOf({ one: text }, [])],
    ['the items of a list', { items: count, type: 'array' }, { items: { type: 'number' }, type: 'array' }],
    ['the length of a list', { items: count, maxItems: 5, type: 'array' }, { items: count, type: 'array' }],
    ['the least length of a list', { ...list, minItems: 2 }, { ...list, minItems: 1 }],
    ['a least length of a list', { ...list, minItems: 1 }, list],
    [
      'the values of a table',
      { additionalProperties: count, type: 'object' },
      { additionalProperties: { type: 'number' }, type: 'object' },
    ],
    ['true', { enum: [true], type: 'boolean' }, { type: 'boolean' }],
    ['a choice beside a text', text, choice(text, list)],
    ['a choice', choice(text, list), choice(count, list, text)],
    ['a choice, beside null', choice(text, none), choice(text, list, none)],
    ['null beside choices', choice(text, list), choice(list, text, none)],
    ['one of the choices, or null', nullable('string'), choice(list, text, none)],
    ['what a choice allows', choice(text, count), choice(text, { type: 'number' })],
    ['the value of a choice', choice(states('ok'), list), choice(states('ok', 'error'), list)],
  ])('differ in %s', (_, narrow, wide) => {
    expect(between({ request: narrow }, { request: wide })).toEqual([]);
    expect(between({ answer: wide }, { answer: narrow })).toEqual([]);
    expect(between({ request: wide }, { request: narrow })).toHaveLength(1);
    expect(between({ answer: narrow }, { answer: wide })).toHaveLength(1);
  });

  test('differ in a kind of value both ways', () => {
    expect(between({ answer: text }, { answer: count })).toEqual([
      '/api/v1/thing/ask answer: number is not accepted, text is',
    ]);
    expect(between({ request: count }, { request: text })).toHaveLength(1);
  });

  test('may say the least length of any list', () => {
    expect(between({ request: list }, { request: { ...list, minItems: 0 } })).toEqual([]);
    expect(between({ answer: list }, { answer: { ...list, minItems: 0 } })).toEqual([]);
  });

  test('may say null among the choices or beside them', () => {
    const schemas = { None: none };
    const beside = choice(text, list, none);
    const among = choice(list, { $ref: '#/components/schemas/None' }, text);
    for (const [before, after] of [
      [beside, among],
      [among, beside],
    ]) {
      expect(between({ answer: before, request: before, schemas }, { answer: after, request: after, schemas })).toEqual(
        [],
      );
    }
  });

  test('say which choice is not accepted, and where', () => {
    const answer = (...choices: readonly unknown[]) => ({ answer: objectOf({ one: choice(...choices) }) });
    expect(between(answer(text, list), answer(text, list, count))).toEqual([
      '/api/v1/thing/ask answer.one: number is not accepted, text or array is',
    ]);
    expect(between(answer(text, list), answer(text, list, none))).toEqual([
      '/api/v1/thing/ask answer.one: null is not accepted, text or array is',
    ]);
    expect(between(answer(text, list), answer(text, { items: count, type: 'array' }))).toEqual([
      '/api/v1/thing/ask answer.one[]: number is not accepted, text is',
    ]);
  });

  test('may name the same thing differently', () => {
    const named = { answer: { $ref: '#/components/schemas/Name' }, schemas: { Name: text } };
    const renamed = { answer: { $ref: '#/components/schemas/Label' }, schemas: { Label: text } };
    expect(between(named, renamed)).toEqual([]);
    expect(between(named, { answer: text })).toEqual([]);
  });

  test('say once what differs in an object with a list of others like it', () => {
    const answer = (members: Readonly<Record<string, unknown>>) => ({
      answer: { $ref: '#/components/schemas/Node' },
      schemas: {
        Node: objectOf({ children: { items: { $ref: '#/components/schemas/Node' }, type: 'array' }, ...members }),
      },
    });
    expect(between(answer({ one: text }), answer({ one: text }))).toEqual([]);
    expect(between(answer({ one: text }), answer({ one: count }))).toEqual([
      '/api/v1/thing/ask answer.one: number is not accepted, text is',
    ]);
  });

  test('say where a new member stands', () => {
    const answer = (members: Readonly<Record<string, unknown>>) => ({
      answer: objectOf({ points: { items: objectOf(members), type: 'array' } }),
    });
    expect(between(answer({ one: text }), answer({ one: text, two: text }))).toEqual([
      '/api/v1/thing/ask answer.points[].two: a member that is not accepted',
    ]);
  });

  test('may gain an operation and lose none', () => {
    const more = { operations: { '/api/v1/thing/tell': operation('thing.tell', {}) } };
    expect(between({}, more)).toEqual([]);
    expect(between(more, {})).toEqual(['/api/v1/thing/tell: removed']);
  });

  test('differ in a variant that a boolean tells apart', () => {
    const variant = (ok: boolean | string, others = {}) => objectOf({ ok: { enum: [ok], type: typeof ok }, ...others });
    const schemas = { Given: variant(true), Refused: variant(false) };
    const targets = { false: '#/components/schemas/Refused', true: '#/components/schemas/Given' };
    const union = (...values: readonly (keyof typeof targets)[]) => ({
      discriminator: {
        mapping: Object.fromEntries(values.map((value) => [value, targets[value]])),
        propertyName: 'ok',
      },
      oneOf: values.map((value) => ({ $ref: targets[value] })),
    });
    const one = union('true');
    const both = union('true', 'false');
    expect(between({ request: one, schemas }, { request: both, schemas })).toEqual([]);
    expect(between({ answer: both, schemas }, { answer: one, schemas })).toEqual([]);
    expect(between({ request: both, schemas }, { request: one, schemas })).toEqual([
      '/api/v1/thing/ask request: the variant false is not accepted',
    ]);
    expect(between({ answer: one, schemas }, { answer: both, schemas })).toEqual([
      '/api/v1/thing/ask answer: the variant false is not accepted',
    ]);
    const more = { ...schemas, Refused: variant(false, { reason: text }) };
    expect(between({ answer: both, schemas }, { answer: both, schemas: more })).toEqual([
      '/api/v1/thing/ask answer(false).reason: a member that is not accepted',
    ]);
    // The same names, told apart by a text.
    const texts = { Given: variant('true'), Refused: variant('false') };
    expect(between({ answer: both, schemas }, { answer: both, schemas: texts })).toEqual([
      '/api/v1/thing/ask answer(true).ok: text is not accepted, boolean is',
      '/api/v1/thing/ask answer(false).ok: text is not accepted, boolean is',
    ]);
  });

  test('may lose a refusal and gain none', () => {
    const variant = (code: string) => objectOf({ code: states(code) });
    const schemas = { Gone: variant('Gone'), Late: variant('Late') };
    const refused = (...names: readonly (keyof typeof schemas)[]): DocumentParts => ({
      responses: {
        500: response(
          objectOf({
            error: {
              discriminator: {
                mapping: Object.fromEntries(names.map((name) => [name, `#/components/schemas/${name}`])),
                propertyName: 'code',
              },
              oneOf: names.map((name) => ({ $ref: `#/components/schemas/${name}` })),
            },
          }),
        ),
      },
      schemas,
    });
    expect(between(refused('Gone', 'Late'), refused('Gone'))).toEqual([]);
    expect(between(refused('Gone'), refused('Gone', 'Late'))).toEqual([
      '/api/v1/thing/ask 500.error: the variant Late is not accepted',
    ]);
    expect(between({}, { responses: { 405: { $ref: '#/components/responses/Refused404' } } })).toEqual([
      '/api/v1/thing/ask 405: a status that is not accepted',
    ]);
  });
});
