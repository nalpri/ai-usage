import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { isRecord } from './datasets';
import type { DelegationClientInfo, DelegationRequest, DelegationSelection } from './delegation-contracts';
import {
  DELEGATION_ABSTENTION_REASONS,
  DELEGATION_ACTIONS,
  DELEGATION_BOUNDS,
  DELEGATION_IDEMPOTENCY_KEY_PATTERN,
  DELEGATION_RESERVED_ACTIONS,
  DELEGATION_RESERVED_SCOPE_KINDS,
  DELEGATION_REVISION_PATTERN,
  DELEGATION_SCHEMA_VERSION,
  DELEGATION_SCOPE_KINDS,
  DELEGATION_TASK_CATEGORIES,
} from './delegation-vocabulary';
import { decodeOwned } from './schema-boundary';
import { isPrintableSkillObservationText } from './skill-observation';
import { normalizeCheckoutPath } from './work-attempts';
import { isRoutingId } from './work-routing-vocabulary';

/**
 * The caller's side of a delegation: the request and the selection, parsed strictly and bounded
 * before anything else looks at them, and digested canonically so the engine can tell "the same
 * work" from "another request". The caller's `client` block is metadata: it is kept, never
 * digested, never used to authorize.
 */

export interface DelegationRequestIssue {
  /** Path inside the request such as `scope.commit`; empty for the request itself. Never the value. */
  readonly path: string;
  readonly reason: string;
}

export type DelegationRequestParseResult =
  | { readonly kind: 'invalid'; readonly issues: readonly DelegationRequestIssue[] }
  | { readonly kind: 'ok'; readonly request: DelegationRequest }
  | {
      readonly kind: 'unsupported';
      readonly message: string;
      readonly reason: 'action-unsupported' | 'scope-unsupported';
    };

export type DelegationSelectionParseResult =
  | { readonly kind: 'invalid'; readonly issues: readonly DelegationRequestIssue[] }
  | { readonly kind: 'ok'; readonly selection: DelegationSelection };

const REQUEST_KEYS: ReadonlySet<string> = new Set([
  'action',
  'checkout',
  'client',
  'constraints',
  'criteria',
  'objective',
  'retryOf',
  'schemaVersion',
  'scope',
  'taskCategory',
]);
const CLIENT_KEYS: ReadonlySet<string> = new Set(['correlationId', 'name', 'sessionRef']);
const CHOICE_KEYS: ReadonlySet<string> = new Set([
  'confidence',
  'kind',
  'qualificationId',
  'rationale',
  'routeId',
  'selectorVersion',
]);
const ABSTAIN_KEYS: ReadonlySet<string> = new Set(['kind', 'note', 'qualificationId', 'reason', 'selectorVersion']);
const MAX_ABSTENTION_NOTE_CHARACTERS = 500;

/** Lowercase RFC 4122 text, the form `crypto.randomUUID()` produces; an uppercase copy is another string. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export const isDelegationUuid = (value: unknown): value is string =>
  typeof value === 'string' && UUID_PATTERN.test(value);

export const isDelegationIdempotencyKey = (value: unknown): value is string =>
  typeof value === 'string' && DELEGATION_IDEMPOTENCY_KEY_PATTERN.test(value);

const isOneOf = <const Values extends readonly string[]>(values: Values, value: unknown): value is Values[number] =>
  typeof value === 'string' && (values as readonly string[]).includes(value);

// ---------------------------------------------------------------------------------------------
// Schemas shared by the delegation vocabularies
// ---------------------------------------------------------------------------------------------

/**
 * A yes or no from `schema`, decoded with unknown keys refused (`decodeOwned`). The parsers of the delegation
 * vocabularies build their own issue lists and results; a schema only decides what is valid. The narrowing
 * holds for the schemas given here, none of which transforms its input.
 */
export const acceptedBy = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
): ((value: unknown) => value is S['Type']) => {
  const decode = decodeOwned(schema);
  return (value): value is S['Type'] => Result.isSuccess(decode(value));
};

