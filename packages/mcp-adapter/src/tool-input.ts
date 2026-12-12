import * as JsonSchema from 'effect/JsonSchema';
import * as Schema from 'effect/Schema';
import type { StandardJSONSchemaV1, StandardSchemaV1 } from 'effect/StandardSchema';

/**
 * The input side of every tool of the local MCP server, the counterpart of `tool-result.ts`: one
 * Effect struct that the SDK both validates (`~standard.validate`) and advertises in `tools/list`
 * (`~standard.jsonSchema`), under one excess-property policy. Every object refuses unknown keys, the
 * top level included, so an argument the tool does not know is refused instead of dropped; an object
 * stays open only through an index signature (`Schema.StructWithRest`), which is not an excess key.
 * Internal to the adapter (ADR 0107).
 */

/** Unknown keys refused at every level and every issue reported; an issue never carries the rejected value. */
const parseOptions = { errors: 'all', onExcessProperty: 'error' } as const;

/**
 * The SDK writes every issue's path in front of its message. A key the schema does not declare is
 * client text: it stays in the refusal, since it tells the calling model which argument to drop, but
 * cut to this many characters followed by `…`. A declared field name is never cut.
 */
const maxUnknownKeyCharacters = 64;

/** Every property name the advertised JSON Schema declares, at every level. */
const declaredKeys = (jsonSchema: unknown, into = new Set<string>()): ReadonlySet<string> => {
  if (typeof jsonSchema !== 'object' || jsonSchema === null) {
    return into;
  }
  for (const [keyword, inner] of Object.entries(jsonSchema)) {
    if (keyword === 'properties' && typeof inner === 'object' && inner !== null && !Array.isArray(inner)) {
      for (const name of Object.keys(inner)) {
        into.add(name);
      }
    }
    declaredKeys(inner, into);
  }
  return into;
};

const boundIssues = (
  result: StandardSchemaV1.Result<unknown>,
  declared: ReadonlySet<string>,
): StandardSchemaV1.Result<unknown> => {
  if (result.issues === undefined) {
    return result;
  }
  const boundSegment = (segment: PropertyKey | StandardSchemaV1.PathSegment) => {
    const key = typeof segment === 'object' ? segment.key : segment;
    if (typeof key !== 'string' || declared.has(key) || key.length <= maxUnknownKeyCharacters) {
      return segment;
    }
    const cut = key.slice(0, maxUnknownKeyCharacters);
    // Never end the cut on the first half of a surrogate pair.
    const last = cut.charCodeAt(cut.length - 1);
    return `${last >= 0xd8_00 && last <= 0xdb_ff ? cut.slice(0, -1) : cut}…`;
  };
  return {
    issues: result.issues.map((issue) =>
      issue.path === undefined ? issue : { ...issue, path: issue.path.map(boundSegment) },
    ),
  };
};

/** A Standard JSON Schema target this module does not render; the Standard JSON Schema spec says to throw. */
export class UnsupportedJsonSchemaTargetError extends Error {
  override readonly name = 'UnsupportedJsonSchemaTargetError';
  readonly target: string;

  constructor(target: string) {
    super(`Unsupported JSON Schema target for a tool input: ${target}`);
    this.target = target;
  }
}

/** Fields decode without services: the SDK runs `validate` synchronously, outside any Effect context. */
interface ToolInputFields {
  readonly [key: PropertyKey]: Schema.Constraint & { readonly DecodingServices: never };
}

export type ToolInput<Fields extends ToolInputFields> = StandardSchemaV1<
  Schema.Struct<Fields>['Encoded'],
  Schema.Struct<Fields>['Type']
> &
  StandardJSONSchemaV1<Schema.Struct<Fields>['Encoded'], Schema.Struct<Fields>['Type']>;

/** The same rendering as Effect's own Standard JSON Schema, with `additionalProperties: false` on closed objects. */
const render = (schema: Schema.Constraint, target: StandardJSONSchemaV1.Target): Record<string, unknown> => {
  const document = Schema.toJsonSchemaDocument(schema, { onExcessProperty: 'error' });
  if (target === 'draft-2020-12') {
    return Object.keys(document.definitions).length > 0
      ? { ...document.schema, $defs: document.definitions }
      : { ...document.schema };
  }
  if (target === 'draft-07') {
    const draft07 = JsonSchema.toDocumentDraft07(document);
    return Object.keys(draft07.definitions).length > 0
      ? { ...draft07.schema, definitions: draft07.definitions }
      : { ...draft07.schema };
  }
  throw new UnsupportedJsonSchemaTargetError(target);
};

/**
 * Builds one tool input from its fields. It takes fields, not a schema, and builds a fresh struct on
 * every call: `Schema.toStandardSchemaV1` mutates the schema it converts and returns an already
 * converted one unchanged, so a shared schema would silently keep the first caller's parse options.
 */
export const toolInput = <const Fields extends ToolInputFields>(fields: Fields): ToolInput<Fields> => {
  // `Schema.Struct({})` accepts any non-nullish value even when excess properties are refused.
  if (Object.keys(fields).length === 0) {
    throw new Error('A tool input declares at least one field.');
  }
  const schema = Schema.Struct(fields);
  const standard = Schema.toStandardSchemaV1(schema, { parseOptions });
  const typeSide = Schema.toType(schema);
  const jsonSchema: StandardJSONSchemaV1.Converter = {
    input: (options) => render(schema, options.target),
    output: (options) => render(typeSide, options.target),
  };
  const declared = declaredKeys(render(schema, 'draft-2020-12'));
  const validateUnbounded = standard['~standard'].validate;
  const validate = (value: unknown) => {
    const result = validateUnbounded(value);
    return result instanceof Promise
      ? result.then((settled) => boundIssues(settled, declared))
      : boundIssues(result, declared);
  };
  Object.assign(standard['~standard'], { jsonSchema, validate });
  // `Object.assign` cannot widen the declared type of `~standard`; `jsonSchema` and the bounding
  // `validate` are attached just above.
  return standard as unknown as ToolInput<Fields>;
};
