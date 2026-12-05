import { Cause, Exit, Option } from 'effect';
import type { BoundaryClassification, BoundaryOutcome, SanitizedTaggedError } from './model';
import { isClosedVocabularyOperation, scrubApprovedPublicString } from './sanitize';

/**
 * How one error class projects into the closed-vocabulary error slot. Each named field must hold a
 * code-owned constant or union, never a path, SQL text or free text: the projection still checks
 * every value against a closed pattern and omits one that fails it.
 */
export interface FailureCauseRule {
  readonly operationField?: string;
  readonly reasonField?: string;
  /** The error only wraps another one: the projection follows its own `cause` instead. */
  readonly wrapsCause?: true;
}

/** Keyed by own `_tag`, else by the error's `name`. The application owns the table (ADR 0014). */
export type FailureCauseRules = ReadonlyMap<string, FailureCauseRule>;

export interface TaggedErrorPolicy {
  readonly allowedTags: ReadonlySet<string>;
  /** Projects a failure the allowlist does not name; without it such failures carry no error. */
  readonly causeRules?: FailureCauseRules;
  readonly interruptedTags?: ReadonlySet<string>;
}

const UNCLASSIFIED: SanitizedTaggedError = { tag: 'unclassified' };
const MAX_WRAPPED_CAUSE_DEPTH = 4;
const REASON_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
// Node errno codes and SQLite result codes: the only reasons read from a value no rule describes.
const SYSTEM_CODE_PATTERN = /^(?:E[A-Z0-9]{2,15}|SQLITE_[A-Z_]{1,40})$/;

const readOwnValue = (value: object, key: string): unknown => {
  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor && 'value' in descriptor) {
      return descriptor.value;
    }
  } catch {
    // Hostile proxies must not throw into classification.
  }
};

const readOwnString = (value: object, key: string): string | undefined => {
  const field = readOwnValue(value, key);
  return typeof field === 'string' ? field : undefined;
};

// `name` is a prototype property on Error subclasses, so it is the one field read through `get`.
const readName = (value: object): string | undefined => {
  try {
    const name: unknown = (value as { readonly name?: unknown }).name;
    return typeof name === 'string' ? name : undefined;
  } catch {
    // A throwing accessor or hostile proxy leaves the value unclassified.
  }
};

const matchFailureCauseRule = (
  value: unknown,
  rules: FailureCauseRules,
): { readonly rule: FailureCauseRule; readonly tag: string; readonly value: object } | undefined => {
  if (typeof value !== 'object' || value === null) {
    return;
  }
  const ownTag = readOwnString(value, '_tag');
  const tag = ownTag !== undefined && rules.has(ownTag) ? ownTag : readName(value);
  const rule = tag === undefined ? undefined : rules.get(tag);
  return tag === undefined || rule === undefined ? undefined : { rule, tag, value };
};

const systemCodeOfCause = (value: object): string | undefined => {
  const cause = readOwnValue(value, 'cause');
  if (typeof cause !== 'object' || cause === null) {
    return;
  }
  const code = readOwnString(cause, 'code');
  return code !== undefined && SYSTEM_CODE_PATTERN.test(code) ? code : undefined;
};

const projectMatchedCause = (matched: {
  readonly rule: FailureCauseRule;
  readonly tag: string;
  readonly value: object;
}): SanitizedTaggedError => {
  const { rule, tag, value } = matched;
  const operation = rule.operationField === undefined ? undefined : readOwnString(value, rule.operationField);
  const declaredReason = rule.reasonField === undefined ? undefined : readOwnString(value, rule.reasonField);
  const reason =
    declaredReason !== undefined && REASON_PATTERN.test(declaredReason) ? declaredReason : systemCodeOfCause(value);
  return {
    tag,
    ...(reason === undefined ? {} : { code: reason }),
    ...(isClosedVocabularyOperation(operation) ? { operation } : {}),
  };
};

