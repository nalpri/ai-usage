/**
 * The usage engine's closed startup diagnostic, the one stderr line a process that launched the
 * engine may relay:
 *
 *   usage-engine startupFailureKind=<kind>[ startupPhase=<phase>][ startupReason=<reason>]
 *
 * The engine writes it when it fails to start or to complete a `once` command; the CLI reads it
 * back from a foreground engine's stderr. Every field is a closed public vocabulary (never derived
 * from an error message), so the parser accepts only the three kinds, lowercase kebab-case tokens
 * of bounded length, and this exact field order and spacing. Any other line is not a diagnostic.
 */

export const usageEngineStartupFailureKinds = ['command-failure', 'startup-failure', 'writer-lock-contended'] as const;

/** `command-failure`: a `once` run whose runtime started, then failed (design decision 9 of plan 159). */
export type UsageEngineStartupFailureKind = (typeof usageEngineStartupFailureKinds)[number];

export interface UsageEngineStartupDiagnosticFields {
  readonly kind: UsageEngineStartupFailureKind;
  readonly phase?: string;
  readonly reason?: string;
}

const LINE_PREFIX = 'usage-engine ';
const MAX_TOKEN_LENGTH = 64;
const TOKEN = `[a-z][a-z0-9-]{0,${MAX_TOKEN_LENGTH - 1}}`;
const LINE_PATTERN = new RegExp(
  `^${LINE_PREFIX}startupFailureKind=(${usageEngineStartupFailureKinds.join('|')})(?: startupPhase=(${TOKEN}))?(?: startupReason=(${TOKEN}))?$`,
);

/** The longest line the parser accepts: the longest kind with a phase and a reason of the longest token. */
export const USAGE_ENGINE_STARTUP_DIAGNOSTIC_MAX_LENGTH =
  `${LINE_PREFIX}startupFailureKind=writer-lock-contended startupPhase= startupReason=`.length + 2 * MAX_TOKEN_LENGTH;

/** The fields part of the line, `startupFailureKind=<kind>[ startupPhase=<phase>][ startupReason=<reason>]`. */
export const usageEngineStartupDiagnosticFieldsText = ({
  kind,
  phase,
  reason,
}: UsageEngineStartupDiagnosticFields): string =>
  `startupFailureKind=${kind}${phase === undefined ? '' : ` startupPhase=${phase}`}${reason === undefined ? '' : ` startupReason=${reason}`}`;

/** The whole line, without its newline. */
export const formatUsageEngineStartupDiagnostic = (fields: UsageEngineStartupDiagnosticFields): string =>
  `${LINE_PREFIX}${usageEngineStartupDiagnosticFieldsText(fields)}`;

const isStartupFailureKind = (value: string | undefined): value is UsageEngineStartupFailureKind =>
  usageEngineStartupFailureKinds.some((kind) => kind === value);

/** The fields of one line (without its newline), or `undefined` when the line is not a diagnostic. */
export const parseUsageEngineStartupDiagnostic = (line: string): UsageEngineStartupDiagnosticFields | undefined => {
  if (line.length > USAGE_ENGINE_STARTUP_DIAGNOSTIC_MAX_LENGTH) {
    return;
  }
  const match = LINE_PATTERN.exec(line);
  const kind = match?.[1];
  if (match === null || !isStartupFailureKind(kind)) {
    return;
  }
  const [, , phase, reason] = match;
  return {
    kind,
    ...(phase === undefined ? {} : { phase }),
    ...(reason === undefined ? {} : { reason }),
  };
};
