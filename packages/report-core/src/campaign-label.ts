import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import type * as SchemaAST from 'effect/SchemaAST';
import * as SchemaIssue from 'effect/SchemaIssue';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { isRecord } from './datasets';
import { MAX_SESSION_QUERY_RESULT_BYTES } from './report-budgets';
import { type BoundaryIssue, decodeOwned, utf8MaxBytes } from './schema-boundary';

export const MAX_CAMPAIGN_LABEL_OVERRIDES = 5000;
export const MAX_CAMPAIGN_LABEL_LENGTH = 256;
export const MAX_CAMPAIGN_KEY_BYTES = 64 * 1024;
export const MAX_CAMPAIGN_LABEL_OVERRIDES_BYTES = MAX_SESSION_QUERY_RESULT_BYTES;

export interface CampaignLabelOverride {
  campaignKey: string;
  label: string;
}

export interface CampaignLabelOverrideMutation {
  campaignKey: string;
  label: string | null;
}

// The messages reach the web action and the control plane, so each one keeps its exact text (plan 148
// decision 7 exception); a duplicate names its key.
const overrideMessage = (detail: string) => ({ message: `Invalid campaign label override: ${detail}` });
const KEY_TYPE = overrideMessage('campaignKey must be a non-empty string');
const LABEL_TYPE = overrideMessage('label must be a string');
const LABEL_EMPTY = overrideMessage('label must not be empty');
const LABEL_LENGTH = overrideMessage(`label exceeds ${MAX_CAMPAIGN_LABEL_LENGTH} characters`);
const LABEL_UNTRIMMED = overrideMessage('stored labels must be trimmed');
const MUTATION_SHAPE = 'Invalid campaign label mutation: expected exactly campaignKey and label';
const ENTRY_SHAPE = overrideMessage('expected exactly campaignKey and label');
const LIST_TYPE = 'Invalid campaign label overrides: expected an array';
const LIST_ENTRIES = `Invalid campaign label overrides: exceeds ${MAX_CAMPAIGN_LABEL_OVERRIDES} entries`;
const LIST_BYTES = `Invalid campaign label overrides: exceeds ${MAX_CAMPAIGN_LABEL_OVERRIDES_BYTES} bytes`;

const textEncoder = new TextEncoder();

/** A non-empty opaque key of at most 64 KiB in UTF-8, kept as given (never trimmed). */
const CampaignKey = Schema.String.annotate(KEY_TYPE).check(
  Schema.isMinLength(1, KEY_TYPE),
  utf8MaxBytes(MAX_CAMPAIGN_KEY_BYTES).annotate(overrideMessage(`campaignKey exceeds ${MAX_CAMPAIGN_KEY_BYTES} bytes`)),
);

/** A label as the operator types it: trimmed, then non-empty and at most 256 UTF-16 code units. */
const MutationLabel = Schema.String.annotate(LABEL_TYPE).pipe(
  Schema.decodeTo(
    Schema.String.check(
      Schema.isMinLength(1, LABEL_EMPTY),
      Schema.isMaxLength(MAX_CAMPAIGN_LABEL_LENGTH, LABEL_LENGTH),
    ),
    SchemaTransformation.trim(),
  ),
);

/**
 * A label as it is stored: the same bounds read on the trimmed text, then refused unless it is
 * already trimmed. Each check stops the decode, so the first failing one is the only issue.
 */
const StoredLabel = Schema.String.annotate(LABEL_TYPE).check(
  Schema.makeFilter((label) => label.trim().length > 0, LABEL_EMPTY, true),
  Schema.makeFilter((label) => label.trim().length <= MAX_CAMPAIGN_LABEL_LENGTH, LABEL_LENGTH, true),
  Schema.makeFilter((label) => label.trim() === label, LABEL_UNTRIMMED),
);

const decodeCampaignKey = Schema.decodeUnknownResult(CampaignKey);
const decodeMutationLabel = Schema.decodeUnknownResult(Schema.NullOr(MutationLabel).annotate(LABEL_TYPE));
const decodeStoredLabel = Schema.decodeUnknownResult(StoredLabel);

/**
 * Exactly the two keys, counted as the hand parser counted them: `Object.keys` (own, enumerable,
 * string) for the count, `Object.hasOwn` for each name. A struct schema would also refuse an extra
 * symbol key, or an extra key beside a non-enumerable declared one, which this format accepts.
 */
const hasExactFields = (value: unknown): value is { readonly campaignKey: unknown; readonly label: unknown } =>
  isRecord(value) &&
  Object.keys(value).length === 2 &&
  Object.hasOwn(value, 'campaignKey') &&
  Object.hasOwn(value, 'label');

const refusal = (message: string, path: readonly PropertyKey[] = []): SchemaIssue.Issue => {
  const issue = new SchemaIssue.InvalidValue({ message });
  return path.length === 0 ? issue : new SchemaIssue.Pointer(path, issue);
};

const pointing = (path: readonly PropertyKey[], issue: SchemaIssue.Issue): SchemaIssue.Issue =>
  new SchemaIssue.Pointer(path, issue);

/**
 * A rename (a label) or a reset (`null`) of one campaign. The key is checked before the label; with
 * every issue collected, both are reported, the key's first.
 */
