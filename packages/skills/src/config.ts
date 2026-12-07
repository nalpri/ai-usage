import * as Exit from 'effect/Exit';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import type * as SchemaAST from 'effect/SchemaAST';
import * as SchemaIssue from 'effect/SchemaIssue';
import type {
  SkillManagementConfig,
  SkillManagementTargetConfig,
  SkillMutationInput,
  SkillTargetDirectoryInput,
  SkillToggleInput,
} from './contracts';
import { isRecord } from './diagnostics';
import { SkillNameSchema, TargetIdSchema } from './shared';
import { decodeOrThrow, NonEmptyString, optionalField, required, withoutUndefined } from './validation';

// Struct fields are listed in the order the fields are checked: with several faults, the first
// field's message wins, as it did in the hand parsers. Do not sort them.

const objectMessage = 'must be an object';
const booleanMessage = 'must be a boolean';
const stringArrayMessage = 'must be an array of strings';
const positiveNumberMessage = 'must be a positive number';

const SkillBoolean = required(Schema.Boolean, booleanMessage);

/** An array whose present entries are strings; the array itself is returned, as before. */
const StringArray = required(
  Schema.declare(
    (value: unknown): value is readonly string[] =>
      Array.isArray(value) && value.every((entry) => typeof entry === 'string'),
  ),
  stringArrayMessage,
);

const NonEmptyStringArray = StringArray.check(
  Schema.makeFilter((entries: readonly string[]) => entries.every((entry) => entry.trim().length > 0), {
    message: 'must contain only non-empty strings',
  }),
);

const PositiveNumber = required(Schema.Number, positiveNumberMessage).check(
  Schema.makeFilter((value: number) => Number.isFinite(value) && value > 0, { message: positiveNumberMessage }),
);

const decodeTargetId = Schema.decodeUnknownResult(TargetIdSchema);

/**
 * A record keyed by target ids, checked entry by entry in key order: the id first, then its value.
 * `Schema.Record` cannot express it: with unknown keys dropped it drops a key that fails the key
 * schema instead of refusing it, and it checks every value before any key.
 */
const targetKeyedRecord = <S extends Schema.Top>(value: S) =>
  Schema.declareConstructor<Readonly<Record<string, S['Type']>>, Readonly<Record<string, S['Encoded']>>>()(
    [value],
    ([valueCodec]) => {
      const decodeValue = Schema.decodeUnknownResult(valueCodec);
      const decodeEntry = (
        key: string,
        entry: unknown,
        options: SchemaAST.ParseOptions,
      ): Result.Result<S['Type'], SchemaIssue.Issue> => {
        const id = decodeTargetId(key);
        if (Result.isFailure(id)) {
          return Result.fail(new SchemaIssue.Pointer([key], id.failure.issue));
        }
        const decoded = decodeValue(entry, options);
        return Result.isSuccess(decoded)
          ? Result.succeed(decoded.success)
          : Result.fail(new SchemaIssue.Pointer([key], decoded.failure.issue));
      };
      return (input, ast, options) => {
        if (!isRecord(input)) {
          return Exit.fail(new SchemaIssue.InvalidType(ast, input, options));
        }
        const output: Record<string, S['Type']> = {};
        const issues: SchemaIssue.Issue[] = [];
        for (const [key, entry] of Object.entries(input)) {
          const decoded = decodeEntry(key, entry, options);
          if (Result.isSuccess(decoded)) {
            output[key] = decoded.success;
            continue;
          }
          issues.push(decoded.failure);
          if (options.errors !== 'all') {
            break;
          }
        }
        const [first, ...rest] = issues;
        return first === undefined
          ? Exit.succeed(output)
          : Exit.fail(new SchemaIssue.Composite(ast, [first, ...rest], input, options));
      };
    },
    { message: objectMessage },
  );

