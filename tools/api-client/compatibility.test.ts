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
    ['true', { enum: [true], type: 'boolean' }, { type: 'boolean' }],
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

  test('may name the same thing differently', () => {
    const named = { answer: { $ref: '#/components/schemas/Name' }, schemas: { Name: text } };
    const renamed = { answer: { $ref: '#/components/schemas/Label' }, schemas: { Label: text } };
    expect(between(named, renamed)).toEqual([]);
    expect(between(named, { answer: text })).toEqual([]);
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