// Follows own `cause` from a wrapper, at most MAX_WRAPPED_CAUSE_DEPTH hops and never into a value
// already visited, to the first cause a non-wrapper rule classifies.
const projectWrappedCause = (wrapper: object, rules: FailureCauseRules): SanitizedTaggedError | undefined => {
  const visited = new Set<unknown>([wrapper]);
  let current = wrapper;
  for (let depth = 0; depth < MAX_WRAPPED_CAUSE_DEPTH; depth++) {
    const next = readOwnValue(current, 'cause');
    if (visited.has(next)) {
      return;
    }
    visited.add(next);
    const matched = matchFailureCauseRule(next, rules);
    if (matched === undefined) {
      return;
    }
    if (matched.rule.wrapsCause !== true) {
      return projectMatchedCause(matched);
    }
    current = matched.value;
  }
};

/**
 * Projects a failure value into the closed-vocabulary error slot: a rule-table tag, an operation
 * and a reason, each checked against a closed pattern. It never reads `message`, `stack`, `path`,
 * `sql` or any field a rule does not name, and anything else projects to `unclassified`. A wrapper
 * whose cause chain ends unclassified projects to its own tag alone.
 */
export const projectFailureCause = (value: unknown, rules: FailureCauseRules): SanitizedTaggedError => {
  const matched = matchFailureCauseRule(value, rules);
  if (matched === undefined) {
    return UNCLASSIFIED;
  }
  if (matched.rule.wrapsCause !== true) {
    return projectMatchedCause(matched);
  }
  return projectWrappedCause(matched.value, rules) ?? { tag: matched.tag };
};

export const sanitizeAllowedTaggedError = (
  value: unknown,
  allowedTags: ReadonlySet<string>,
): SanitizedTaggedError | null => {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const tag = readOwnString(value, '_tag');
  if (tag === undefined || !allowedTags.has(tag)) {
    return null;
  }
  const code = readOwnString(value, 'code');
  const publicMessage = readOwnString(value, 'publicMessage');
  return {
    tag,
    ...(code === undefined ? {} : { code }),
    ...(publicMessage === undefined ? {} : { message: scrubApprovedPublicString(publicMessage) }),
  };
};

const projectWithCauseRules = (value: unknown, policy: TaggedErrorPolicy | undefined): SanitizedTaggedError | null =>
  policy?.causeRules === undefined ? null : projectFailureCause(value, policy.causeRules);

export const classifyExit = <A, E>(
  exit: Exit.Exit<A, E>,
  taggedErrorPolicy?: TaggedErrorPolicy,
): BoundaryClassification => {
  if (Exit.isSuccess(exit)) {
    return { outcome: 'success', error: null };
  }

  const failure = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
  if (failure !== undefined) {
    const tagged =
      taggedErrorPolicy === undefined ? null : sanitizeAllowedTaggedError(failure, taggedErrorPolicy.allowedTags);
    if (tagged !== null && taggedErrorPolicy?.interruptedTags?.has(tagged.tag)) {
      return { outcome: 'interrupted', error: tagged };
    }
    return {
      outcome: 'failure',
      error: tagged ?? projectWithCauseRules(failure, taggedErrorPolicy),
    };
  }

  if (Cause.hasInterruptsOnly(exit.cause)) {
    return { outcome: 'interrupted', error: null };
  }

  return { outcome: 'failure', error: projectWithCauseRules(Cause.squash(exit.cause), taggedErrorPolicy) };
};

export const classifyHopExit = <A, E>(exit: Exit.Exit<A, E>): BoundaryOutcome => classifyExit(exit).outcome;

export const safeClassify = <A, E>(
  exit: Exit.Exit<A, E>,
  classify?: (exit: Exit.Exit<A, E>) => BoundaryClassification,
): BoundaryClassification => {
  if (classify === undefined) {
    return classifyExit(exit);
  }
  try {
    return classify(exit);
  } catch {
    return classifyExit(exit);
  }
};

export const safeClassifyHop = <A, E>(
  exit: Exit.Exit<A, E>,
  classify?: (exit: Exit.Exit<A, E>) => BoundaryOutcome,
): BoundaryOutcome => {
  if (classify === undefined) {
    return classifyHopExit(exit);
  }
  try {
    return classify(exit);
  } catch {
    return classifyHopExit(exit);
  }
};
