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
    ['a union without a tag', { oneOf: [{ type: 'string' }, { type: 'boolean' }] }, SCHEMA],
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

  test('is refused for null twice', () => {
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
