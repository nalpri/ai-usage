import { isRecord } from '@ai-usage/report-core/datasets';

/**
 * The approved OpenAPI document, read into the few shapes the TypeScript client is made from. It holds what the Rust
 * types of `crates/ai-usage-contract` produce and nothing else: a construct that has no shape here is refused, with the
 * place where it stands, so that no bound is dropped on the way to the browser.
 */

export const DESCRIPTION_PATH = 'packages/api-client/openapi.json';

export class UnsupportedDescription extends Error {
  readonly pointer: string;

  constructor(pointer: string, problem: string) {
    super(`${pointer || '/'}: ${problem}`);
    this.name = 'UnsupportedDescription';
    this.pointer = pointer;
  }
}

export type TextFormat = 'date-time' | 'iso-instant';

export interface NumberShape {
  readonly above: number | null;
  readonly kind: 'number';
  readonly maximum: number | null;
  readonly minimum: number | null;
  readonly whole: boolean;
}

export interface TextShape {
  readonly format: TextFormat | null;
  readonly kind: 'text';
  readonly maximumLength: number | null;
  readonly minimumLength: number | null;
  readonly pattern: string | null;
}

export interface Member {
  readonly description: string | null;
  readonly name: string;
  readonly required: boolean;
  readonly shape: Shape;
}

export interface ObjectShape {
  readonly kind: 'object';
  readonly members: readonly Member[];
}

export interface UnionShape {
  readonly kind: 'union';
  /** The member that says which variant a value is. */
  readonly tag: string;
  /** The name of the schema of each value of the tag, by the text of that value: `true` may be a boolean. */
  readonly variants: ReadonlyMap<string, string>;
}

/** One of several shapes that no tag tells apart: each has one JSON type, and no two have the same. */
export interface ChoiceShape {
  readonly choices: readonly Shape[];
  readonly kind: 'choice';
}

export interface ArrayShape {
  readonly items: Shape;
  readonly kind: 'array';
  readonly maximumItems: number | null;
  readonly minimumItems: number | null;
}

/** An object whose members have names that are data, each with a value of one shape. */
export interface TableShape {
  readonly kind: 'table';
  readonly values: Shape;
}

export type Shape =
  | ArrayShape
  | ChoiceShape
  | { readonly kind: 'boolean' }
  /** The items of a list in the schema with this name, when they are of the same schema. */
  | { readonly kind: 'itself'; readonly name: string }
  | { readonly kind: 'literals'; readonly values: readonly (boolean | string)[] }
  | { readonly kind: 'null' }
  | { readonly kind: 'nullable'; readonly shape: Shape }
  | { readonly kind: 'reference'; readonly name: string }
  | NumberShape
  | ObjectShape
  | TableShape
  | TextShape
  | UnionShape;

/** The types that JSON tells apart: a whole number is a number. */
export type JsonType = 'array' | 'boolean' | 'null' | 'number' | 'object' | 'text';

export interface Schema {
  readonly description: string | null;
  readonly shape: Shape;
}

/** What an operation answers with a status other than 200: a shared refusal by its name, or one of its own. */
export type Refusal =
  | { readonly kind: 'own'; readonly shape: Shape }
  | { readonly kind: 'shared'; readonly name: string };

export interface Operation {
  readonly answer: Shape;
  readonly namespace: string;
  readonly path: string;
  readonly procedure: string;
  readonly refusals: ReadonlyMap<number, Refusal>;
  readonly request: Shape;
  readonly summary: string;
}

export interface Description {
  readonly major: number;
  readonly operations: readonly Operation[];
  /** The refusals several operations share. */
  readonly refusals: ReadonlyMap<string, Shape>;
  /** Each after the ones it refers to. */
  readonly schemas: ReadonlyMap<string, Schema>;
}

