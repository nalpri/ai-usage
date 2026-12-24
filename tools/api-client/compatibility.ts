import {
  type ArrayShape,
  type Description,
  type JsonType,
  jsonTypesOf,
  type NumberShape,
  type ObjectShape,
  type Refusal,
  type Shape,
  type TextShape,
  type UnionShape,
} from './description';

/**
 * Whether a page written for one description can go on with a server of another: the server must accept each request
 * the page may send, and the page must accept each answer the server may give. A page refuses what its own description
 * lacks, a new member included, so an answer may only become narrower and a request only wider.
 */

/** One side of an exchange, with the schemas its references name. */
interface Side {
  readonly of: Description;
  readonly shape: Shape;
}

const resolved = ({ of, shape }: Side): Side => {
  const schema = shape.kind === 'reference' ? of.schemas.get(shape.name) : undefined;
  return schema === undefined ? { of, shape } : resolved({ of, shape: schema.shape });
};

/** The shape that a side has for each JSON type it allows: the values of two types are never the same. */
const byType = (side: Side): ReadonlyMap<JsonType, Side> => {
  const { of, shape } = resolved(side);
  switch (shape.kind) {
    case 'choice':
      return new Map(shape.choices.flatMap((choice) => [...byType({ of, shape: choice })]));
    case 'nullable':
      return new Map([...byType({ of, shape: shape.shape }), ['null', { of, shape: { kind: 'null' } }]]);
    default:
      return new Map(jsonTypesOf(shape, of.schemas).map((type) => [type, { of, shape }]));
  }
};

const isTextFree = (shape: TextShape): boolean =>
  shape.format === null && shape.pattern === null && shape.maximumLength === null && shape.minimumLength === null;

/** Whether each value under one upper bound is under the other. No bound is null. */
const isUnder = (given: number | null, accepted: number | null): boolean =>
  accepted === null || (given !== null && given <= accepted);

const isOver = (given: number | null, accepted: number | null): boolean =>
  accepted === null || (given !== null && given >= accepted);

const numberProblems = (given: NumberShape, accepted: NumberShape, at: string): readonly string[] => {
  // A bound that a value may equal, and one that it may not.
  const least = Math.max(given.minimum ?? Number.NEGATIVE_INFINITY, given.above ?? Number.NEGATIVE_INFINITY);
  const isLeastGiven = given.minimum === least && given.above !== least;
  const isOverMinimum = accepted.minimum === null || least >= accepted.minimum;
  const isAbove = accepted.above === null || (isLeastGiven ? least > accepted.above : least >= accepted.above);
  return isOverMinimum && isAbove && isUnder(given.maximum, accepted.maximum) && (given.whole || !accepted.whole)
    ? []
    : [`${at}: a number out of the bounds that are accepted`];
};

const textProblems = (given: TextShape, accepted: TextShape, at: string): readonly string[] =>
  (accepted.pattern === null || accepted.pattern === given.pattern) &&
  (accepted.format === null || accepted.format === given.format) &&
  isUnder(given.maximumLength, accepted.maximumLength) &&
  isOver(given.minimumLength, accepted.minimumLength)
    ? []
    : [`${at}: a text that is not accepted`];

const arrayProblems = (
  given: Side & { shape: ArrayShape },
  accepted: Side & { shape: ArrayShape },
  at: string,
): readonly string[] => [
  ...(isUnder(given.shape.maximumItems, accepted.shape.maximumItems) ? [] : [`${at}: more items than are accepted`]),
  // Each list has at least no item.
  ...(isOver(given.shape.minimumItems ?? 0, accepted.shape.minimumItems)
    ? []
    : [`${at}: fewer items than are accepted`]),
  ...problems({ of: given.of, shape: given.shape.items }, { of: accepted.of, shape: accepted.shape.items }, `${at}[]`),
];

const objectProblems = (
  given: Side & { shape: ObjectShape },
  accepted: Side & { shape: ObjectShape },
  at: string,
): readonly string[] => {
  const members = new Map(given.shape.members.map((member) => [member.name, member]));
  const known = new Map(accepted.shape.members.map((member) => [member.name, member]));
  return [
    ...accepted.shape.members
      .filter((member) => member.required && members.get(member.name)?.required !== true)
      .map((member) => `${at}.${member.name}: left out, and it is required`),
    ...given.shape.members.flatMap((member) => {
      const counterpart = known.get(member.name);
      return counterpart === undefined
        ? [`${at}.${member.name}: a member that is not accepted`]
        : problems(
            { of: given.of, shape: member.shape },
            { of: accepted.of, shape: counterpart.shape },
            `${at}.${member.name}`,
          );
    }),
  ];
};