export const CampaignLabelOverrideMutationSchema = Schema.declareConstructor<CampaignLabelOverrideMutation>()(
  [],
  () => (input, ast, options) => {
    if (!hasExactFields(input)) {
      return Exit.fail(refusal(MUTATION_SHAPE));
    }
    const campaignKey = decodeCampaignKey(input.campaignKey, options);
    if (Result.isFailure(campaignKey) && options.errors !== 'all') {
      return Exit.fail(pointing(['campaignKey'], campaignKey.failure.issue));
    }
    const label = decodeMutationLabel(input.label, options);
    if (Result.isSuccess(campaignKey) && Result.isSuccess(label)) {
      return Exit.succeed({ campaignKey: campaignKey.success, label: label.success });
    }
    const issues: SchemaIssue.Issue[] = [];
    if (Result.isFailure(campaignKey)) {
      issues.push(pointing(['campaignKey'], campaignKey.failure.issue));
    }
    if (Result.isFailure(label)) {
      issues.push(pointing(['label'], label.failure.issue));
    }
    const [first, second] = issues;
    if (first === undefined || second === undefined) {
      return Exit.fail(first ?? refusal(MUTATION_SHAPE));
    }
    return Exit.fail(new SchemaIssue.Composite(ast, [first, second], input, options));
  },
);

/** One entry of the stored list: the shape, the key, then whether an earlier entry holds the key, then the label. */
const decodeStoredEntry = (
  entry: unknown,
  index: number,
  seenCampaignKeys: ReadonlySet<string>,
  options: SchemaAST.ParseOptions,
): Result.Result<CampaignLabelOverride, SchemaIssue.Issue> => {
  if (!hasExactFields(entry)) {
    return Result.fail(refusal(ENTRY_SHAPE.message, [index]));
  }
  const campaignKey = decodeCampaignKey(entry.campaignKey, options);
  if (Result.isFailure(campaignKey)) {
    return Result.fail(pointing([index, 'campaignKey'], campaignKey.failure.issue));
  }
  if (seenCampaignKeys.has(campaignKey.success)) {
    return Result.fail(
      refusal(`Invalid campaign label overrides: duplicate campaignKey "${campaignKey.success}"`, [
        index,
        'campaignKey',
      ]),
    );
  }
  const label = decodeStoredLabel(entry.label, options);
  return Result.isFailure(label)
    ? Result.fail(pointing([index, 'label'], label.failure.issue))
    : Result.succeed({ campaignKey: campaignKey.success, label: label.success });
};

/**
 * The stored list, as the home config file and the web server hold it: at most 5,000 entries read in
 * order, each key once, every label already trimmed, and at most 2 MiB once serialized. Entries are
 * read in order and the first failing one is the issue: whether a key repeats depends on the entries
 * before it. Holes read as `undefined` entries, which are refused.
 */
export const CampaignLabelOverridesSchema = Schema.declareConstructor<CampaignLabelOverride[]>()(
  [],
  () => (input, _ast, options) => {
    if (!Array.isArray(input)) {
      return Exit.fail(refusal(LIST_TYPE));
    }
    if (input.length > MAX_CAMPAIGN_LABEL_OVERRIDES) {
      return Exit.fail(refusal(LIST_ENTRIES));
    }
    const seenCampaignKeys = new Set<string>();
    const overrides: CampaignLabelOverride[] = [];
    for (let index = 0; index < input.length; index += 1) {
      const entry = decodeStoredEntry(input[index], index, seenCampaignKeys, options);
      if (Result.isFailure(entry)) {
        return Exit.fail(entry.failure);
      }
      seenCampaignKeys.add(entry.success.campaignKey);
      overrides.push(entry.success);
    }
    return Exit.succeed(overrides);
  },
).check(
  Schema.makeFilter(
    (overrides) => textEncoder.encode(JSON.stringify(overrides)).byteLength <= MAX_CAMPAIGN_LABEL_OVERRIDES_BYTES,
    { message: LIST_BYTES },
  ),
);

const decodeMutation = decodeOwned(CampaignLabelOverrideMutationSchema);
const decodeOverrides = decodeOwned(CampaignLabelOverridesSchema);

/** The first issue's message: every issue these schemas raise carries one of the messages above. */
const failureMessage = (issues: readonly BoundaryIssue[], fallback: string): string => issues[0]?.message ?? fallback;

export const parseCampaignLabelOverrideMutation = (value: unknown): CampaignLabelOverrideMutation => {
  const decoded = decodeMutation(value);
  if (Result.isFailure(decoded)) {
    throw new Error(failureMessage(decoded.failure, MUTATION_SHAPE));
  }
  return decoded.success;
};

export const parseCampaignLabelOverrides = (value: unknown): CampaignLabelOverride[] => {
  const decoded = decodeOverrides(value);
  if (Result.isFailure(decoded)) {
    throw new Error(failureMessage(decoded.failure, LIST_TYPE));
  }
  return decoded.success;
};

export const applyCampaignLabelOverrideMutation = (
  currentValue: unknown,
  mutationValue: unknown,
): CampaignLabelOverride[] => {
  const currentOverrides = parseCampaignLabelOverrides(currentValue);
  const mutation = parseCampaignLabelOverrideMutation(mutationValue);
  const existingIndex = currentOverrides.findIndex(({ campaignKey }) => campaignKey === mutation.campaignKey);

  if (mutation.label === null) {
    return parseCampaignLabelOverrides(
      currentOverrides.filter(({ campaignKey }) => campaignKey !== mutation.campaignKey),
    );
  }
  if (existingIndex < 0) {
    return parseCampaignLabelOverrides([
      ...currentOverrides,
      { campaignKey: mutation.campaignKey, label: mutation.label },
    ]);
  }

  const nextOverrides = [...currentOverrides];
  nextOverrides[existingIndex] = { campaignKey: mutation.campaignKey, label: mutation.label };
  return parseCampaignLabelOverrides(nextOverrides);
};

export const isCampaignLabelOverrides = (value: unknown): value is CampaignLabelOverride[] =>
  Result.isSuccess(decodeOverrides(value));