const NULL_TWICE = 'Expected null once among the choices.';
const SCHEMA_REFERENCE = '#/components/schemas/';
const RESPONSE_REFERENCE = '#/components/responses/';
const TYPE_NAME = /^[A-Z][A-Za-z0-9]*$/;
const MEMBER_NAME = /^[a-z][A-Za-z0-9]*$/;
const OPERATION_PATH = /^\/api\/v1\/([a-z][A-Za-z0-9]*)\/([a-z][A-Za-z0-9]*)$/;
/** The module of the client that has the types and checks of the schemas. The others are named after a namespace. */
export const SCHEMAS_MODULE = 'schemas';
const VERSION = /^(\d+)\.\d+\.\d+$/;
const STATUS = /^[45]\d\d$/;

/** A value of the document and where it stands, as a JSON pointer. */
class Place {
  readonly pointer: string;
  readonly value: unknown;

  constructor(value: unknown, pointer: string) {
    this.value = value;
    this.pointer = pointer;
  }

  refuse(problem: string): never {
    throw new UnsupportedDescription(this.pointer, problem);
  }

  /** The members of an object that has no other than the known ones. */
  members(names: readonly string[]): ReadonlyMap<string, Place> {
    const members = this.entries();
    for (const [name, member] of members) {
      if (!names.includes(name)) {
        member.refuse('The client knows no such construct here.');
      }
    }
    return members;
  }

  entries(): ReadonlyMap<string, Place> {
    if (!isRecord(this.value)) {
      return this.refuse('Expected an object.');
    }
    return new Map(
      Object.entries(this.value).map(([name, value]) => [
        name,
        new Place(value, `${this.pointer}/${name.replaceAll('~', '~0').replaceAll('/', '~1')}`),
      ]),
    );
  }

  items(): readonly Place[] {
    if (!Array.isArray(this.value)) {
      return this.refuse('Expected an array.');
    }
    return this.value.map((value, index) => new Place(value, `${this.pointer}/${index}`));
  }

  text(): string {
    return typeof this.value === 'string' ? this.value : this.refuse('Expected a text.');
  }

  /** The end of a reference that starts with `prefix`, when it is a name. */
  reference(prefix: string): string {
    const name = this.text().startsWith(prefix) ? this.text().slice(prefix.length) : '';
    return TYPE_NAME.test(name) ? name : this.refuse(`Expected a reference to ${prefix}<Name>.`);
  }

  must(members: ReadonlyMap<string, Place>, name: string): Place {
    return members.get(name) ?? this.refuse(`Expected ${name}.`);
  }
}

const textOf = (place: Place | undefined): string | null => place?.text() ?? null;

const numberOf = (place: Place | undefined): number | null => {
  if (place === undefined) {
    return null;
  }
  return typeof place.value === 'number' ? place.value : place.refuse('Expected a number.');
};

const sizeOf = (place: Place | undefined): number | null => {
  const size = numberOf(place);
  return size === null || (Number.isSafeInteger(size) && size >= 0)
    ? size
    : (place?.refuse('Expected a whole number from 0.') ?? null);
};

const readLiterals = (place: Place, type: 'boolean' | 'string'): Shape => {
  const values = place.items().map((item) => {
    if (typeof item.value !== type || (typeof item.value !== 'string' && typeof item.value !== 'boolean')) {
      return item.refuse(`Expected a ${type}.`);
    }
    return item.value;
  });
  return values.length > 0 ? { kind: 'literals', values } : place.refuse('Expected at least one value.');
};

const isPattern = (pattern: string): boolean => {
  try {
    return new RegExp(pattern, 'u') instanceof RegExp;
  } catch {
    return false;
  }
};

const readText = (place: Place): Shape => {
  const members = place.members(['type', 'description', 'enum', 'format', 'maxLength', 'minLength', 'pattern']);
  const literals = members.get('enum');
  if (literals !== undefined) {
    place.members(['type', 'description', 'enum']);
    return readLiterals(literals, 'string');
  }
  const format = members.get('format');
  if (format !== undefined && format.value !== 'date-time' && format.value !== 'iso-instant') {
    format.refuse('The client checks no such format.');
  }
  const pattern = members.get('pattern');
  if (pattern !== undefined && !isPattern(pattern.text())) {
    pattern.refuse('Expected a regular expression of JavaScript.');
  }
  return {
    format: format === undefined ? null : (format.value as TextFormat),
    kind: 'text',
    maximumLength: sizeOf(members.get('maxLength')),
    minimumLength: sizeOf(members.get('minLength')),
    pattern: textOf(pattern),
  };
};

