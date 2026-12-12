/**
 * The decoding policy of the skills input parsers.
 *
 * A deliberate copy of the policy in `packages/report-core/src/schema-boundary.ts` (ADR 0106): this
 * package may import no workspace package (`tools/check-package-boundaries.ts`), so it cannot use that
 * module. Only `foreignFormat` is copied: every skills input parser has always dropped unknown keys at
 * every level, and `parseSkillConfigInput` also reads the operator's persisted config, which must never
 * be accepted less than before. This module imports only the validation modules of `effect`.
 */
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import type * as SchemaAST from 'effect/SchemaAST';
import * as SchemaIssue from 'effect/SchemaIssue';

/** Unknown keys are dropped, never refused; every issue is collected. */
export const foreignFormat = { errors: 'all', onExcessProperty: 'ignore' } as const satisfies SchemaAST.ParseOptions;

// `reportInput` is never enabled, so no formatted message carries an input value (paths, skill text).
const standardFormatter = SchemaIssue.makeFormatterStandardSchemaV1();

const subjectlessPrefix = 'must ';

/**
 * The message of the first issue, as the hand parsers wrote it. A schema message that starts with
 * "must " names no subject: the field path (`targets.codex.kind`), or `label` at the root, goes in
 * front of it. Any other message is already a whole sentence (`target id must be lowercase kebab-case`).
 */
const failureMessage = (label: string, issue: SchemaIssue.Issue): string => {
  const first = standardFormatter(issue).issues[0];
  if (first === undefined) {
    return `${label} is invalid`;
  }
  if (!first.message.startsWith(subjectlessPrefix)) {
    return first.message;
  }
  const path = (first.path ?? [])
    .map((segment) => String(typeof segment === 'object' && segment !== null ? segment.key : segment))
    .join('.');
  return `${path === '' ? label : path} ${first.message}`;
};

/**
 * Decodes with `foreignFormat` and throws a plain `Error` carrying the first issue's message, the
 * failure contract every skills input parser has kept since before Effect Schema.
 */
export const decodeOrThrow = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  label: string,
): ((input: unknown) => S['Type']) => {
  const decode = Schema.decodeUnknownResult(schema, foreignFormat);
  return (input) => {
    const decoded = decode(input);
    if (Result.isSuccess(decoded)) {
      return decoded.success;
    }
    throw new Error(failureMessage(label, decoded.failure.issue));
  };
};

/**
 * One message for a field that is missing or of the wrong type. Apply it to the base schema, before
 * any `.check`: annotating a checked schema replaces the message of its last check instead.
 */
export const required = <S extends Schema.Top>(schema: S, message: string): S['Rebuild'] =>
  schema.annotate({ message }).annotateKey({ messageMissingKey: message });

/**
 * A field that may be absent or `undefined`, as the hand parsers allowed; a value of the wrong type
 * gets `message`. The decoded `undefined` is removed by `withoutUndefined`.
 */
export const optionalField = <S extends Schema.Top>(schema: S, message: string) =>
  Schema.optionalKey(Schema.UndefinedOr(schema).annotate({ message }));

type WithoutUndefined<T> = { [K in keyof T]: Exclude<T[K], undefined> };

/** A fresh object without the keys whose value is `undefined`: a present `undefined` reads as absent. */
export const withoutUndefined = <T extends object>(value: T): WithoutUndefined<T> =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as WithoutUndefined<T>;

const nonEmptyStringMessage = 'must be a non-empty string';

/** A string whose trimmed text is not empty; the text itself is kept untrimmed. */
export const NonEmptyString = required(Schema.String, nonEmptyStringMessage).check(
  Schema.makeFilter((value: string) => value.trim().length > 0, { message: nonEmptyStringMessage }),
);

export const parseBoolean = (value: unknown, label: string): boolean => {
  if (typeof value !== 'boolean') {
    throw new Error(`${label} must be a boolean`);
  }
  return value;
};

export const parseRequiredNonEmptyString = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
};
