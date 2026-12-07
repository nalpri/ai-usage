import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { isRecord } from './datasets';
import type {
  DelegationExecutedScope,
  DelegationFinding,
  DelegationRequest,
  DelegationReviewResult,
  FrozenDelegationScope,
} from './delegation-contracts';
import {
  DELEGATION_BOUNDS,
  DELEGATION_FINDING_SEVERITIES,
  DELEGATION_PROMPT_DATA_SENTENCE,
} from './delegation-vocabulary';
import { decodeOwned } from './schema-boundary';
import { isPrintableSkillObservationText } from './skill-observation';

export { DELEGATION_PROMPT_DATA_SENTENCE } from './delegation-vocabulary';

/**
 * The worker's output contract for a delegated read-only review: the strict parser of the JSON
 * object a worker must end with, the rule that reads it out of the worker's final message, the
 * JSON Schema the Codex adapter passes as `--output-schema`, and the prompt the engine builds.
 *
 * Nothing here spawns or decides anything. A result that does not satisfy the contract is
 * `unstructured`, kept as a bounded excerpt, never guessed at: the parser accepts the object as the
 * whole message or as the last fenced ```json block and extracts nothing else.
 */
export const DELEGATION_RESULT_BOUNDS = {
  maxCheckCharacters: 300,
  maxChecks: 20,
  maxCoverageNotReviewed: 50,
  maxCoverageNotReviewedCharacters: 512,
  maxCoverageReviewedCharacters: 2000,
  maxDetailCharacters: 2000,
  maxEvidencePerFinding: 8,
  /** The worker's final text kept when it did not satisfy the contract. */
  maxExcerptCharacters: 4000,
  maxFindings: 50,
  maxLimitCharacters: 300,
  maxLimits: 20,
  maxPathCharacters: 512,
  maxSummaryCharacters: 4000,
  maxTitleCharacters: 200,
} as const;

/** Multi-line text a page can render: tabs and line breaks stay, every other C0/C1 character is refused. */
const isRenderableMultilineText = (value: string): boolean => {
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint === 0x09 || codePoint === 0x0a || codePoint === 0x0d) {
      continue;
    }
    if (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)) {
      return false;
    }
  }
  return true;
};

const nonBlank = Schema.makeFilter((value: string) => value.trim().length > 0);

/** One line, printable, at most `maximum` characters; `allowEmpty` admits the empty and the blank string. */
const LineText = (maximum: number, allowEmpty = false) =>
  Schema.String.check(
    Schema.isMaxLength(maximum),
    ...(allowEmpty ? [] : [nonBlank]),
    Schema.makeFilter(isPrintableSkillObservationText),
  );

/** Tabs and line breaks allowed, every other control character refused. */
const MultilineText = (maximum: number, allowEmpty = false) =>
  Schema.String.check(
    Schema.isMaxLength(maximum),
    ...(allowEmpty ? [] : [nonBlank]),
    Schema.makeFilter(isRenderableMultilineText),
  );

/**
 * At most `maxItems` entries, counted before any entry is read; a hole reads as `undefined`, which no entry
 * schema here accepts.
 */
const BoundedList = <Entry extends Schema.Top>(entry: Entry, maxItems: number) =>
  Schema.declare(
    (value: unknown): value is readonly unknown[] => Array.isArray(value) && value.length <= maxItems,
  ).pipe(Schema.decodeTo(Schema.Array(entry), SchemaTransformation.passthroughSupertype()));

const LineList = (maxItems: number, maxCharacters: number) => BoundedList(LineText(maxCharacters), maxItems);

const EvidenceSchema = Schema.Struct({
  line: Schema.NullOr(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))),
  path: LineText(DELEGATION_RESULT_BOUNDS.maxPathCharacters),
});

const FindingSchema = Schema.Struct({
  detail: MultilineText(DELEGATION_RESULT_BOUNDS.maxDetailCharacters, true),
  evidence: BoundedList(EvidenceSchema, DELEGATION_RESULT_BOUNDS.maxEvidencePerFinding),
  severity: Schema.Literals(DELEGATION_FINDING_SEVERITIES),
  title: LineText(DELEGATION_RESULT_BOUNDS.maxTitleCharacters),
});

/**
 * The review result a worker must end with: exact keys at every level (decoded with unknown keys refused),
 * every bound of `DELEGATION_RESULT_BOUNDS`, printable text, arrays counted before they are walked.
 */