const readNumber = (place: Place, whole: boolean): Shape => {
  const members = place.members(['type', 'description', 'exclusiveMinimum', 'maximum', 'minimum']);
  const above = numberOf(members.get('exclusiveMinimum'));
  const maximum = numberOf(members.get('maximum'));
  const minimum = numberOf(members.get('minimum'));
  // The client refuses a whole number that JavaScript does not hold exactly, so the description has to exclude it.
  const least = Math.max(above ?? Number.NEGATIVE_INFINITY, minimum ?? Number.NEGATIVE_INFINITY);
  if (whole && !(least >= Number.MIN_SAFE_INTEGER && maximum !== null && maximum <= Number.MAX_SAFE_INTEGER)) {
    place.refuse('Expected both bounds of a whole number, within what JavaScript counts exactly.');
  }
  return { above, kind: 'number', maximum, minimum, whole };
};

const readTable = (place: Place, values: Place): Shape => {
  const names = place.members(['type', 'description', 'additionalProperties', 'propertyNames']).get('propertyNames');
  if (names !== undefined && names.must(names.members(['type']), 'type').value !== 'string') {
    names.refuse('Expected names that may be any text.');
  }
  return { kind: 'table', values: readShape(values) };
};

const readObject = (place: Place): Shape => {
  const others = place.entries().get('additionalProperties');
  if (others !== undefined && typeof others.value !== 'boolean') {
    return readTable(place, others);
  }
  const members = place.members(['type', 'description', 'additionalProperties', 'properties', 'required']);
  if (members.get('additionalProperties')?.value !== false) {
    place.refuse('Expected an object without other members than its own.');
  }
  const properties = members.get('properties')?.entries() ?? new Map<string, Place>();
  const required = new Set(
    members
      .get('required')
      ?.items()
      .map((item) => item.text()),
  );
  for (const name of required) {
    if (!properties.has(name)) {
      place.refuse(`${name} is required and not described.`);
    }
  }
  return {
    kind: 'object',
    members: [...properties].map(([name, property]) => {
      if (!MEMBER_NAME.test(name)) {
        property.refuse('Expected a member name in camel case.');
      }
      return { ...readSchema(property), name, required: required.has(name) };
    }),
  };
};

const readTyped = (place: Place, type: unknown): Shape => {
  switch (type) {
    case 'array': {
      const members = place.members(['type', 'description', 'items', 'maxItems', 'minItems']);
      return {
        items: readShape(place.must(members, 'items')),
        kind: 'array',
        maximumItems: sizeOf(members.get('maxItems')),
        minimumItems: sizeOf(members.get('minItems')),
      };
    }
    case 'boolean': {
      const literals = place.members(['type', 'description', 'enum']).get('enum');
      return literals === undefined ? { kind: 'boolean' } : readLiterals(literals, 'boolean');
    }
    case 'integer':
      return readNumber(place, true);
    case 'null':
      place.members(['type', 'description']);
      return { kind: 'null' };
    case 'number':
      return readNumber(place, false);
    case 'object':
      return readObject(place);
    case 'string':
      return readText(place);
    default:
      return place.refuse('Expected one type, or one type and null.');
  }
};

/** One type, or `["<type>", "null"]`. */
const readType = (place: Place, type: Place): Shape => {
  if (!Array.isArray(type.value)) {
    return readTyped(place, type.value);
  }
  const [first, second, ...others] = type.value;
  if (second !== 'null' || first === 'null' || others.length > 0) {
    return type.refuse('Expected one type, or one type and null.');
  }
  const shape = readTyped(place, first);
  // The listed values are all there is, and null would be one of them.
  return shape.kind === 'literals' ? type.refuse('Expected one type for listed values.') : { kind: 'nullable', shape };
};

