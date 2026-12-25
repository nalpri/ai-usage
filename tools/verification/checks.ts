import { withDeadline } from './deadline';
import { canonicalJson, type JsonValue } from './digest';
import { assertPublishable } from './evidence';
import type { ReferenceTree } from './reference/materialize';
import type { ReferencePin } from './reference/pin';
import { errorCode, errorMessage, VerificationRefusal } from './refusal';
import type { ReceiptIdentity } from './register/records';

/**
 * `fail` is a statement about the product or about a control that did not fire. `invalid` is a statement
 * about the harness: it reached no verdict. The two are never merged.
 */
export type CheckVerdict = 'fail' | 'invalid' | 'pass';

export interface CheckReport {
  /** Compact and synthetic: counts, identities, digests. Never a host path or a raw log. */
  readonly evidence?: JsonValue;
  /** Stable and machine-readable. */
  readonly reason: string;
  readonly verdict: CheckVerdict;
}

export interface CheckContext {
  /** What the evidence of the packet rests on. */
  readonly identity: ReceiptIdentity;
  readonly pin: ReferencePin;
  /** A clone that holds the pinned commit. Only its Git objects are read. */
  readonly repository: string;
  /** Owned by one check, removed after it. */
  readonly temporaryDirectory: string;
  /** The materialized reference, verified once per run before its first use. */
  readonly tree: () => Promise<ReferenceTree>;
  /** The same reference with its production web build, under the same rule. */
  readonly webTree: () => Promise<ReferenceTree>;
}

export interface Check {
  /** The faults of `faults/` that it puts in, by their names. */
  readonly faults?: readonly string[];
  readonly id: string;
  /** It repeats at length what other checks sample, or it depends on real time. A fast run leaves it out. */
  readonly isLeftOutOfFastRun?: true;
  /** A challenge injects one fault and passes only when the named detector rejects it. */
  readonly kind: 'challenge' | 'requirement';
  readonly run: (context: CheckContext) => Promise<CheckReport>;
  /** The scenario that it holds the reference to, by its name. */
  readonly scenario?: string;
  /** Past this, the check is given up without a verdict. */
  readonly timeoutMs?: number;
}

const DEFAULT_CHECK_TIMEOUT_MS = 120_000;

export const passed = (reason: string, evidence?: JsonValue): CheckReport =>
  evidence === undefined ? { reason, verdict: 'pass' } : { evidence, reason, verdict: 'pass' };

export const failed = (reason: string, evidence?: JsonValue): CheckReport =>
  evidence === undefined ? { reason, verdict: 'fail' } : { evidence, reason, verdict: 'fail' };

/** A rejection as a detector reports it: a stable code and, when it names one, the exact thing rejected. */
export interface Rejection {
  readonly code: string;
  readonly identity?: string;
}

const asRecord = (value: JsonValue | undefined): Record<string, JsonValue> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? { ...(value as Record<string, JsonValue>) }
    : {};

const sameRejection = (expected: Rejection, observed: Rejection): boolean =>
  expected.code === observed.code && (expected.identity === undefined || expected.identity === observed.identity);

/** What must reject a fault: one rejection, or a set of them when several detectors are right to. */
export type Expected = readonly Rejection[] | Rejection;

const requiredOf = (expected: Expected): readonly Rejection[] =>
  Array.isArray(expected) ? (expected as readonly Rejection[]) : [expected as Rejection];

const describeExpected = (expected: Expected): JsonValue =>
  Array.isArray(expected)
    ? requiredOf(expected).map((rejection) => ({ ...rejection }))
    : { ...(expected as Rejection) };

/**
 * The rule of every negative control: silence fails, and so does a rejection for another reason. An
 * unrelated crash therefore cannot stand in for the detector under test.
 */