const DelegationReviewResultSchema = Schema.Struct({
  checks: LineList(DELEGATION_RESULT_BOUNDS.maxChecks, DELEGATION_RESULT_BOUNDS.maxCheckCharacters),
  coverage: Schema.Struct({
    notReviewed: LineList(
      DELEGATION_RESULT_BOUNDS.maxCoverageNotReviewed,
      DELEGATION_RESULT_BOUNDS.maxCoverageNotReviewedCharacters,
    ),
    reviewed: MultilineText(DELEGATION_RESULT_BOUNDS.maxCoverageReviewedCharacters, true),
  }),
  findings: BoundedList(FindingSchema, DELEGATION_RESULT_BOUNDS.maxFindings),
  limits: LineList(DELEGATION_RESULT_BOUNDS.maxLimits, DELEGATION_RESULT_BOUNDS.maxLimitCharacters),
  summary: MultilineText(DELEGATION_RESULT_BOUNDS.maxSummaryCharacters),
});

const decodeReviewResult = decodeOwned(DelegationReviewResultSchema);

/**
 * Strict re-validation of a review result against `DelegationReviewResultSchema`. `null` for anything
 * else; the caller decides what an unparseable result is (an `unstructured` outcome at the worker's end, a
 * skipped row on a stored read). The schema transforms nothing, so the copy returned holds the input's own
 * values, in the key order the contract types list.
 */
export const parseDelegationReviewResult = (value: unknown): DelegationReviewResult | null => {
  const decoded = decodeReviewResult(value);
  if (Result.isFailure(decoded)) {
    return null;
  }
  const { checks, coverage, findings, limits, summary } = decoded.success;
  return {
    checks: [...checks],
    coverage: { notReviewed: [...coverage.notReviewed], reviewed: coverage.reviewed },
    findings: findings.map(
      (finding): DelegationFinding => ({
        detail: finding.detail,
        evidence: finding.evidence.map((entry) => ({ line: entry.line, path: entry.path })),
        severity: finding.severity,
        title: finding.title,
      }),
    ),
    limits: [...limits],
    summary,
  };
};

// ---------------------------------------------------------------------------------------------
// Reading the worker's final message
// ---------------------------------------------------------------------------------------------

export type DelegationWorkerOutput =
  | { readonly kind: 'structured'; readonly review: DelegationReviewResult }
  | {
      /** The final text bounded to `maxExcerptCharacters`, control characters removed; `null` when empty. */
      readonly excerpt: string | null;
      readonly kind: 'unstructured';
      readonly reason: string;
    };

/** Control characters other than tab, line feed and carriage return are removed from an excerpt. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the excerpt is stored and rendered; tabs and newlines stay, other C0/C1 characters go.
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu;

/**
 * The excerpt kept of an unstructured final message: control characters removed, cut to
 * `maxExcerptCharacters` UTF-16 units on a code point boundary (a surrogate pair is kept or dropped whole).
 */
export const boundDelegationExcerpt = (text: string | null): string | null => {
  if (text === null) {
    return null;
  }
  const cleaned = text.replace(CONTROL_CHARACTERS, '');
  if (cleaned.trim().length === 0) {
    return null;
  }
  const maximum = DELEGATION_RESULT_BOUNDS.maxExcerptCharacters;
  if (cleaned.length <= maximum) {
    return cleaned;
  }
  const last = cleaned.charCodeAt(maximum - 1);
  const cut = last >= 0xd8_00 && last <= 0xdb_ff ? maximum - 1 : maximum;
  return cleaned.slice(0, cut);
};

const parseJsonObject = (text: string): Record<string, unknown> | null => {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  return isRecord(value) ? value : null;
};

const FENCED_JSON_BLOCK = /```json[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```/giu;

/** The content of the last fenced ```json block, or `null` when the message has none. */
const lastFencedJsonBlock = (text: string): string | null => {
  let last: string | null = null;
  for (const match of text.matchAll(FENCED_JSON_BLOCK)) {
    last = match[1] ?? null;
  }
  return last;
};

/**
 * Reads the review result out of the worker's final message. The object is accepted as the whole
 * message (trimmed) or as the last fenced ```json block; nothing else is extracted, so a worker that
 * narrates around its answer without a fence, or that ends with prose, is `unstructured` with its
 * excerpt kept. The reason names which rule failed, never the content.
 */
export const parseDelegationWorkerOutput = (finalText: string | null): DelegationWorkerOutput => {
  const trimmed = finalText?.trim() ?? '';
  if (trimmed.length === 0) {
    return { excerpt: null, kind: 'unstructured', reason: 'the worker produced no final message' };
  }
  const excerpt = boundDelegationExcerpt(trimmed);
  const whole = trimmed.startsWith('{') ? parseJsonObject(trimmed) : null;
  const fenced = whole === null ? lastFencedJsonBlock(trimmed) : null;
  const candidate = whole ?? (fenced === null ? null : parseJsonObject(fenced.trim()));
  if (candidate === null) {
    return { excerpt, kind: 'unstructured', reason: 'the final message is not a JSON object' };
  }
  const review = parseDelegationReviewResult(candidate);
  if (review === null) {
    return { excerpt, kind: 'unstructured', reason: 'the JSON object does not satisfy the review output contract' };
  }
  return { kind: 'structured', review };
};