const readUnion = (discriminator: Place, choices: readonly Place[]): Shape => {
  const members = discriminator.members(['propertyName', 'mapping']);
  const variants = new Map(
    [...discriminator.must(members, 'mapping').entries()].map(([value, target]) => [
      value,
      target.reference(SCHEMA_REFERENCE),
    ]),
  );
  const described = choices.map((choice) => choice.must(choice.members(['$ref']), '$ref').reference(SCHEMA_REFERENCE));
  if (described.toSorted().join() !== [...variants.values()].toSorted().join()) {
    discriminator.refuse('Expected one value of the tag for each variant.');
  }
  if (variants.has('__proto__')) {
    discriminator.refuse('The client cannot name __proto__ in an object.');
  }
  return { kind: 'union', tag: discriminator.must(members, 'propertyName').text(), variants };
};

const readChoice = (place: Place): Shape => {
  const members = place.members(['oneOf', 'description', 'discriminator']);
  const choices = place.must(members, 'oneOf').items();
  const discriminator = members.get('discriminator');
  if (discriminator !== undefined) {
    return readUnion(discriminator, choices);
  }
  const shapes = choices.map(readShape);
  const others = shapes.filter(({ kind }) => kind !== 'null');
  const [first, second] = others;
  if (first === undefined || shapes.length === 1) {
    return place.refuse('Expected a tagged union, or several choices.');
  }
  if (shapes.length > others.length + 1) {
    return place.refuse(NULL_TWICE);
  }
  const shape: Shape = second === undefined ? first : { choices: others, kind: 'choice' };
  if (shapes.length === others.length) {
    return shape;
  }
  return { kind: 'nullable', shape };
};

const readShape = (place: Place): Shape => {
  const members = place.entries();
  if (members.has('$ref')) {
    place.members(['$ref', 'description']);
    return { kind: 'reference', name: place.must(members, '$ref').reference(SCHEMA_REFERENCE) };
  }
  return members.has('oneOf') ? readChoice(place) : readType(place, place.must(members, 'type'));
};

const readSchema = (place: Place): Schema => ({
  description: textOf(place.entries().get('description')),
  shape: readShape(place),
});

/** A shape and each one inside it. */
const shapesIn = (shape: Shape): readonly Shape[] => {
  switch (shape.kind) {
    case 'array':
      return [shape, ...shapesIn(shape.items)];
    case 'choice':
      return [shape, ...shape.choices.flatMap(shapesIn)];
    case 'nullable':
      return [shape, ...shapesIn(shape.shape)];
    case 'object':
      return [shape, ...shape.members.flatMap((member) => shapesIn(member.shape))];
    case 'table':
      return [shape, ...shapesIn(shape.values)];
    default:
      return [shape];
  }
};

/** The schemas a shape names. */
const namesIn = (shape: Shape): readonly string[] =>
  shapesIn(shape).flatMap((inner) => {
    if (inner.kind === 'reference') {
      return [inner.name];
    }
    return inner.kind === 'union' ? [...inner.variants.values()] : [];
  });

/** The types of the values of a shape. */
export const jsonTypesOf = (shape: Shape, schemas: ReadonlyMap<string, Schema>): readonly JsonType[] => {
  switch (shape.kind) {
    case 'choice':
      return shape.choices.flatMap((choice) => jsonTypesOf(choice, schemas));
    case 'literals':
      return [typeof shape.values[0] === 'boolean' ? 'boolean' : 'text'];
    case 'nullable':
      return [...jsonTypesOf(shape.shape, schemas), 'null'];
    case 'reference': {
      const target = schemas.get(shape.name);
      return target === undefined ? [] : jsonTypesOf(target.shape, schemas);
    }
    case 'itself':
    case 'table':
    case 'union':
      return ['object'];
    default:
      return [shape.kind];
  }
};

/** The one value that each value of this schema has in its tag, if there is one. */
const tagValueOf = (schema: Schema | undefined, tag: string): boolean | string | undefined => {
  const members = schema?.shape.kind === 'object' ? schema.shape.members : [];
  const member = members.find(({ name }) => name === tag);
  const values = member?.required === true && member.shape.kind === 'literals' ? member.shape.values : [];
  return values.length === 1 ? values[0] : undefined;
};

