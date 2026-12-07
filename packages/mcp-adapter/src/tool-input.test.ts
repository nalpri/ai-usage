import { describe, expect, test } from 'bun:test';
import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { toolInput, UnsupportedJsonSchemaTargetError } from './tool-input';

/** One field of every shape class the MCP tools use. */
const fields = {
  bounded: Schema.Array(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(5))).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(3),
  ),
  key: Schema.String.check(Schema.isMinLength(8), Schema.isMaxLength(16), Schema.isPattern(/^[a-z-]{8,16}$/u)),
  limit: Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 }))
    .annotate({ default: 20 })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
  nested: Schema.Struct({
    kind: Schema.Literals(['a', 'b']),
    score: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: 0 }))),
  }),
  scope: Schema.Union([
    Schema.Struct({ commit: Schema.String.check(Schema.isMinLength(1)), kind: Schema.Literal('commit') }),
    Schema.StructWithRest(Schema.Struct({ kind: Schema.Literal('working-tree') }), [
      Schema.Record(Schema.String, Schema.Unknown),
    ]),
  ]),
  version: Schema.Literal(1),
};

const valid = {
  bounded: ['x'],
  key: 'abcdefgh',
  nested: { kind: 'a' },
  scope: { commit: 'HEAD', kind: 'commit' },
  version: 1,
};

type Issues = readonly { readonly message: string; readonly path?: readonly unknown[] }[];

/** Runs the Standard Schema `validate` the SDK calls; the module promises it is synchronous. */
const validate = (input: ReturnType<typeof toolInput>, value: unknown): { issues?: Issues; value?: unknown } => {
  const result = input['~standard'].validate(value);
  if (result instanceof Promise) {
    throw new Error('validate must be synchronous');
  }
  return result as { issues?: Issues; value?: unknown };
};

const advertised = (input: ReturnType<typeof toolInput>) =>
  input['~standard'].jsonSchema.input({ target: 'draft-2020-12' }) as Record<string, unknown>;

const containsRef = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  Object.entries(value).some(([key, inner]) => key === '$ref' || containsRef(inner));

