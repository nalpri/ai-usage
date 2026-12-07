/**
 * The one reader of the `AI_USAGE_PERF` benchmark flag. Every process that instruments itself
 * (engine collectors and report assembly, the usage store's session queries, the web server) asks
 * this module, with the environment it owns passed in: report-core never reads `process` itself.
 */
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { type BoundaryIssue, decodeOwned } from './schema-boundary';

const PERF_FLAG_VARIABLE = 'AI_USAGE_PERF';

/** Absent, `''`, `'0'` and `'false'` mean off; `'1'` and `'true'` mean on; nothing else is accepted. */
const PerfFlag = Schema.UndefinedOr(Schema.Literals(['', '0', 'false', '1', 'true']));
const decodePerfFlag = decodeOwned(PerfFlag);

/** `AI_USAGE_PERF` holds a value outside its vocabulary. Names the variable, never the value. */
export class PerfFlagError extends Error {
  override readonly name = 'PerfFlagError';
  readonly variable = PERF_FLAG_VARIABLE;

  /** Decoding issues (paths and messages, never the rejected value). */
  readonly issues: readonly BoundaryIssue[];

  constructor(issues: readonly BoundaryIssue[]) {
    super(`${PERF_FLAG_VARIABLE} must be unset, empty, 0, false, 1 or true.`);
    this.issues = issues;
  }
}

/** Whether benchmark instrumentation is on; throws `PerfFlagError` for an unrecognised value. */
export const perfEnabled = (env: Readonly<Record<string, string | undefined>>): boolean => {
  const decoded = decodePerfFlag(env[PERF_FLAG_VARIABLE]);
  if (Result.isFailure(decoded)) {
    throw new PerfFlagError(decoded.failure);
  }
  return decoded.success === '1' || decoded.success === 'true';
};