const unionProblems = (
  given: Side & { shape: UnionShape },
  accepted: Side & { shape: UnionShape },
  at: string,
): readonly string[] => {
  if (given.shape.tag !== accepted.shape.tag) {
    return [`${at}: variants told apart by ${given.shape.tag}, not by ${accepted.shape.tag}`];
  }
  return [...given.shape.variants].flatMap(([value, name]) => {
    const counterpart = accepted.shape.variants.get(value);
    return counterpart === undefined
      ? [`${at}: the variant ${value} is not accepted`]
      : problems(
          { of: given.of, shape: { kind: 'reference', name } },
          { of: accepted.of, shape: { kind: 'reference', name: counterpart } },
          `${at}(${value})`,
        );
  });
};

const literalProblems = (values: readonly (boolean | string)[], accepted: Shape, at: string): readonly string[] => {
  const isAccepted = (value: boolean | string): boolean => {
    switch (accepted.kind) {
      case 'boolean':
        return typeof value === 'boolean';
      case 'literals':
        return accepted.values.includes(value);
      case 'text':
        return typeof value === 'string' && isTextFree(accepted);
      default:
        return false;
    }
  };
  return values.filter((value) => !isAccepted(value)).map((value) => `${at}: the value ${value} is not accepted`);
};

/** What `given` allows and `accepted` refuses, of the one JSON type that both have. */
const problemsOfOneType = (
  { of: givenBy, shape: given }: Side,
  { of: acceptedBy, shape: accepted }: Side,
  at: string,
): readonly string[] => {
  if (given.kind === 'literals') {
    return literalProblems(given.values, accepted, at);
  }
  if (given.kind === 'array' && accepted.kind === 'array') {
    return arrayProblems({ of: givenBy, shape: given }, { of: acceptedBy, shape: accepted }, at);
  }
  if (given.kind === 'number' && accepted.kind === 'number') {
    return numberProblems(given, accepted, at);
  }
  if (given.kind === 'object' && accepted.kind === 'object') {
    return objectProblems({ of: givenBy, shape: given }, { of: acceptedBy, shape: accepted }, at);
  }
  if (given.kind === 'table' && accepted.kind === 'table') {
    return problems({ of: givenBy, shape: given.values }, { of: acceptedBy, shape: accepted.values }, `${at}{}`);
  }
  if (given.kind === 'text' && accepted.kind === 'text') {
    return textProblems(given, accepted, at);
  }
  if (given.kind === 'union' && accepted.kind === 'union') {
    return unionProblems({ of: givenBy, shape: given }, { of: acceptedBy, shape: accepted }, at);
  }
  return given.kind === accepted.kind ? [] : [`${at}: ${given.kind} is not accepted, ${accepted.kind} is`];
};

/** What `given` allows and `accepted` refuses. */
const problems = (given: Side, accepted: Side, at: string): readonly string[] => {
  const known = byType(accepted);
  return [...byType(given)].flatMap(([type, side]) => {
    const counterpart = known.get(type);
    if (counterpart === undefined) {
      return [`${at}: ${type} is not accepted, ${[...known.keys()].join(' or ')} is`];
    }
    return problemsOfOneType(side, counterpart, at);
  });
};

const refusalSide = (of: Description, refusal: Refusal | undefined): Side | null => {
  const shape = refusal?.kind === 'shared' ? of.refusals.get(refusal.name) : refusal?.shape;
  return shape === undefined ? null : { of, shape };
};

/** What a page written for `before` can no longer do with a server of `after`. */
export const incompatibilities = (before: Description, after: Description): readonly string[] => {
  const operations = new Map(after.operations.map((operation) => [operation.path, operation]));
  return before.operations.flatMap((old) => {
    const operation = operations.get(old.path);
    if (operation === undefined) {
      return [`${old.path}: removed`];
    }
    return [
      ...problems({ of: before, shape: old.request }, { of: after, shape: operation.request }, `${old.path} request`),
      ...problems({ of: after, shape: operation.answer }, { of: before, shape: old.answer }, `${old.path} answer`),
      ...[...operation.refusals].flatMap(([status, refusal]) => {
        const given = refusalSide(after, refusal);
        const accepted = refusalSide(before, old.refusals.get(status));
        if (given === null || accepted === null) {
          return [`${old.path} ${status}: a status that is not accepted`];
        }
        return problems(given, accepted, `${old.path} ${status}`);
      }),
    ];
  });
};
