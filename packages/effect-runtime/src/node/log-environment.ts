/**
 * The settings the wide-event sinks read from the environment (`LOG_LEVEL`, `LOG_FORMAT`,
 * `AI_USAGE_LOG_DIR`): an unset variable keeps the default, a set one must be in its vocabulary.
 * Each reader owns its schema (`console-sink.ts`, `resolve-log-dir.ts`); this module owns the one
 * typed refusal they share. effect-runtime does not depend on report-core, so it decodes with
 * `effect/Schema` directly, with the same options as report-core's `decodeOwned`.
 */
import { Result, Schema, SchemaIssue } from 'effect';

export type LogEnvironmentVariable = 'AI_USAGE_LOG_DIR' | 'LOG_FORMAT' | 'LOG_LEVEL';

/** One decoding failure: where and what, never the rejected value. */
export interface LogEnvironmentIssue {
  readonly message: string;
  readonly path: string;
}

/** A log setting holds a value outside its vocabulary. Names the variable, never the value. */
export class LogEnvironmentError extends Error {
  override readonly name = 'LogEnvironmentError';
  readonly variable: LogEnvironmentVariable;

  /** Decoding issues (paths and messages, never the rejected value). */
  readonly issues: readonly LogEnvironmentIssue[];

  constructor(variable: LogEnvironmentVariable, expected: string, issues: readonly LogEnvironmentIssue[]) {
    super(`${variable} must be unset or ${expected}.`);
    this.variable = variable;
    this.issues = issues;
  }
}

// `reportInput` is never enabled, so no formatted message carries the rejected value.
const standardFormatter = SchemaIssue.makeFormatterStandardSchemaV1();

const issuesOf = (issue: SchemaIssue.Issue): readonly LogEnvironmentIssue[] =>
  standardFormatter(issue).issues.map((entry) => ({
    message: entry.message,
    path: (entry.path ?? []).map((segment) => String(typeof segment === 'object' ? segment.key : segment)).join('.'),
  }));

/** A reader of one log setting: `undefined` when unset, the decoded value, or `LogEnvironmentError`. */
export const logEnvironmentReader = <S extends Schema.ConstraintDecoder<string>>(
  variable: LogEnvironmentVariable,
  schema: S,
  expected: string,
): ((env: Readonly<Record<string, string | undefined>>) => S['Type'] | undefined) => {
  const decode = Schema.decodeUnknownResult(schema, { errors: 'all', onExcessProperty: 'error' });
  return (env) => {
    const value = env[variable];
    if (value === undefined) {
      return;
    }
    const decoded = decode(value);
    if (Result.isFailure(decoded)) {
      throw new LogEnvironmentError(variable, expected, issuesOf(decoded.failure.issue));
    }
    return decoded.success;
  };
};