// ---------------------------------------------------------------------------------------------
// The JSON Schema of the output (Codex `--output-schema`)
// ---------------------------------------------------------------------------------------------

const lineListSchema = (maxItems: number, maxLength: number) =>
  ({
    items: { maxLength, type: 'string' },
    maxItems,
    type: 'array',
  }) as const;

/**
 * The review result as a JSON Schema usable as an OpenAI structured-output schema: every object is
 * closed (`additionalProperties: false`) and lists every property in `required`; `line` is
 * `["integer", "null"]`; the string and array bounds mirror `DELEGATION_RESULT_BOUNDS`. The parser
 * above is the authority; the schema only helps a worker emit what the parser accepts.
 */
export const DELEGATION_OUTPUT_JSON_SCHEMA = {
  additionalProperties: false,
  properties: {
    checks: lineListSchema(DELEGATION_RESULT_BOUNDS.maxChecks, DELEGATION_RESULT_BOUNDS.maxCheckCharacters),
    coverage: {
      additionalProperties: false,
      properties: {
        notReviewed: lineListSchema(
          DELEGATION_RESULT_BOUNDS.maxCoverageNotReviewed,
          DELEGATION_RESULT_BOUNDS.maxCoverageNotReviewedCharacters,
        ),
        reviewed: { maxLength: DELEGATION_RESULT_BOUNDS.maxCoverageReviewedCharacters, type: 'string' },
      },
      required: ['reviewed', 'notReviewed'],
      type: 'object',
    },
    findings: {
      items: {
        additionalProperties: false,
        properties: {
          detail: { maxLength: DELEGATION_RESULT_BOUNDS.maxDetailCharacters, type: 'string' },
          evidence: {
            items: {
              additionalProperties: false,
              properties: {
                line: { minimum: 1, type: ['integer', 'null'] },
                path: { maxLength: DELEGATION_RESULT_BOUNDS.maxPathCharacters, minLength: 1, type: 'string' },
              },
              required: ['path', 'line'],
              type: 'object',
            },
            maxItems: DELEGATION_RESULT_BOUNDS.maxEvidencePerFinding,
            type: 'array',
          },
          severity: { enum: [...DELEGATION_FINDING_SEVERITIES], type: 'string' },
          title: { maxLength: DELEGATION_RESULT_BOUNDS.maxTitleCharacters, minLength: 1, type: 'string' },
        },
        required: ['severity', 'title', 'detail', 'evidence'],
        type: 'object',
      },
      maxItems: DELEGATION_RESULT_BOUNDS.maxFindings,
      type: 'array',
    },
    limits: lineListSchema(DELEGATION_RESULT_BOUNDS.maxLimits, DELEGATION_RESULT_BOUNDS.maxLimitCharacters),
    summary: { maxLength: DELEGATION_RESULT_BOUNDS.maxSummaryCharacters, minLength: 1, type: 'string' },
  },
  required: ['summary', 'findings', 'coverage', 'checks', 'limits'],
  type: 'object',
} as const;

// ---------------------------------------------------------------------------------------------
// The prompt
// ---------------------------------------------------------------------------------------------

export interface DelegationPromptInput {
  /** The scope as actually given: file coverage and truncation, prepared by the engine. */
  readonly executed: DelegationExecutedScope;
  /** The patch prefix `executed.includedBytes` declares; already bounded by the caller. */
  readonly patch: string;
  readonly request: DelegationRequest;
  readonly scope: FrozenDelegationScope;
  /** The head commit's subject line, when known. */
  readonly subject: string | null;
}

/** Bytes of file listing the prompt carries at most; beside the bounded patch the prompt stays small. */
const PROMPT_FILE_LIST_BYTES = 16 * 1024;
/** Characters of one prompt line taken from a free-text field (subject, criterion, constraint). */
const PROMPT_LINE_CHARACTERS = 500;

const promptLine = (value: string | null): string => {
  const trimmed = value?.replace(/\s+/gu, ' ').trim() ?? '';
  return trimmed.length === 0 ? 'unavailable' : trimmed.slice(0, PROMPT_LINE_CHARACTERS);
};

/** LF and TAB are kept; every other C0 or C1 control character (CR included, so CRLF reads as LF) is dropped. */
const isObjectiveCharacter = (character: string): boolean => {
  const codePoint = character.codePointAt(0) ?? 0;
  return codePoint === 0x09 || codePoint === 0x0a || !(codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f));
};

/**
 * The objective as its own block: the caller's line breaks and tabs kept, the other control
 * characters removed, bounded by the request's own objective bound rather than a one-line cut.
 */
