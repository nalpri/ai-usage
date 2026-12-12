import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaIssue from 'effect/SchemaIssue';
import { isRecord } from './datasets';
import { decodeOwned } from './schema-boundary';

declare const mergeDocumentDigestBrand: unique symbol;
declare const mergeConfirmationTokenBrand: unique symbol;

export type MergeDocumentDigest = string & {
  readonly [mergeDocumentDigestBrand]: 'MergeDocumentDigest';
};

export type MergeConfirmationToken = string & {
  readonly [mergeConfirmationTokenBrand]: 'MergeConfirmationToken';
};

export interface MergePreviewProof {
  readonly confirmationToken: MergeConfirmationToken;
  readonly documentDigest: MergeDocumentDigest;
}

const MERGE_DOCUMENT_DIGEST_MESSAGE = 'Merge document digest must be a lowercase SHA-256 digest';
const MERGE_CONFIRMATION_TOKEN_MESSAGE = 'Merge confirmation token must be a supported canonical token';

const MERGE_DOCUMENT_DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const MERGE_CONFIRMATION_TOKEN_PATTERN = /^v1\.[0-9a-f]{64}$/;

export const isMergeDocumentDigest = (value: unknown): value is MergeDocumentDigest =>
  typeof value === 'string' && MERGE_DOCUMENT_DIGEST_PATTERN.test(value);

export const isMergeConfirmationToken = (value: unknown): value is MergeConfirmationToken =>
  typeof value === 'string' && MERGE_CONFIRMATION_TOKEN_PATTERN.test(value);

export const parseMergeDocumentDigest = (value: unknown): MergeDocumentDigest => {
  if (!isMergeDocumentDigest(value)) {
    throw new Error(MERGE_DOCUMENT_DIGEST_MESSAGE);
  }
  return value;
};

export const parseMergeConfirmationToken = (value: unknown): MergeConfirmationToken => {
  if (!isMergeConfirmationToken(value)) {
    throw new Error(MERGE_CONFIRMATION_TOKEN_MESSAGE);
  }
  return value;
};

const MERGE_PREVIEW_PROOF_TYPE = 'Merge preview proof must be an object';
const MERGE_PREVIEW_PROOF_SHAPE = 'Merge preview proof contains unknown or missing fields';

const MergeConfirmationTokenSchema = Schema.declare(isMergeConfirmationToken, {
  message: MERGE_CONFIRMATION_TOKEN_MESSAGE,
});
const MergeDocumentDigestSchema = Schema.declare(isMergeDocumentDigest, {
  message: MERGE_DOCUMENT_DIGEST_MESSAGE,
});
const decodeConfirmationToken = Schema.decodeUnknownResult(MergeConfirmationTokenSchema);
const decodeDocumentDigest = Schema.decodeUnknownResult(MergeDocumentDigestSchema);

/**
 * Exactly the two keys, counted as the hand parser counted them: `Object.keys` (own, enumerable,
 * string) for the count, `Object.hasOwn` for each name. A struct schema would also refuse an extra
 * symbol key, or an extra key beside a non-enumerable declared one, which this format accepts.
 */
const hasExactProofFields = (
  value: Record<string, unknown>,
): value is { readonly confirmationToken: unknown; readonly documentDigest: unknown } =>
  Object.keys(value).length === 2 &&
  Object.hasOwn(value, 'confirmationToken') &&
  Object.hasOwn(value, 'documentDigest');

/**
 * The proof the manual merge preview hands back with its confirmation: an object (not an array), then
 * exactly its two keys, then the token, then the digest. With every issue collected, both values are
 * reported, the token's first. The parser freezes the decoded proof.
 */
const MergePreviewProofSchema = Schema.declareConstructor<MergePreviewProof>()([], () => (input, ast, options) => {
  if (!isRecord(input)) {
    return Exit.fail(new SchemaIssue.InvalidValue({ message: MERGE_PREVIEW_PROOF_TYPE }));
  }
  if (!hasExactProofFields(input)) {
    return Exit.fail(new SchemaIssue.InvalidValue({ message: MERGE_PREVIEW_PROOF_SHAPE }));
  }
  const confirmationToken = decodeConfirmationToken(input.confirmationToken, options);
  if (Result.isFailure(confirmationToken) && options.errors !== 'all') {
    return Exit.fail(new SchemaIssue.Pointer(['confirmationToken'], confirmationToken.failure.issue));
  }
  const documentDigest = decodeDocumentDigest(input.documentDigest, options);
  if (Result.isSuccess(confirmationToken) && Result.isSuccess(documentDigest)) {
    return Exit.succeed({ confirmationToken: confirmationToken.success, documentDigest: documentDigest.success });
  }
  const issues: SchemaIssue.Issue[] = [];
  if (Result.isFailure(confirmationToken)) {
    issues.push(new SchemaIssue.Pointer(['confirmationToken'], confirmationToken.failure.issue));
  }
  if (Result.isFailure(documentDigest)) {
    issues.push(new SchemaIssue.Pointer(['documentDigest'], documentDigest.failure.issue));
  }
  const [first, second] = issues;
  if (first === undefined || second === undefined) {
    return Exit.fail(first ?? new SchemaIssue.InvalidValue({ message: MERGE_PREVIEW_PROOF_SHAPE }));
  }
  return Exit.fail(new SchemaIssue.Composite(ast, [first, second], input, options));
});

const decodeMergePreviewProof = decodeOwned(MergePreviewProofSchema);

export const parseMergePreviewProof = (value: unknown): MergePreviewProof => {
  const decoded = decodeMergePreviewProof(value);
  if (Result.isFailure(decoded)) {
    // Every issue this schema raises carries one of the messages above.
    throw new Error(decoded.failure[0]?.message ?? MERGE_PREVIEW_PROOF_TYPE);
  }
  return Object.freeze(decoded.success);
};