const TargetSchema = required(
  Schema.Struct({
    kind: required(Schema.Literals(['standard-interop', 'native', 'custom']), 'must be a supported target kind'),
    scope: required(Schema.Literals(['system', 'project']), 'must be a supported target scope'),
    enabled: SkillBoolean,
    path: NonEmptyString,
  }),
  objectMessage,
);

/** The ids a connector consumes are checked after its fields, as the hand parser did. */
const ConnectorSchema = required(
  Schema.Struct({
    consumesTargets: StringArray,
    enabled: SkillBoolean,
  }),
  objectMessage,
).check(
  Schema.makeFilter((connector) => {
    for (const targetId of connector.consumesTargets) {
      const decoded = decodeTargetId(targetId);
      if (Result.isFailure(decoded)) {
        return decoded.failure.issue;
      }
    }
  }),
);

const TokenThresholdSchema = required(
  Schema.Struct({
    high: PositiveNumber,
    warn: PositiveNumber,
  }),
  objectMessage,
);

const TokenThresholdsSchema = required(
  Schema.Struct({
    referenceFile: TokenThresholdSchema,
    skillMd: TokenThresholdSchema,
    totalSkill: TokenThresholdSchema,
  }),
  objectMessage,
);

const SkillConfigSchema = required(
  Schema.Struct({
    sourceRepoPath: optionalField(NonEmptyString, 'must be a non-empty string'),
    projectsRootPath: optionalField(NonEmptyString, 'must be a non-empty string'),
    projectPaths: optionalField(NonEmptyStringArray, stringArrayMessage),
    targets: optionalField(targetKeyedRecord(TargetSchema), objectMessage),
    connectors: optionalField(targetKeyedRecord(ConnectorSchema), objectMessage),
    tokenThresholds: optionalField(TokenThresholdsSchema, objectMessage),
    ignoredTargetFindings: optionalField(StringArray, stringArrayMessage),
  }),
  objectMessage,
);

const SkillMutationInputSchema = required(
  Schema.Struct({
    skillName: SkillNameSchema,
    targetId: TargetIdSchema,
    enabled: optionalField(Schema.Boolean, booleanMessage),
  }),
  objectMessage,
);

const SkillToggleInputSchema = required(
  Schema.Struct({
    enabled: SkillBoolean,
    skillName: SkillNameSchema,
  }),
  objectMessage,
);

const SkillTargetDirectoryInputSchema = required(Schema.Struct({ targetId: TargetIdSchema }), objectMessage);

const decodeSkillConfig = decodeOrThrow(SkillConfigSchema, 'skills config');
const decodeSkillMutationInput = decodeOrThrow(SkillMutationInputSchema, 'skill mutation input');

export const parseSkillMutationInput = (value: unknown): SkillMutationInput =>
  withoutUndefined(decodeSkillMutationInput(value));

export const parseSkillToggleInput: (value: unknown) => SkillToggleInput = decodeOrThrow(
  SkillToggleInputSchema,
  'skill toggle input',
);

export const parseSkillTargetDirectoryInput: (value: unknown) => SkillTargetDirectoryInput = decodeOrThrow(
  SkillTargetDirectoryInputSchema,
  'skill target directory input',
);

/**
 * Each target rebuilt in the key order the hand parser wrote (enabled, kind, path, scope): the
 * parsed config is written back to the operator's config file as it comes out, and the struct
 * lists the target fields in check order instead.
 */
const targetsInWrittenOrder = (
  targets: Readonly<Record<string, SkillManagementTargetConfig>>,
): Record<string, SkillManagementTargetConfig> =>
  Object.fromEntries(
    Object.entries(targets).map(([targetId, target]) => [
      targetId,
      { enabled: target.enabled, kind: target.kind, path: target.path, scope: target.scope },
    ]),
  );

export const parseSkillConfigInput = (value: unknown): SkillManagementConfig => {
  const config = withoutUndefined(decodeSkillConfig(value));
  // Overwriting `targets` keeps its place among the config's keys.
  return config.targets === undefined ? config : { ...config, targets: targetsInWrittenOrder(config.targets) };
};