const nonBlank = Schema.makeFilter((value: string) => value.trim().length > 0);

/** Renderable text (no C0/C1 control characters), non-blank, at most `maximum` UTF-16 units. */
export const BoundedText = (maximum: number) =>
  Schema.String.check(nonBlank, Schema.isMaxLength(maximum), Schema.makeFilter(isPrintableSkillObservationText));

/**
 * At most `maxEntries` entries, counted before any entry is read; then every entry is decoded with `entry`
 * (a hole reads as `undefined`).
 */
export const BoundedList = <Entry extends Schema.Top>(entry: Entry, maxEntries: number) =>
  Schema.declare(
    (value: unknown): value is readonly unknown[] => Array.isArray(value) && value.length <= maxEntries,
  ).pipe(Schema.decodeTo(Schema.Array(entry), SchemaTransformation.passthroughSupertype()));

const textReason = (maximum: number): string => `must be a non-blank printable string of at most ${maximum} characters`;

const unknownKeys = (record: Record<string, unknown>, keys: ReadonlySet<string>): string[] =>
  Object.keys(record).filter((key) => !keys.has(key));

// ---------------------------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------------------------

/** A Git revision the engine passes after `--end-of-options`; still never an option by shape. */
const RevisionSchema = Schema.String.check(
  Schema.isPattern(DELEGATION_REVISION_PATTERN),
  Schema.makeFilter((value: string) => !value.startsWith('-')),
);
const isRevision = acceptedBy(RevisionSchema);

const REVISION_REASON = `must be a Git revision of at most ${DELEGATION_BOUNDS.maxRevisionCharacters} characters (letters, digits, ._/@{}^~+-) not starting with '-'`;

const UuidSchema = Schema.String.check(Schema.makeFilter(isDelegationUuid));

const CheckoutPathSchema = Schema.String.check(
  Schema.isMaxLength(DELEGATION_BOUNDS.maxCheckoutPathCharacters),
  Schema.makeFilter((value: string) => normalizeCheckoutPath(value) !== null),
);
const isCheckoutPath = acceptedBy(CheckoutPathSchema);

const ObjectiveSchema = BoundedText(DELEGATION_BOUNDS.maxObjectiveCharacters);
const isObjective = acceptedBy(ObjectiveSchema);

/** A bounded list of bounded texts: its schema, and the check of one entry the parsers locate issues with. */
const textList = (maxCharacters: number, maxEntries: number) => {
  const entry = BoundedText(maxCharacters);
  return { isEntry: acceptedBy(entry), maxCharacters, maxEntries, schema: BoundedList(entry, maxEntries) };
};
type TextList = ReturnType<typeof textList>;

const CRITERIA = textList(DELEGATION_BOUNDS.maxCriterionCharacters, DELEGATION_BOUNDS.maxCriteria);
const CONSTRAINTS = textList(DELEGATION_BOUNDS.maxConstraintCharacters, DELEGATION_BOUNDS.maxConstraints);
const RATIONALE = textList(DELEGATION_BOUNDS.maxSelectionRationaleCharacters, DELEGATION_BOUNDS.maxSelectionRationale);

const clientField = <const Key extends keyof DelegationClientInfo>(key: Key, maximum: number) => {
  const schema = BoundedText(maximum);
  return { isValid: acceptedBy(schema), key, maximum, schema };
};
const CLIENT_FIELDS = [
  clientField('correlationId', DELEGATION_BOUNDS.maxClientCorrelationCharacters),
  clientField('name', DELEGATION_BOUNDS.maxClientNameCharacters),
  clientField('sessionRef', DELEGATION_BOUNDS.maxClientSessionRefCharacters),
] as const;

const ClientSchema = Schema.Struct({
  correlationId: Schema.optional(CLIENT_FIELDS[0].schema),
  name: Schema.optional(CLIENT_FIELDS[1].schema),
  sessionRef: Schema.optional(CLIENT_FIELDS[2].schema),
});

/**
 * The request a caller sends, decoded with unknown keys refused at every level. It decides acceptance;
 * `parseDelegationRequest` locates every issue with the same field schemas.
 */
