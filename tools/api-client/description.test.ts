import { describe, expect, test } from 'bun:test';
import { readDescription, UnsupportedDescription } from './description';
import { type DocumentParts, documentOf, objectOf, operation, response } from './description.test-helper';

const SCHEMA = '/paths/~1api~1v1~1thing~1ask/post/responses/200/content/application~1json/schema';

/** Where and why a description is refused. */
const refusalOf = (parts: DocumentParts): string => {
  try {
    readDescription(documentOf(parts));
  } catch (error) {
    if (error instanceof UnsupportedDescription) {
      return error.message;
    }
    throw error;
  }
  return 'accepted';
};

describe('a description', () => {
  test('gives each schema after the ones it names', () => {
    const { major, operations, schemas } = readDescription(
      documentOf({
        answer: { $ref: '#/components/schemas/Whole' },
        schemas: {
          Part: { type: 'boolean' },
          Whole: objectOf({
            last: { $ref: '#/components/schemas/Zone' },
            parts: { items: { $ref: '#/components/schemas/Part' }, type: 'array' },
          }),
          Zone: { type: 'string' },
        },
        version: '3.1.4',
      }),
    );
    expect(major).toBe(3);
    expect([...schemas.keys()]).toEqual(['Part', 'Zone', 'Whole']);
    expect(operations.map(({ namespace, procedure }) => `${namespace}.${procedure}`)).toEqual(['thing.ask']);
  });

  test.each([
    ['a choice of one', { oneOf: [{ type: 'string' }] }, SCHEMA],
    ['a choice of null only', { oneOf: [{ type: 'null' }] }, SCHEMA],
    ['a length of a list that is none', { items: { type: 'null' }, minItems: -1, type: 'array' }, `${SCHEMA}/minItems`],
    ['a construct it does not know', { allOf: [] }, SCHEMA],
    ['a bound it does not know', { multipleOf: 2, type: 'integer' }, `${SCHEMA}/multipleOf`],
    ['a format it does not check', { format: 'uuid', type: 'string' }, `${SCHEMA}/format`],
    ['a pattern that is none', { pattern: '(', type: 'string' }, `${SCHEMA}/pattern`],
    ['two types', { type: ['string', 'boolean'] }, `${SCHEMA}/type`],
    ['a value of another type', { enum: ['one', 2], type: 'string' }, `${SCHEMA}/enum/1`],
    ['listed values or null', { enum: ['one'], type: ['string', 'null'] }, `${SCHEMA}/type`],
    ['no value', { enum: [], type: 'string' }, `${SCHEMA}/enum`],
    ['a whole number without an end', { minimum: 0, type: 'integer' }, SCHEMA],
    ['a whole number past the exact ones', { maximum: 2 ** 53, minimum: 0, type: 'integer' }, SCHEMA],
    ['a bound beside values', { enum: ['one'], minLength: 1, type: 'string' }, `${SCHEMA}/minLength`],
    ['an open object', { properties: {}, type: 'object' }, SCHEMA],
    ['an object with any members', { additionalProperties: true, type: 'object' }, SCHEMA],
    [
      'names of a table beside its values',
      { additionalProperties: { type: 'null' }, properties: {}, type: 'object' },
      `${SCHEMA}/properties`,
    ],
    [
      'a rule for the names of a table',
      { additionalProperties: { type: 'null' }, propertyNames: { maxLength: 3, type: 'string' }, type: 'object' },
      `${SCHEMA}/propertyNames/maxLength`,
    ],
    ['a member that is required only', { ...objectOf({}), required: ['one'] }, SCHEMA],
    [
      'a member name that is not one of ours',
      objectOf({ __proto__x: { type: 'null' } }),
      `${SCHEMA}/properties/__proto__x`,
    ],
    ['a schema that is missing', { $ref: '#/components/schemas/Gone' }, ''],
    ['a reference to elsewhere', { $ref: 'https://example.org/schema' }, `${SCHEMA}/$ref`],
  ])('is refused for %s', (_, answer, pointer) => {
    expect(refusalOf({ answer })).toStartWith(pointer);
    expect(refusalOf({ answer })).not.toBe('accepted');
  });

  test('is refused for a schema that contains itself', () => {
    const schemas = {
      One: objectOf({ other: { $ref: '#/components/schemas/Other' } }),
      Other: { items: { $ref: '#/components/schemas/One' }, type: 'array' },
    };
    expect(refusalOf({ schemas })).toBe('/components/schemas/Other: One contains itself.');
    const again = { $ref: '#/components/schemas/One' };
    const nullable = { oneOf: [again, { type: 'null' }] };
    for (const One of [again, objectOf({ one: again }), objectOf({ one: nullable }), { items: again, type: 'array' }]) {
      expect(refusalOf({ schemas: { One } })).toBe('/components/schemas/One: One contains itself.');
    }
  });

  test('is read for an object with a list of others like it', () => {
    const One = objectOf({ children: { items: { $ref: '#/components/schemas/One' }, type: 'array' } });
    expect(refusalOf({ schemas: { One } })).toBe('accepted');
  });

  test('is refused for a union whose tags do not match its variants', () => {
    const variant = (code: string) => objectOf({ code: { enum: [code], type: 'string' } });
    const schemas = { One: variant('one'), Two: variant('two') };
    const refs = { one: '#/components/schemas/One', two: '#/components/schemas/Two' };
    const union = (mapping: Readonly<Record<string, string>>) => ({
      discriminator: { mapping, propertyName: 'code' },
      oneOf: [{ $ref: refs.one }, { $ref: refs.two }],
    });
    expect(refusalOf({ answer: union(refs), schemas })).toBe('accepted');
    expect(refusalOf({ answer: union({ one: refs.one }), schemas })).toContain('/discriminator: ');
    expect(refusalOf({ answer: union({ one: refs.two, two: refs.one }), schemas })).toEndWith(
      'Expected Two to have one as its code.',
    );
  });

  test('tells the variants of a union apart by a text or by a boolean, not by both', () => {
    const variant = (ok: boolean | string) => objectOf({ ok: { enum: [ok], type: typeof ok } });
    const answer = {
      discriminator: {
        mapping: { false: '#/components/schemas/Refused', true: '#/components/schemas/Given' },
        propertyName: 'ok',
      },
      oneOf: [{ $ref: '#/components/schemas/Given' }, { $ref: '#/components/schemas/Refused' }],
    };
    const refusalWith = (given: unknown, refused: unknown): string =>
      refusalOf({ answer, schemas: { Given: given, Refused: refused } });
    expect(refusalWith(variant(true), variant(false))).toBe('accepted');
    expect(refusalWith(variant('true'), variant('false'))).toBe('accepted');
    expect(refusalWith(variant(true), variant('false'))).toEndWith(
      'Expected the ok of each variant to be a text, or of each to be a boolean.',
    );
    expect(refusalWith(variant(false), variant(true))).toEndWith('Expected Refused to have false as its ok.');
    expect(refusalWith(variant(true), objectOf({ ok: { type: 'boolean' } }))).toEndWith(
      'Expected Refused to have false as its ok.',
    );
    expect(refusalWith(variant(true), objectOf({ ok: { enum: [false], type: 'boolean' } }, []))).toEndWith(
      'Expected Refused to have false as its ok.',
    );
  });

  describe('with a choice that has no tag', () => {
    const list = { items: { type: 'string' }, type: 'array' };
    const count = { maximum: 9, minimum: 0, type: 'integer' };
    const none = { type: 'null' };
    const code = { enum: ['one'], type: 'string' };
    const schemas = {
      Coded: {
        discriminator: { mapping: { one: '#/components/schemas/Thing' }, propertyName: 'code' },
        oneOf: [{ $ref: '#/components/schemas/Thing' }],
      },
      List: { $ref: '#/components/schemas/Texts' },
      Maybe: { type: ['string', 'null'] },
      None: none,
      Texts: list,
      Thing: objectOf({ code }),
      Untagged: { oneOf: [code, count] },
    };
    const named = (name: keyof typeof schemas) => ({ $ref: `#/components/schemas/${name}` });

    test.each([
      ['a text and a list', [{ type: 'string' }, list]],
      ['a text and a count', [{ type: 'string' }, count]],
      ['a text, a list and null', [{ type: 'string' }, list, none]],
      ['null before the others', [none, { type: 'string' }, list]],
      ['a list by its name', [{ type: 'string' }, named('List')]],
      ['null by its name', [{ type: 'string' }, named('None')]],
      ['a choice by its name, and null', [named('Untagged'), none]],
      ['each type', [code, count, { type: 'boolean' }, list, named('Coded'), named('None')]],
    ])('is accepted for %s', (_, oneOf) => {
      expect(refusalOf({ answer: { oneOf }, schemas })).toBe('accepted');
    });

    test.each([
      ['two texts', [{ type: 'string' }, code], 'Expected choices of different types, and two are text.'],
      ['two numbers', [{ type: 'number' }, count], 'Expected choices of different types, and two are number.'],
      ['two lists', [list, named('List')], 'Expected choices of different types, and two are array.'],
      ['two objects', [objectOf({}), named('Coded')], 'Expected choices of different types, and two are object.'],
      ['a text or null, and a list', [named('Maybe'), list], 'Expected one type for each choice.'],
      ['a choice, and a list', [named('Untagged'), list], 'Expected one type for each choice.'],
      ['null twice by a name', [{ type: 'string' }, named('None'), none], 'Expected null once among the choices.'],
    ])('is refused for %s', (_, oneOf, problem) => {
      const whole = objectOf({ parts: { items: { oneOf }, type: 'array' } });
      expect(refusalOf({ schemas: { ...schemas, Whole: whole } })).toBe(`/components/schemas/Whole: ${problem}`);
    });
  });

  test('is refused for null twice', () => {
    expect(refusalOf({ answer: { oneOf: [{ type: 'string' }, { type: 'null' }, { type: 'null' }] } })).toBe(
      `${SCHEMA}: Expected null once among the choices.`,
    );
    const answer = { oneOf: [{ $ref: '#/components/schemas/Maybe' }, { type: 'null' }] };
    expect(refusalOf({ answer, schemas: { Maybe: { type: 'string' } } })).toBe('accepted');
    const schemas = { Maybe: { $ref: '#/components/schemas/Text' }, Text: { type: ['string', 'null'] } };
    const problem = 'Expected null once among the choices.';
    expect(refusalOf({ answer, schemas })).toEndWith(problem);
    expect(refusalOf({ answer: { oneOf: [schemas.Text, { type: 'null' }] } })).toEndWith(problem);
    expect(refusalOf({ schemas: { ...schemas, Whole: objectOf({ list: { items: answer, type: 'array' } }) } })).toBe(
      `/components/schemas/Whole: ${problem}`,
    );
  });

  test('is refused for a tag that an object cannot name', () => {
    // As JSON gives it: a literal would set the prototype.
    const answer: unknown = JSON.parse(`{
      "discriminator": { "mapping": { "__proto__": "#/components/schemas/One" }, "propertyName": "code" },
      "oneOf": [{ "$ref": "#/components/schemas/One" }]
    }`);
    const schemas = { One: objectOf({ code: { enum: ['__proto__'], type: 'string' } }) };
    expect(refusalOf({ answer, schemas })).toBe(
      `${SCHEMA}/discriminator: The client cannot name __proto__ in an object.`,
    );
  });

  test('is refused for a refusal without an error', () => {
    const refused = (schema: unknown) => refusalOf({ responses: { 404: response(schema) }, schemas });
    const code = { enum: ['NotFound'], type: 'string' };
    const schemas = { Named: { $ref: '#/components/schemas/Whole' }, Whole: objectOf({ error: objectOf({ code }) }) };
    expect(refused({ $ref: '#/components/schemas/Named' })).toBe('accepted');
    for (const schema of [code, objectOf({ code }), objectOf({ error: code }, [])]) {
      expect(refused(schema)).toBe(
        '/paths/~1api~1v1~1thing~1ask/post/responses/404: Expected an object with an error.',
      );
    }
  });

  test('is refused for an operation that refuses nothing', () => {
    const { post } = operation('thing.tell', {});
    const operations = { '/api/v1/thing/tell': { post: { ...post, responses: { 200: post.responses[200] } } } };
    expect(refusalOf({ operations })).toBe(
      '/paths/~1api~1v1~1thing~1tell/post/responses: Expected at least one refusal.',
    );
  });

  test('is refused for a namespace with the name of the module of the schemas', () => {
    const operations = { '/api/v1/schemas/ask': operation('schemas.ask', {}) };
    expect(refusalOf({ operations })).toBe(
      '/paths/~1api~1v1~1schemas~1ask/post: The module of the schemas has this name.',
    );
  });

  test('is refused for an operation that is not named after its path', () => {
    const operations = { '/api/v1/thing/tell': operation('thing.ask', {}) };
    expect(refusalOf({ operations })).toBe(
      '/paths/~1api~1v1~1thing~1tell/post: Expected an operation named after its path.',
    );
    expect(refusalOf({ operations: { '/api/v2/thing/ask': operation('thing.ask', {}) } })).toContain('~1api~1v2');
  });
});