/** The types of the tags of a union: a text, or a boolean. */
const tagTypesOf = ({ tag, variants }: UnionShape, schemas: ReadonlyMap<string, Schema>): ReadonlySet<string> =>
  new Set([...variants.values()].map((name) => typeof tagValueOf(schemas.get(name), tag)));

/** Whether a boolean tells the variants apart, and not the text of one. */
export const hasBooleanTag = (union: UnionShape, schemas: ReadonlyMap<string, Schema>): boolean =>
  tagTypesOf(union, schemas).has('boolean');

const requireVariants = (place: Place, union: UnionShape, schemas: ReadonlyMap<string, Schema>): void => {
  const { tag, variants } = union;
  for (const [value, name] of variants) {
    const given = tagValueOf(schemas.get(name), tag);
    // The mapping of OpenAPI has texts only, so it names a boolean by its text.
    if (given === undefined || String(given) !== value) {
      place.refuse(`Expected ${name} to have ${value} as its ${tag}.`);
    }
  }
  if (tagTypesOf(union, schemas).size > 1) {
    place.refuse(`Expected the ${tag} of each variant to be a text, or of each to be a boolean.`);
  }
};

const requireChoices = (place: Place, { choices }: ChoiceShape, schemas: ReadonlyMap<string, Schema>): void => {
  const types = choices.map((choice) => jsonTypesOf(choice, schemas));
  if (types.some(({ length }) => length !== 1)) {
    place.refuse('Expected one type for each choice.');
  }
  const repeated = types.flat().find((type, index, all) => all.indexOf(type) !== index);
  if (repeated !== undefined) {
    place.refuse(`Expected choices of different types, and two are ${repeated}.`);
  }
};

/** Gives back a shape when the schemas have what it names. */
const settled = (place: Place, shape: Shape, schemas: ReadonlyMap<string, Schema>): Shape => {
  const missing = namesIn(shape).find((name) => !schemas.has(name));
  if (missing !== undefined) {
    return place.refuse(`${missing} is not described.`);
  }
  for (const inner of shapesIn(shape)) {
    // A value that two choices of `oneOf` allow is none of it.
    if (inner.kind === 'nullable' && jsonTypesOf(inner.shape, schemas).includes('null')) {
      place.refuse(NULL_TWICE);
    }
    if (inner.kind === 'choice') {
      requireChoices(place, inner, schemas);
    }
    if (inner.kind === 'union') {
      requireVariants(place, inner, schemas);
    }
  }
  return shape;
};

/** An object can have a list of others like it. In another place its own name would never end. */
const withItself = (name: string, { description, shape }: Schema): Schema => {
  if (shape.kind !== 'object') {
    return { description, shape };
  }
  const members = shape.members.map((member): Member => {
    const items = member.shape.kind === 'array' ? member.shape.items : null;
    return member.shape.kind === 'array' && items?.kind === 'reference' && items.name === name
      ? { ...member, shape: { ...member.shape, items: { kind: 'itself', name } } }
      : member;
  });
  return { description, shape: { kind: 'object', members } };
};

/** Each schema after the ones it names, and in the order of the names otherwise. */
const inOrder = (places: ReadonlyMap<string, Place>): ReadonlyMap<string, Schema> => {
  const ordered = new Map<string, Schema>();
  const visit = (name: string, from: Place, within: readonly string[]): void => {
    if (within.includes(name)) {
      from.refuse(`${name} contains itself.`);
    }
    if (ordered.has(name)) {
      return;
    }
    const place = places.get(name) ?? from.refuse(`${name} is not described.`);
    const schema = withItself(name, readSchema(place));
    for (const other of namesIn(schema.shape)) {
      visit(other, place, [...within, name]);
    }
    settled(place, schema.shape, ordered);
    ordered.set(name, schema);
  };
  for (const [name, place] of [...places].toSorted(([one], [other]) => (one < other ? -1 : 1))) {
    if (!TYPE_NAME.test(name)) {
      place.refuse('Expected a schema name in Pascal case.');
    }
    visit(name, place, []);
  }
  return ordered;
};

const contentOf = (place: Place, members: ReadonlyMap<string, Place>): Place => {
  const content = place.must(members, 'content');
  const json = content.must(content.members(['application/json']), 'application/json');
  return json.must(json.members(['schema']), 'schema');
};