const DelegationRequestSchema = Schema.Struct({
  action: Schema.Literals(DELEGATION_ACTIONS),
  checkout: Schema.Struct({ path: CheckoutPathSchema }),
  client: Schema.optional(ClientSchema),
  constraints: CONSTRAINTS.schema,
  criteria: CRITERIA.schema,
  objective: ObjectiveSchema,
  retryOf: Schema.optional(UuidSchema),
  schemaVersion: Schema.Literal(DELEGATION_SCHEMA_VERSION),
  scope: Schema.Union([
    Schema.Struct({ commit: RevisionSchema, kind: Schema.Literal('commit') }),
    Schema.Struct({ base: RevisionSchema, head: RevisionSchema, kind: Schema.Literal('range') }),
  ]),
  taskCategory: Schema.Literals(DELEGATION_TASK_CATEGORIES),
});
const decodeRequest = decodeOwned(DelegationRequestSchema);

/**
 * Bounded string list: the length is judged before any element, so an oversize array is refused
 * without walking it. Only the first refused entry is located.
 */
const checkTextList = (value: unknown, path: string, bounds: TextList, issues: DelegationRequestIssue[]): void => {
  if (!Array.isArray(value)) {
    issues.push({ path, reason: 'must be an array of strings' });
    return;
  }
  if (value.length > bounds.maxEntries) {
    issues.push({ path, reason: `must list at most ${bounds.maxEntries} entries` });
    return;
  }
  for (const [index, entry] of value.entries()) {
    if (!bounds.isEntry(entry)) {
      issues.push({ path: `${path}[${index}]`, reason: textReason(bounds.maxCharacters) });
      return;
    }
  }
};

const checkCheckout = (value: unknown, issues: DelegationRequestIssue[]): void => {
  if (!isRecord(value)) {
    issues.push({ path: 'checkout', reason: 'must be an object with a path' });
    return;
  }
  const extra = unknownKeys(value, new Set(['path']));
  if (extra.length > 0) {
    issues.push({ path: 'checkout', reason: `unknown field(s): ${extra.join(', ')}` });
    return;
  }
  if (!isCheckoutPath(value.path)) {
    issues.push({
      path: 'checkout.path',
      reason: `must be an absolute path of at most ${DELEGATION_BOUNDS.maxCheckoutPathCharacters} characters without . or .. segments`,
    });
  }
};

const checkScope = (value: Record<string, unknown>, issues: DelegationRequestIssue[]): void => {
  if (value.kind === 'commit') {
    const extra = unknownKeys(value, new Set(['commit', 'kind']));
    if (extra.length > 0) {
      issues.push({ path: 'scope', reason: `unknown field(s) for a commit scope: ${extra.join(', ')}` });
    } else if (!isRevision(value.commit)) {
      issues.push({ path: 'scope.commit', reason: REVISION_REASON });
    }
    return;
  }
  if (value.kind === 'range') {
    const extra = unknownKeys(value, new Set(['base', 'head', 'kind']));
    if (extra.length > 0) {
      issues.push({ path: 'scope', reason: `unknown field(s) for a range scope: ${extra.join(', ')}` });
      return;
    }
    if (!isRevision(value.base)) {
      issues.push({ path: 'scope.base', reason: REVISION_REASON });
    }
    if (!isRevision(value.head)) {
      issues.push({ path: 'scope.head', reason: REVISION_REASON });
    }
    return;
  }
  issues.push({
    path: 'scope.kind',
    reason: `must be one of ${DELEGATION_SCOPE_KINDS.map((kind) => `'${kind}'`).join(', ')}`,
  });
};

const checkClient = (value: unknown, issues: DelegationRequestIssue[]): void => {
  if (value === undefined) {
    return;
  }
  if (!isRecord(value)) {
    issues.push({ path: 'client', reason: 'must be an object' });
    return;
  }
  const extra = unknownKeys(value, CLIENT_KEYS);
  if (extra.length > 0) {
    issues.push({ path: 'client', reason: `unknown field(s): ${extra.join(', ')}` });
    return;
  }
  for (const { isValid, key, maximum } of CLIENT_FIELDS) {
    if (value[key] !== undefined && !isValid(value[key])) {
      issues.push({ path: `client.${key}`, reason: textReason(maximum) });
    }
  }
};