const objectiveBlock = (objective: string): string => {
  const kept = [...objective]
    .filter(isObjectiveCharacter)
    .join('')
    .trim()
    .slice(0, DELEGATION_BOUNDS.maxObjectiveCharacters);
  return kept.length === 0 ? 'unavailable' : kept;
};

const describeFrozenScope = (scope: FrozenDelegationScope): string => {
  if (scope.kind === 'range') {
    return `range ${scope.baseSha}..${scope.headSha} (${scope.commitCount} commit${scope.commitCount === 1 ? '' : 's'}), from ${promptLine(scope.baseRef)} to ${promptLine(scope.headRef)} — the committed range only, not the working tree.`;
  }
  const base =
    scope.base === 'empty-tree'
      ? 'against the empty tree (a root commit)'
      : `against its first parent ${scope.baseSha}`;
  return `commit ${scope.headSha} ${base} — one revision, not a branch or pull request.`;
};

const listFiles = (executed: DelegationExecutedScope): readonly string[] => {
  const listed: string[] = [];
  let listedBytes = 0;
  const encoder = new TextEncoder();
  for (const file of executed.files) {
    const line = `- ${file.path} (${file.coverage})`;
    const bytes = encoder.encode(line).byteLength + 1;
    if (listedBytes + bytes > PROMPT_FILE_LIST_BYTES) {
      break;
    }
    listed.push(line);
    listedBytes += bytes;
  }
  const unlisted = executed.fileCount - listed.length;
  return unlisted > 0 ? [...listed, `- and ${unlisted} more files not listed`] : listed;
};

const bulletList = (entries: readonly string[], none: string): readonly string[] =>
  entries.length === 0 ? [`- ${none}`] : entries.map((entry) => `- ${promptLine(entry)}`);

/**
 * The prompt the engine gives a delegated reviewer. Deterministic for the same input; bounded by
 * its parts (the request is bounded by its parser, the file listing by `PROMPT_FILE_LIST_BYTES`,
 * the patch by the caller). The patch sits between two marker lines that carry its SHA-256 so the
 * reviewer, and anyone reading the stored prompt, can tell data from instruction.
 */
export const buildDelegationPrompt = (input: DelegationPromptInput): string => {
  const { executed, request, scope } = input;
  return [
    'You are a delegated read-only reviewer for AI Usage. You review the change described below and nothing else.',
    `Do not modify files, do not commit, do not publish anything, and do not delegate to another agent. ${DELEGATION_PROMPT_DATA_SENTENCE}`,
    '',
    'Objective:',
    objectiveBlock(request.objective),
    `Task category: ${request.taskCategory}`,
    'Success criteria:',
    ...bulletList(request.criteria, 'none given'),
    'Constraints:',
    ...bulletList(request.constraints, 'none given'),
    '',
    `Scope: ${describeFrozenScope(scope)}`,
    `Head subject: "${promptLine(input.subject)}"`,
    `Checkout: ${request.checkout.path}. Patch paths are relative to the repository root.`,
    executed.truncated
      ? `The patch is truncated: ${executed.includedBytes} of ${executed.patchBytes} bytes are shown. Files marked partial or omitted below were not fully shown; your review must be explicitly partial and say what you could not assess.`
      : `The patch is complete: ${executed.patchBytes} bytes, ${executed.fileCount} file${executed.fileCount === 1 ? '' : 's'}.`,
    executed.workingTreeDirty
      ? 'The working tree has uncommitted changes to tracked files: a file you read shows the working tree, which may differ from the reviewed revision.'
      : 'A file you read shows the working tree at the time you read it.',
    'Files (coverage: complete, partial, omitted or binary):',
    ...listFiles(executed),
    '',
    'Output contract. Your final message must be exactly one JSON object, optionally inside one ```json fenced block, with nothing after it:',
    '{ "summary": string, "findings": [{ "severity": "blocker" | "major" | "minor" | "note", "title": string, "detail": string, "evidence": [{ "path": string, "line": integer | null }] }], "coverage": { "reviewed": string, "notReviewed": string[] }, "checks": string[], "limits": string[] }',
    `Keep it bounded: at most ${DELEGATION_RESULT_BOUNDS.maxFindings} findings with at most ${DELEGATION_RESULT_BOUNDS.maxEvidencePerFinding} evidence entries each, titles under ${DELEGATION_RESULT_BOUNDS.maxTitleCharacters} characters, details under ${DELEGATION_RESULT_BOUNDS.maxDetailCharacters}.`,
    'List in coverage.notReviewed what you could not review. List in checks what you actually did (reads, searches); never claim a command you did not run. List in limits what your review cannot establish.',
    '',
    `<<<patch sha256=${executed.patchSha256}`,
    `${input.patch}>>>end of patch`,
  ].join('\n');
};