const readResponse = (place: Place): Shape => readShape(contentOf(place, place.members(['description', 'content'])));

/** The answer of a refusal: an object that has an `error`, which is what the client gives. */
const readRefusal = (place: Place, schemas: ReadonlyMap<string, Schema>): Shape => {
  const shape = settled(place, readResponse(place), schemas);
  let named: Shape | undefined = shape;
  while (named?.kind === 'reference') {
    named = schemas.get(named.name)?.shape;
  }
  const members = named?.kind === 'object' ? named.members : [];
  return members.some(({ name, required }) => name === 'error' && required)
    ? shape
    : place.refuse('Expected an object with an error.');
};

const readOperation = (
  path: string,
  place: Place,
  refusals: ReadonlyMap<string, Shape>,
  schemas: ReadonlyMap<string, Schema>,
): Operation => {
  const [, namespace, procedure] =
    OPERATION_PATH.exec(path) ?? place.refuse('Expected /api/v1/<namespace>/<procedure>.');
  const post = place.must(place.members(['post']), 'post');
  const members = post.members(['summary', 'operationId', 'requestBody', 'responses']);
  if (
    namespace === undefined ||
    procedure === undefined ||
    members.get('operationId')?.value !== `${namespace}.${procedure}`
  ) {
    return post.refuse('Expected an operation named after its path.');
  }
  if (namespace === SCHEMAS_MODULE) {
    post.refuse('The module of the schemas has this name.');
  }
  const body = post.must(members, 'requestBody');
  const bodyMembers = body.members(['content', 'required']);
  if (bodyMembers.get('required')?.value !== true) {
    body.refuse('Expected a body that is required.');
  }
  const responses = post.must(members, 'responses');
  const { 200: answered, ...refused } = Object.fromEntries(responses.entries());
  if (answered === undefined) {
    return responses.refuse('Expected 200.');
  }
  if (Object.keys(refused).length === 0) {
    responses.refuse('Expected at least one refusal.');
  }
  return {
    answer: settled(answered, readResponse(answered), schemas),
    namespace,
    path,
    procedure,
    refusals: new Map(
      Object.entries(refused).map(([status, refusal]): [number, Refusal] => {
        if (!STATUS.test(status)) {
          refusal.refuse('Expected the status of a refusal.');
        }
        const shared = refusal.entries().get('$ref');
        if (shared === undefined) {
          return [Number(status), { kind: 'own', shape: readRefusal(refusal, schemas) }];
        }
        refusal.members(['$ref']);
        const name = shared.reference(RESPONSE_REFERENCE);
        return refusals.has(name)
          ? [Number(status), { kind: 'shared', name }]
          : shared.refuse(`${name} is not described.`);
      }),
    ),
    request: settled(body, readShape(contentOf(body, bodyMembers)), schemas),
    summary: post.must(members, 'summary').text(),
  };
};

/** The description in a document, or `UnsupportedDescription`. */
export const readDescription = (document: unknown): Description => {
  const root = new Place(document, '');
  const members = root.members(['openapi', 'info', 'paths', 'components']);
  if (members.get('openapi')?.value !== '3.1.0') {
    root.refuse('Expected OpenAPI 3.1.0.');
  }
  const version = root.must(root.must(members, 'info').entries(), 'version');
  const major = VERSION.exec(version.text())?.[1] ?? version.refuse('Expected a version <major>.<minor>.<patch>.');
  const components = root.must(members, 'components').members(['schemas', 'responses']);
  const schemas = inOrder(components.get('schemas')?.entries() ?? new Map());
  const refusals = new Map(
    [...(components.get('responses')?.entries() ?? [])].map(([name, place]) => {
      if (!TYPE_NAME.test(name) || schemas.has(name)) {
        place.refuse('Expected a name in Pascal case that no schema has.');
      }
      return [name, readRefusal(place, schemas)];
    }),
  );
  return {
    major: Number(major),
    operations: [...root.must(members, 'paths').entries()].map(([path, place]) =>
      readOperation(path, place, refusals, schemas),
    ),
    refusals,
    schemas,
  };
};