/** The fields of the client block that are present, in a fixed order; `undefined` members are left out. */
const presentClient = (client: typeof ClientSchema.Type): DelegationClientInfo => {
  const kept: { -readonly [Key in keyof DelegationClientInfo]?: string } = {};
  for (const { key } of CLIENT_FIELDS) {
    const field = client[key];
    if (field !== undefined) {
      kept[key] = field;
    }
  }
  return kept;
};

const supportedActions = DELEGATION_ACTIONS.map((action) => `'${action}'`).join(', ');
const supportedScopes = DELEGATION_SCOPE_KINDS.map((kind) => `'${kind}'`).join(', ');

/** Every issue of a request that is not `unsupported`, located by path, in a fixed order. */
const requestIssues = (value: Record<string, unknown>): DelegationRequestIssue[] => {
  const issues: DelegationRequestIssue[] = [];
  const extra = unknownKeys(value, REQUEST_KEYS);
  if (extra.length > 0) {
    issues.push({ path: '', reason: `unknown field(s): ${extra.join(', ')}` });
  }
  if (value.schemaVersion !== DELEGATION_SCHEMA_VERSION) {
    issues.push({ path: 'schemaVersion', reason: `must be ${DELEGATION_SCHEMA_VERSION}` });
  }
  if (!isOneOf(DELEGATION_ACTIONS, value.action)) {
    issues.push({ path: 'action', reason: `must be ${supportedActions}` });
  }
  if (!isOneOf(DELEGATION_TASK_CATEGORIES, value.taskCategory)) {
    issues.push({
      path: 'taskCategory',
      reason: `must be one of ${DELEGATION_TASK_CATEGORIES.map((category) => `'${category}'`).join(', ')}`,
    });
  }
  if (!isObjective(value.objective)) {
    issues.push({ path: 'objective', reason: textReason(DELEGATION_BOUNDS.maxObjectiveCharacters) });
  }
  checkCheckout(value.checkout, issues);
  if (isRecord(value.scope)) {
    checkScope(value.scope, issues);
  } else {
    issues.push({ path: 'scope', reason: 'must be an object with a kind' });
  }
  checkTextList(value.criteria, 'criteria', CRITERIA, issues);
  checkTextList(value.constraints, 'constraints', CONSTRAINTS, issues);
  if (value.retryOf !== undefined && !isDelegationUuid(value.retryOf)) {
    issues.push({ path: 'retryOf', reason: 'must be the lowercase UUID of an earlier job' });
  }
  checkClient(value.client, issues);
  return issues;
};

/**
 * Strict, bounded parsing of a caller's request. A reserved action or scope kind is answered as
 * `unsupported` with the supported alternatives; any other shape problem is `invalid` with every
 * issue located by path. Values are never echoed.
 */
export const parseDelegationRequest = (value: unknown): DelegationRequestParseResult => {
  if (!isRecord(value)) {
    return { issues: [{ path: '', reason: 'must be an object' }], kind: 'invalid' };
  }
  if (isOneOf(DELEGATION_RESERVED_ACTIONS, value.action)) {
    return {
      kind: 'unsupported',
      message: `Action '${value.action}' is not executed by this version; the supported action is ${supportedActions}.`,
      reason: 'action-unsupported',
    };
  }
  if (isRecord(value.scope) && isOneOf(DELEGATION_RESERVED_SCOPE_KINDS, value.scope.kind)) {
    return {
      kind: 'unsupported',
      message: `Scope '${value.scope.kind}' cannot be frozen for a worker; the supported scopes are ${supportedScopes} (committed objects only).`,
      reason: 'scope-unsupported',
    };
  }
  const issues = requestIssues(value);
  const decoded = decodeRequest(value);
  const checkoutPath = Result.isSuccess(decoded) ? normalizeCheckoutPath(decoded.success.checkout.path) : null;
  if (issues.length > 0 || Result.isFailure(decoded) || checkoutPath === null) {
    return { issues, kind: 'invalid' };
  }
  const request = decoded.success;
  return {
    kind: 'ok',
    request: {
      action: request.action,
      checkout: { path: checkoutPath },
      ...(request.client === undefined ? {} : { client: presentClient(request.client) }),
      constraints: [...request.constraints],
      criteria: [...request.criteria],
      objective: request.objective,
      ...(request.retryOf === undefined ? {} : { retryOf: request.retryOf }),
      schemaVersion: DELEGATION_SCHEMA_VERSION,
      scope:
        request.scope.kind === 'commit'
          ? { commit: request.scope.commit, kind: 'commit' }
          : { base: request.scope.base, head: request.scope.head, kind: 'range' },
      taskCategory: request.taskCategory,
    },
  };
};

