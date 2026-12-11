/**
 * The one decoding policy of this repository's boundaries (ADR 0106). Every decode of a format this
 * repository owns goes through `decodeOwned` or `contractSchema`; no call site passes its own parse
 * options. This module imports only the validation modules of `effect`, never its runtime.
 */
import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import type * as SchemaAST from 'effect/SchemaAST';
import * as SchemaGetter from 'effect/SchemaGetter';
import * as SchemaIssue from 'effect/SchemaIssue';
import * as SchemaTransformation from 'effect/SchemaTransformation';

/** Formats this repository owns: unknown keys rejected, every issue collected. */
export const ownedFormat = { errors: 'all', onExcessProperty: 'error' } as const satisfies SchemaAST.ParseOptions;

/** Formats another tool owns (gh, acli): extra keys are expected drift. */
export const foreignFormat = { errors: 'all', onExcessProperty: 'ignore' } as const satisfies SchemaAST.ParseOptions;

/** One decoding failure: where (`a.b.0`, `''` for the root) and what, never the rejected value. */
export interface BoundaryIssue {
  readonly message: string;
  readonly path: string;
}

// `reportInput` is never enabled, so no formatted message carries an input value (paths, prompts, tokens).
const standardFormatter = SchemaIssue.makeFormatterStandardSchemaV1();

const pathText = (path: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined): string =>
  (path ?? []).map((segment) => String(typeof segment === 'object' ? segment.key : segment)).join('.');

/** Flattens an Effect issue tree into ordered `{ path, message }` entries. */
export const boundaryIssues = (issue: SchemaIssue.Issue): readonly BoundaryIssue[] =>
  standardFormatter(issue).issues.map((entry) => ({ message: entry.message, path: pathText(entry.path) }));

const maxBoundaryMessageCharacters = 512;

/**
 * The message of a converted parser's failure: `<label>: <path> <message>` from the first issue, cut
 * to 512 characters. Tests assert the label, the class, the reason and the issue path, never the
 * wording Effect gives the issue.
 */
export const boundaryFailureMessage = (label: string, issues: readonly BoundaryIssue[]): string => {
  const first = issues[0];
  const text = first === undefined ? label : `${label}: ${first.path === '' ? '(root)' : first.path} ${first.message}`;
  return text.length <= maxBoundaryMessageCharacters ? text : `${text.slice(0, maxBoundaryMessageCharacters - 1)}…`;
};

const decodeWith =
  <S extends Schema.ConstraintDecoder<unknown>>(schema: S, options: SchemaAST.ParseOptions) =>
  (input: unknown): Result.Result<S['Type'], readonly BoundaryIssue[]> => {
    const decoded = Schema.decodeUnknownResult(schema, options)(input);
    return Result.isSuccess(decoded)
      ? Result.succeed(decoded.success)
      : Result.fail(boundaryIssues(decoded.failure.issue));
  };

/** Decodes a format this repository owns: unknown keys are an issue, every issue is reported. */
export const decodeOwned = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
): ((input: unknown) => Result.Result<S['Type'], readonly BoundaryIssue[]>) => decodeWith(schema, ownedFormat);

/** Decodes a format another tool owns: unknown keys are dropped, every issue is reported. */
export const decodeForeign = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
): ((input: unknown) => Result.Result<S['Type'], readonly BoundaryIssue[]>) => decodeWith(schema, foreignFormat);

/**
 * Exposes a schema to Standard Schema consumers (oRPC) with the owned parse options. The ONLY caller
 * of `Schema.toStandardSchemaV1`: that call writes `~standard` onto its argument, and a later call on
 * the same schema returns it unchanged, so the first call's options win silently.
 */
export const contractSchema = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
  Schema.toStandardSchemaV1(schema, { parseOptions: ownedFormat });

/**
 * A stored-fact guard: decodes the type side with unknown keys rejected and returns only whether it
 * succeeded. The caller keeps (and hashes) its original object, never a decoded copy. `Schema.is`
 * is not a substitute: it runs with the default options and ignores excess keys.
 */
export const storedGuard = <S extends Schema.Top>(schema: S): ((input: unknown) => input is S['Type']) => {
  const decode = Schema.decodeUnknownExit(Schema.toType(schema) as unknown as Schema.ConstraintDecoder<S['Type']>, {
    onExcessProperty: 'error',
  });
  return (input: unknown): input is S['Type'] => Exit.isSuccess(decode(input));
};

/**
 * The values `schema` accepts, decoded to what `build` makes of them: a parser's own normalization
 * (canonical instants, absent values read as `null`, its key order), so a contract and the parser answer
 * with the same value. For decoding only. Encoding is refused (`forbiddenEncoding`): nothing writes a
 * normalized value back. The type side checks only that the value is an object, so `Schema.is` or
 * `Schema.toType` on the result decide nothing: checking the built value again would run `schema` a
 * second time on every read, for a value `build` made from one `schema` already accepted.
 */
export const normalizedBy = <Stored extends Schema.Top, Normalized extends object>(
  schema: Stored,
  build: (value: Stored['Type']) => Normalized,
  expected: string,
) =>
  schema.pipe(
    Schema.decodeTo(
      Schema.declare((value: unknown): value is Normalized => typeof value === 'object' && value !== null, {
        expected,
      }),
      SchemaTransformation.makeTransformation({
        decode: SchemaGetter.transform<Normalized, Stored['Type']>(build),
        encode: SchemaGetter.forbiddenEncoding,
      }),
    ),
  );

const utf8 = new TextEncoder();

/** A UTF-8 byte bound (not a UTF-16 length): `'éé'` is 4 bytes. */
export const utf8MaxBytes = (maximum: number): SchemaAST.Filter<string> =>
  Schema.makeFilter<string>((value) => utf8.encode(value).byteLength <= maximum, {
    expected: `a string of at most ${maximum} UTF-8 bytes`,
  });

/**
 * The exact empty object: `{}` and nothing else. Never `Schema.Struct({})`, which accepts any
 * non-nullish value (extra keys, arrays, strings) even with unknown keys rejected.
 */
export const EmptyObject = Schema.Record(Schema.String, Schema.Never);

/**
 * Temporary bridge to a hand parser not converted yet (plan 148 decision 9): succeeds with the
 * parser's output, maps any throw to one issue carrying `message` (never the input or the thrown text).
 */
export const handParser = <T>(parse: (input: unknown) => T, message: string) =>
  Schema.declareConstructor<T>()([], () => (input: unknown) => {
    try {
      return Exit.succeed(parse(input));
    } catch {
      return Exit.fail(new SchemaIssue.InvalidValue({ message }));
    }
  });