describe('toolInput', () => {
  test('decodes a valid input and applies the decoding default', () => {
    expect(validate(toolInput(fields), valid)).toEqual({ value: { ...valid, limit: 20 } });
    expect(validate(toolInput(fields), { ...valid, limit: 7 }).value).toMatchObject({ limit: 7 });
  });

  test('refuses an unknown key at the top level and in a nested object', () => {
    const top = validate(toolInput(fields), { ...valid, extra: 1 });
    expect(top.issues?.map((issue) => issue.path)).toEqual([['extra']]);
    const nested = validate(toolInput(fields), { ...valid, nested: { extra: 1, kind: 'a' } });
    expect(nested.issues?.map((issue) => issue.path)).toEqual([['nested', 'extra']]);
    const member = validate(toolInput(fields), { ...valid, scope: { commit: 'HEAD', extra: 1, kind: 'commit' } });
    expect(member.issues).toBeDefined();
  });

  test('cuts an unknown key at the bound but never a declared field name', () => {
    const declaredName = `declared-${'d'.repeat(80)}`;
    const unknownName = `unknown-${'u'.repeat(80)}`;
    const input = toolInput({ [declaredName]: Schema.Struct({ kind: Schema.Literal('a') }) });
    const refused = validate(input, { [declaredName]: { [unknownName]: 1, kind: 'b' } });
    expect(refused.issues?.map((issue) => issue.path)).toEqual([
      [declaredName, `${unknownName.slice(0, 64)}…`],
      [declaredName, 'kind'],
    ]);
    const surrogate = `${'s'.repeat(63)}😀${'s'.repeat(10)}`;
    expect(
      validate(input, { [declaredName]: { kind: 'a' }, [surrogate]: 1 }).issues?.map((issue) => issue.path),
    ).toEqual([[`${'s'.repeat(63)}…`]]);
  });

  test('keeps the working-tree member open', () => {
    const scope = { kind: 'working-tree', paths: ['src'], staged: true };
    expect(validate(toolInput(fields), { ...valid, scope }).value).toMatchObject({ scope });
  });

  test('an array with a minimum length refuses an empty array', () => {
    expect(validate(toolInput(fields), { ...valid, bounded: [] }).issues?.map((issue) => issue.path)).toEqual([
      ['bounded'],
    ]);
  });

  test('never echoes the rejected value in the refusal a client receives, path included', async () => {
    const marker = 'private-value-marker';
    const cases: readonly {
      readonly arguments: Record<string, unknown>;
      readonly path: string;
      readonly secret?: string;
    }[] = [
      { arguments: { ...valid, key: 42 }, path: 'key: ' },
      { arguments: { ...valid, key: `${marker}-but-far-too-long` }, path: 'key: ' },
      { arguments: { ...valid, key: 'PRIVATE-VALUE' }, path: 'key: ' },
      { arguments: { ...valid, bounded: [`${marker}-long`] }, path: 'bounded.0: ' },
      { arguments: { ...valid, bounded: ['a', 'b', 'c', 'qzv'] }, path: 'bounded: ', secret: 'qzv' },
      { arguments: { ...valid, extra: marker }, path: 'extra: ' },
      { arguments: { ...valid, nested: { kind: marker } }, path: 'nested.kind: ' },
      { arguments: { ...valid, scope: { commit: 'HEAD', extra: marker, kind: 'commit' } }, path: 'scope.extra: ' },
      { arguments: { ...valid, scope: { commit: '', kind: marker } }, path: 'scope: ' },
    ];
    const server = new McpServer({ name: 'tool-input-probe', version: '0.0.0' });
    server.registerTool('probe', { inputSchema: toolInput(fields) }, () => ({
      content: [{ text: 'reached', type: 'text' }],
    }));
    const client = new Client({ name: 'tool-input-test', version: '0.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      for (const { arguments: arguments_, path, secret = marker } of cases) {
        const refused = await client.callTool({ arguments: arguments_, name: 'probe' });
        const content = refused.content as readonly { readonly text?: string }[];
        const text = content.map((part) => part.text ?? '').join('\n');
        expect(refused.isError).toBe(true);
        expect(text).toStartWith('Input validation error: ');
        expect(text).toContain(path);
        expect(text).not.toContain(secret);
        expect(text).not.toContain('PRIVATE-VALUE');
      }
    } finally {
      await client.close();
      await server.close();
    }
  });

  test('advertises the same closed objects and bounds it validates, without references', () => {
    const schema = advertised(toolInput(fields));
    expect(schema).toEqual({
      additionalProperties: false,
      properties: {
        bounded: {
          items: { maxLength: 5, minLength: 1, type: 'string' },
          maxItems: 3,
          minItems: 1,
          type: 'array',
        },
        key: { maxLength: 16, minLength: 4, pattern: '^[a-z-]{8,16}$', type: 'string' },
        limit: { default: 20, maximum: 50, minimum: 1, type: 'integer' },
        nested: {
          additionalProperties: false,
          properties: {
            kind: { enum: ['a', 'b'], type: 'string' },
            score: { maximum: 1, minimum: 0, type: 'number' },
          },
          required: ['kind'],
          type: 'object',
        },
        scope: {
          anyOf: [
            {
              additionalProperties: false,
              properties: { commit: { minLength: 1, type: 'string' }, kind: { enum: ['commit'], type: 'string' } },
              required: ['commit', 'kind'],
              type: 'object',
            },
            {
              allOf: [{ additionalProperties: {}, type: 'object' }],
              properties: { kind: { enum: ['working-tree'], type: 'string' } },
              required: ['kind'],
              type: 'object',
            },
          ],
        },
        version: { enum: [1], type: 'number' },
      },
      required: ['bounded', 'key', 'nested', 'scope', 'version'],
      type: 'object',
    });
    expect(containsRef(schema)).toBe(false);
  });

  test('renders draft-07 too and throws a typed error for any other target', () => {
    const input = toolInput(fields);
    expect(input['~standard'].jsonSchema.input({ target: 'draft-07' })).toMatchObject({
      additionalProperties: false,
      type: 'object',
    });
    expect(input['~standard'].jsonSchema.output({ target: 'draft-2020-12' })).toMatchObject({
      additionalProperties: false,
      required: expect.arrayContaining(['limit']),
    });
    expect(() => input['~standard'].jsonSchema.input({ target: 'openapi-3.0' })).toThrow(
      UnsupportedJsonSchemaTargetError,
    );
    expect(() => input['~standard'].jsonSchema.output({ target: 'draft-04' })).toThrow('draft-04');
  });

  test('refuses to build an input without fields', () => {
    expect(() => toolInput({})).toThrow('at least one field');
  });

  test('two inputs over the same field object are independent and both strict', () => {
    const shared = { name: Schema.String.check(Schema.isMinLength(1)) };
    const first = toolInput(shared);
    const second = toolInput(shared);
    expect(first).not.toBe(second);
    expect(validate(first, { extra: 1, name: 'a' }).issues).toBeDefined();
    expect(validate(second, { extra: 1, name: 'a' }).issues).toBeDefined();
    expect(validate(second, { name: 'a' })).toEqual({ value: { name: 'a' } });
  });
});