// ---------------------------------------------------------------------------------------------
// Canonical JSON and digests
// ---------------------------------------------------------------------------------------------

const canonicalValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(canonicalValue);
  }
  if (isRecord(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const member = value[key];
      if (member !== undefined) {
        sorted[key] = canonicalValue(member);
      }
    }
    return sorted;
  }
  return value;
};

/** JSON with object keys sorted at every depth and `undefined` members dropped; arrays keep their order. */
export const canonicalJson = (value: unknown): string => JSON.stringify(canonicalValue(value));

const toHex = (bytes: Uint8Array): string => {
  let text = '';
  for (const byte of bytes) {
    text += byte.toString(16).padStart(2, '0');
  }
  return text;
};

/** Lowercase hexadecimal SHA-256 of a text; Web Crypto, so it runs in the engine, the CLI and a browser. */
export const sha256Hex = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return toHex(new Uint8Array(digest));
};

/** The identity of the work asked for: the request without its `client` metadata, canonically serialized. */
export const delegationRequestDigest = (request: DelegationRequest): Promise<string> => {
  const { client: _client, ...work } = request;
  return sha256Hex(canonicalJson(work));
};

/** Only what starts work is digested: the kind, the route and the qualification it was chosen from. */
export const delegationSelectionDigest = (selection: DelegationSelection): Promise<string> =>
  sha256Hex(
    canonicalJson({
      kind: selection.kind,
      qualificationId: selection.qualificationId,
      ...(selection.kind === 'choice' ? { routeId: selection.routeId } : {}),
    }),
  );

// ---------------------------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------------------------

const SelectorVersionSchema = BoundedText(DELEGATION_BOUNDS.maxSelectorVersionCharacters);
/** A routing id (non-blank, bounded) of printable text; whether the qualification offers it is checked elsewhere. */
const RouteIdSchema = Schema.String.check(
  Schema.makeFilter((value: string) => isRoutingId(value)),
  Schema.makeFilter(isPrintableSkillObservationText),
);
const ConfidenceSchema = Schema.Finite.check(Schema.isBetween({ maximum: 1, minimum: 0 }));
const AbstentionNoteSchema = BoundedText(MAX_ABSTENTION_NOTE_CHARACTERS);
const isSelectorVersion = acceptedBy(SelectorVersionSchema);
const isRouteId = acceptedBy(RouteIdSchema);
const isConfidence = acceptedBy(ConfidenceSchema);
const isAbstentionNote = acceptedBy(AbstentionNoteSchema);

/**
 * A selector's answer, decoded with unknown keys refused. It decides acceptance; `parseDelegationSelection`
 * locates every issue with the same field schemas.
 */
const DelegationSelectionSchema = Schema.Union([
  Schema.Struct({
    confidence: Schema.optional(ConfidenceSchema),
    kind: Schema.Literal('choice'),
    qualificationId: UuidSchema,
    rationale: Schema.optional(RATIONALE.schema),
    routeId: RouteIdSchema,
    selectorVersion: SelectorVersionSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal('abstain'),
    note: Schema.optional(AbstentionNoteSchema),
    qualificationId: UuidSchema,
    reason: Schema.Literals(DELEGATION_ABSTENTION_REASONS),
    selectorVersion: SelectorVersionSchema,
  }),
]);
const decodeSelection = decodeOwned(DelegationSelectionSchema);