export const judgeChallenge = (expected: Expected, observed: readonly Rejection[]): CheckReport => {
  const required = requiredOf(expected);
  const evidence = {
    expected: describeExpected(expected),
    observed: observed.slice(0, 10).map((rejection) => ({ ...rejection })),
  };
  if (observed.length === 0) {
    return failed('challenge.not-detected', evidence);
  }
  // Exactly those: a fault reported twice, or beside another rejection, is not the detection it claims to be.
  const unmatched = [...observed];
  const areAllMatched = required.every((wanted) => {
    const index = unmatched.findIndex((rejection) => sameRejection(wanted, rejection));
    unmatched.splice(index, index < 0 ? 0 : 1);
    return index >= 0;
  });
  return areAllMatched && unmatched.length === 0
    ? passed('challenge.detected', evidence)
    : failed('challenge.wrong-reason', evidence);
};

/** The refusal `run` throws, as a rejection. Any other error is a crash and is left to propagate. */
export const refusalOf = async (run: () => Promise<unknown>): Promise<Rejection[]> => {
  try {
    await run();
    return [];
  } catch (error) {
    if (error instanceof VerificationRefusal) {
      return [{ code: error.code }];
    }
    throw error;
  }
};

const describeError = (error: unknown): { readonly detail: string; readonly report: CheckReport } => {
  if (error instanceof VerificationRefusal) {
    return {
      detail: error.detail ?? '',
      report: { evidence: { message: error.message }, reason: error.code, verdict: 'invalid' },
    };
  }
  // The message of an arbitrary error may hold a host path, so only its name and code are recorded.
  const evidence = { code: errorCode(error) ?? null, name: error instanceof Error ? error.name : typeof error };
  return {
    detail: errorMessage(error),
    report: { evidence, reason: 'harness.unexpected-error', verdict: 'invalid' },
  };
};

/** Where a person reads what a report leaves out. What is private is for a terminal alone: a log would keep it. */
export type Diagnose = (detail: string, isPrivate?: boolean) => void;

/** The message of a refusal may quote its input. One that may not be published is said to be missing. */
export const withheldIfPrivate = <Report extends { readonly evidence?: JsonValue }>(
  report: Report,
  onDiagnostic: Diagnose,
): Report => {
  try {
    assertPublishable('The report', report.evidence ?? null);
    return report;
  } catch {
    onDiagnostic(canonicalJson(report.evidence ?? null), true);
    return { ...report, evidence: { message: 'Withheld: it names something private. Only a terminal shows it.' } };
  }
};

/** `onDiagnostic` receives what a person needs to diagnose the check and a receipt must not hold. */
export const runCheck = async (
  check: Check,
  context: CheckContext,
  onDiagnostic: Diagnose = () => undefined,
): Promise<CheckReport> => {
  try {
    const expired: CheckReport = { reason: 'harness.check-timeout', verdict: 'invalid' };
    const report = await withDeadline(check.run(context), check.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS, expired);
    assertPublishable(`The evidence of ${check.id}`, report.evidence ?? null);
    return report;
  } catch (error) {
    const { detail, report } = describeError(error);
    if (detail !== '') {
      onDiagnostic(detail);
    }
    return withheldIfPrivate(report, onDiagnostic);
  }
};

/** Several faults under one check: each must be detected for its own reason. The first miss is reported. */
export const judgeChallenges = (
  outcomes: readonly {
    readonly expected: Expected;
    readonly fault: string;
    readonly observed: readonly Rejection[];
    /** Where each rejection was found, told with a fault that was not detected as expected. */
    readonly places?: Readonly<Record<string, string>>;
  }[],
): CheckReport => {
  const reports = outcomes.map(({ expected, fault, observed, places }) => ({
    fault,
    places,
    report: judgeChallenge(expected, observed),
  }));
  const missed = reports.find(({ report }) => report.verdict !== 'pass');
  if (missed !== undefined) {
    const { fault, places, report } = missed;
    return failed(report.reason, {
      fault,
      ...asRecord(report.evidence),
      ...(places === undefined ? {} : { places }),
    });
  }
  if (reports.length === 0) {
    return failed('challenge.no-fault-injected');
  }
  return passed('challenge.detected', {
    faults: outcomes.map(({ expected, fault }) => ({ detectedAs: describeExpected(expected), fault })),
  });
};