const checkSelectionCommon = (value: Record<string, unknown>, issues: DelegationRequestIssue[]): void => {
  if (!isDelegationUuid(value.qualificationId)) {
    issues.push({ path: 'qualificationId', reason: 'must be the lowercase UUID of a qualification' });
  }
  if (!isSelectorVersion(value.selectorVersion)) {
    issues.push({ path: 'selectorVersion', reason: textReason(DELEGATION_BOUNDS.maxSelectorVersionCharacters) });
  }
};

const checkChoice = (value: Record<string, unknown>, issues: DelegationRequestIssue[]): void => {
  const extra = unknownKeys(value, CHOICE_KEYS);
  if (extra.length > 0) {
    issues.push({ path: '', reason: `unknown field(s) for a choice: ${extra.join(', ')}` });
    return;
  }
  checkSelectionCommon(value, issues);
  if (!isRouteId(value.routeId)) {
    issues.push({ path: 'routeId', reason: 'must be a route id offered by the qualification' });
  }
  if (value.confidence !== undefined && !isConfidence(value.confidence)) {
    issues.push({ path: 'confidence', reason: 'must be a finite number between 0 and 1' });
  }
  if (value.rationale !== undefined) {
    checkTextList(value.rationale, 'rationale', RATIONALE, issues);
  }
};

const checkAbstention = (value: Record<string, unknown>, issues: DelegationRequestIssue[]): void => {
  const extra = unknownKeys(value, ABSTAIN_KEYS);
  if (extra.length > 0) {
    issues.push({ path: '', reason: `unknown field(s) for an abstention: ${extra.join(', ')}` });
    return;
  }
  checkSelectionCommon(value, issues);
  if (!isOneOf(DELEGATION_ABSTENTION_REASONS, value.reason)) {
    issues.push({
      path: 'reason',
      reason: `must be one of ${DELEGATION_ABSTENTION_REASONS.map((reason) => `'${reason}'`).join(', ')}`,
    });
  }
  if (value.note !== undefined && !isAbstentionNote(value.note)) {
    issues.push({ path: 'note', reason: textReason(MAX_ABSTENTION_NOTE_CHARACTERS) });
  }
};

/** The selection as the contract types list it, rebuilt in a fixed key order without `undefined` members. */
const selectionOf = (selection: typeof DelegationSelectionSchema.Type): DelegationSelection =>
  selection.kind === 'choice'
    ? {
        ...(selection.confidence === undefined ? {} : { confidence: selection.confidence }),
        kind: 'choice',
        qualificationId: selection.qualificationId,
        ...(selection.rationale === undefined ? {} : { rationale: [...selection.rationale] }),
        routeId: selection.routeId,
        selectorVersion: selection.selectorVersion,
      }
    : {
        kind: 'abstain',
        ...(selection.note === undefined ? {} : { note: selection.note }),
        qualificationId: selection.qualificationId,
        reason: selection.reason,
        selectorVersion: selection.selectorVersion,
      };

/** Strict parsing of a selector's answer; the route id is checked against the qualification elsewhere. */
export const parseDelegationSelection = (value: unknown): DelegationSelectionParseResult => {
  if (!isRecord(value)) {
    return { issues: [{ path: '', reason: 'must be an object' }], kind: 'invalid' };
  }
  const issues: DelegationRequestIssue[] = [];
  if (value.kind === 'choice') {
    checkChoice(value, issues);
  } else if (value.kind === 'abstain') {
    checkAbstention(value, issues);
  } else {
    issues.push({ path: 'kind', reason: "must be 'choice' or 'abstain'" });
  }
  const decoded = decodeSelection(value);
  return issues.length > 0 || Result.isFailure(decoded)
    ? { issues, kind: 'invalid' }
    : { kind: 'ok', selection: selectionOf(decoded.success) };
};
