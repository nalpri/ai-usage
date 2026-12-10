import { contractSchema, utf8MaxBytes } from '@ai-usage/report-core/schema-boundary';
import { isPrintableSkillObservationText } from '@ai-usage/report-core/skill-observation';
import { SKILL_OBSERVATION_TIERS as skillObservationTiers } from '@ai-usage/report-core/skill-observation-evidence';
import { parseSkillConfigInput } from '@ai-usage/skills/config';
import { skillNamePattern, skillTargetIdPattern } from '@ai-usage/skills/shared';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { publicErrorMap } from './errors';
import { rpcProcedure } from './rpc-procedure';
import { boundedArray, boundedText, EmptyInput, JsonWireValue, jsonWire, jsonWithinBytes } from './schema-conventions';

const MAX_DISCOVERED_ENTRY_NAME_LENGTH = 255;

// One definition of "renderable as text", owned by `report-core` so the producer that filters
// against this rule and the schema that enforces it cannot drift apart.
const isControlFreeText = isPrintableSkillObservationText;

// Path separators and control characters are the only characters that could turn a reported entry
// name into something other than a leaf name.
const isSafeEntryName = (value: string): boolean =>
  isControlFreeText(value) && !(value.includes('/') || value.includes('\\'));
const boundedStringSchema = Schema.String.check(Schema.isMaxLength(4096));
const nonNegativeFiniteNumberSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
);
const skillNameSchema = Schema.String.check(Schema.isPattern(skillNamePattern));
// A runtime target may hold any directory entry, including names a managed skill could never carry
// (Codex writes its own `.system` directory). A discovered name is reported data, not an identifier,
// so it is bounded to one safe path segment instead of the managed-name pattern. Validating it like a
// managed name lets a single unrecognized entry reject the whole snapshot.
const discoveredEntryNameSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_DISCOVERED_ENTRY_NAME_LENGTH),
  Schema.makeFilter(isSafeEntryName, { message: 'A discovered entry name must be one path segment.' }),
  Schema.makeFilter((value) => value !== '.' && value !== '..', {
    message: 'A discovered entry name must not be a relative segment.',
  }),
);
const targetIdSchema = Schema.String.check(Schema.isPattern(skillTargetIdPattern));
const sha256Schema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const markdownContentSchema = Schema.String.check(utf8MaxBytes(262_144));
const projectMarkdownContentSchema = Schema.String.check(utf8MaxBytes(65_536));
// Trimmed first, then bounded: the bounds apply to the trimmed path, as before.
const projectPathSchema = Schema.String.pipe(Schema.decode(SchemaTransformation.trim())).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096),
);
const textEncoder = new TextEncoder();
const MAX_CONFIG_BYTES = 512 * 1024;
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MAX_RECONCILE_BYTES = 10 * 1024 * 1024;
const MAX_COLLECTION_BYTES = 8 * 1024 * 1024;
const MAX_MANAGED_MARKDOWN_DOCUMENT_BYTES = 320 * 1024;
const MAX_PROJECT_MARKDOWN_DOCUMENT_BYTES = 96 * 1024;
const MAX_PATH_CHARACTERS = 4096;
const MAX_COLLECTION_ITEMS = 4096;
const fitsJsonBytes = (value: unknown, maximumBytes: number): boolean =>
  textEncoder.encode(JSON.stringify(value)).byteLength <= maximumBytes;

type ParsedSkillConfig = ReturnType<typeof parseSkillConfigInput>;

const configPathsAreBounded = (config: ParsedSkillConfig): boolean => {
  const paths = [
    config.projectsRootPath,
    config.sourceRepoPath,
    ...(config.projectPaths ?? []),
    ...Object.values(config.targets ?? {}).map((target) => target.path),
  ];
  return paths.every((path) => path === undefined || path.length <= MAX_PATH_CHARACTERS);
};

const configCollectionsAreBounded = (config: ParsedSkillConfig): boolean => {
  const connectors = Object.values(config.connectors ?? {});
  return (
    (config.projectPaths?.length ?? 0) <= MAX_COLLECTION_ITEMS &&
    (config.ignoredTargetFindings?.length ?? 0) <= MAX_COLLECTION_ITEMS &&
    Object.keys(config.targets ?? {}).length <= MAX_COLLECTION_ITEMS &&
    connectors.length <= MAX_COLLECTION_ITEMS &&
    connectors.every((connector) => connector.consumesTargets.length <= MAX_COLLECTION_ITEMS)
  );
};

const diagnosticSchema = Schema.Struct({
  code: Schema.String,
  message: Schema.String,
  path: Schema.optional(boundedStringSchema),
  severity: Schema.Literals(['info', 'warning', 'error']),
  skillName: Schema.optional(skillNameSchema),
  targetId: Schema.optional(targetIdSchema),
  tokenMeasurement: Schema.optional(
    Schema.Struct({
      observed: nonNegativeFiniteNumberSchema,
      threshold: nonNegativeFiniteNumberSchema,
      unit: Schema.Literal('tokens'),
    }),
  ),
});

const SKILL_CONFIG_REFUSAL = 'Expected an exact bounded Skills config.';

/**
 * `parseSkillConfigInput`'s decision. The Skills package owns that reader, which also reads the persisted
 * config and drops unknown keys at every level (plan 148 C6), and exports no schema for it.
 */
const isSkillConfig = (value: unknown): value is ParsedSkillConfig => {
  try {
    parseSkillConfigInput(value);
    return true;
  } catch {
    return false;
  }
};

/**
 * A Skills config: accepted when the Skills reader accepts it, decoded to what that reader returns (unknown
 * keys dropped, targets in their written key order), then held to the public bounds the browser may send
 * and the server may answer. Every refusal but a non-JSON value reads `SKILL_CONFIG_REFUSAL`.
 */
export const skillManagementConfigSchema = contractSchema(
  jsonWire(
    Schema.declare(isSkillConfig, { message: SKILL_CONFIG_REFUSAL })
      .pipe(
        Schema.decodeTo(
          Schema.declare((value: unknown): value is ParsedSkillConfig => typeof value === 'object' && value !== null),
          SchemaTransformation.transform({ decode: parseSkillConfigInput, encode: (config) => config }),
        ),
      )
      .check(
        Schema.makeFilter(
          (config: ParsedSkillConfig) =>
            configPathsAreBounded(config) &&
            configCollectionsAreBounded(config) &&
            fitsJsonBytes(config, MAX_CONFIG_BYTES),
          { message: SKILL_CONFIG_REFUSAL },
        ),
      ),
  ),
);

const manifestSchema = Schema.Struct({
  description: Schema.optional(Schema.String),
  fields: boundedArray(
    Schema.Struct({
      key: Schema.String,
      kind: Schema.Literals(['standard', 'known-extension', 'unknown-extension']),
      value: JsonWireValue,
    }),
    MAX_COLLECTION_ITEMS,
  ),
  markdown: markdownContentSchema,
  name: Schema.optional(Schema.String),
});

const tokenCountSchema = Schema.Struct({
  approximate: Schema.Literal(true),
  references: nonNegativeFiniteNumberSchema,
  skillMd: nonNegativeFiniteNumberSchema,
  total: nonNegativeFiniteNumberSchema,
});

const sourceSkillSchema = Schema.Struct({
  description: Schema.String,
  diagnostics: boundedArray(diagnosticSchema, MAX_COLLECTION_ITEMS),
  enabled: Schema.Boolean,
  manifest: manifestSchema,
  name: skillNameSchema,
  path: boundedStringSchema,
  skillMdPath: boundedStringSchema,
  tokenCount: Schema.optional(tokenCountSchema),
  validationStatus: Schema.Literals(['valid', 'warning', 'invalid']),
});

const targetIdentitySchema = Schema.Struct({
  canonicalPath: boundedStringSchema,
  dev: Schema.String,
  ino: Schema.String,
});

const projectionBaseShape = {
  actualPath: Schema.optional(boundedStringSchema),
  diagnostics: boundedArray(diagnosticSchema, MAX_COLLECTION_ITEMS),
  expectedPath: boundedStringSchema,
  targetId: targetIdSchema,
  targetIdentity: Schema.optional(targetIdentitySchema),
};

const projectionSchema = Schema.Struct({
  ...projectionBaseShape,
  skillName: skillNameSchema,
  state: Schema.Literals([
    'linked',
    'missing',
    'broken-link',
    'wrong-target',
    'unmanaged-copy',
    'unmanaged-symlink',
    'duplicate-same-content',
    'duplicate-name-conflict',
    'disabled-exposed',
    'missing-target',
  ]),
});
const unmanagedEntrySchema = Schema.Struct({
  ...projectionBaseShape,
  entryName: discoveredEntryNameSchema,
  state: Schema.Literals(['unmanaged-copy', 'unmanaged-symlink']),
});

const skillManagementSnapshotShapeSchema = Schema.Struct({
  config: skillManagementConfigSchema,
  configured: Schema.Boolean,
  diagnostics: boundedArray(diagnosticSchema, MAX_COLLECTION_ITEMS),
  nativeRuleFindings: boundedArray(diagnosticSchema, MAX_COLLECTION_ITEMS),
  projections: boundedArray(projectionSchema, MAX_COLLECTION_ITEMS),
  skills: boundedArray(sourceSkillSchema, MAX_COLLECTION_ITEMS),
  sourceState: Schema.Struct({
    skillEnabledByName: Schema.Record(skillNameSchema, Schema.Boolean),
    skillOriginByName: Schema.optional(Schema.Record(skillNameSchema, Schema.String)),
    version: Schema.Literal(1),
  }),
  summary: Schema.Struct({
    activeSkillCount: nonNegativeFiniteNumberSchema,
    diagnosticCount: nonNegativeFiniteNumberSchema,
    healthyProjectionCount: nonNegativeFiniteNumberSchema,
    skillCount: nonNegativeFiniteNumberSchema,
    targetCount: nonNegativeFiniteNumberSchema,
    unhealthyProjectionCount: nonNegativeFiniteNumberSchema,
    unmanagedEntryCount: nonNegativeFiniteNumberSchema,
  }),
  targets: boundedArray(
    Schema.Struct({
      connectorId: Schema.optional(Schema.String),
      enabled: Schema.Boolean,
      id: targetIdSchema,
      kind: Schema.Literals(['standard-interop', 'native', 'custom']),
      label: Schema.String,
      missing: Schema.Boolean,
      observed: Schema.Boolean,
      path: boundedStringSchema,
      scope: Schema.Literals(['system', 'project']),
    }),
    MAX_COLLECTION_ITEMS,
  ),
  unmanagedEntries: boundedArray(unmanagedEntrySchema, MAX_COLLECTION_ITEMS),
});

export const skillManagementSnapshotSchema = contractSchema(
  jsonWire(skillManagementSnapshotShapeSchema).check(
    jsonWithinBytes(MAX_SNAPSHOT_BYTES, 'Skills snapshot exceeds its byte budget.'),
  ),
);

const projectionActionSchema = Schema.Union([
  Schema.Struct({
    path: boundedStringSchema,
    skillName: skillNameSchema,
    sourcePath: boundedStringSchema,
    targetId: targetIdSchema,
    targetIdentity: Schema.optional(targetIdentitySchema),
    type: Schema.Literal('create-symlink'),
  }),
  Schema.Struct({
    observedSourcePath: boundedStringSchema,
    path: boundedStringSchema,
    skillName: skillNameSchema,
    sourcePath: boundedStringSchema,
    targetId: targetIdSchema,
    targetIdentity: Schema.optional(targetIdentitySchema),
    type: Schema.Literals(['repair-symlink', 'unlink-managed-symlink']),
  }),
  Schema.Struct({
    path: boundedStringSchema,
    reason: Schema.String,
    skillName: skillNameSchema,
    targetId: targetIdSchema,
    type: Schema.Literals(['noop', 'refuse-unmanaged-mutation']),
  }),
]);

const skillReconcileResultShapeSchema = Schema.Struct({
  actions: boundedArray(projectionActionSchema, MAX_COLLECTION_ITEMS),
  snapshot: skillManagementSnapshotSchema,
});

export const skillReconcileResultSchema = contractSchema(
  jsonWire(skillReconcileResultShapeSchema).check(
    jsonWithinBytes(MAX_RECONCILE_BYTES, 'Skills reconcile result exceeds its byte budget.'),
  ),
);

const knownSkillProjectPathShapeSchema = Schema.Struct({
  groupId: Schema.optional(Schema.String),
  groupLabel: Schema.optional(Schema.String),
  label: Schema.String,
  machineLabel: Schema.optional(Schema.String),
  path: boundedStringSchema,
  project: Schema.String,
  sessions: nonNegativeFiniteNumberSchema,
});

export const knownSkillProjectPathSchema = contractSchema(jsonWire(knownSkillProjectPathShapeSchema));

const MAX_OBSERVED_SKILL_NAME_LENGTH = 512;
const MAX_OBSERVATION_HARNESSES = 32;
// One tally per harness × tier. Four harnesses times three tiers is twelve; the ceiling leaves room
// for a harness this build does not yet know about without ever admitting an unbounded list.
const MAX_OBSERVATION_TALLIES = 64;
const MAX_OBSERVATION_RESOLVED_PATHS = 8;
const MAX_OBSERVATION_BYTES = 2 * 1024 * 1024;

const isStrictIsoTimestamp = (value: unknown): value is string => {
  if (typeof value !== 'string') {
    return false;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
};

const observationTimestampSchema = Schema.declare(isStrictIsoTimestamp, {
  message: 'Expected a canonical ISO timestamp.',
});

/**
 * An observed skill name is reported data with an open vocabulary, not an identifier this product
 * issued. Harness-bundled skills, plugin-provided skills, and skills deleted since the observation
 * all appear here, and none of them need to match the managed-name pattern — validating this like a
 * managed name would reject exactly the population that carries the "invoked but unmanaged" verdict
 * (ADR 0022). Only control characters are refused, because they are the one class that could not be
 * rendered as text.
 */
const observedSkillNameSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(MAX_OBSERVED_SKILL_NAME_LENGTH),
  Schema.makeFilter(isControlFreeText, { message: 'An observed skill name must be printable text.' }),
);

const harnessKeySchema = boundedText(1, MAX_OBSERVED_SKILL_NAME_LENGTH);

/**
 * A count that cannot travel without its tier and its harness. There is deliberately no total here
 * and no per-harness roll-up: summing `declared` and `inferred` is a defect, and the wire shape
 * refuses to offer a field to sum them into.
 */
const skillObservationTallySchema = Schema.Struct({
  count: nonNegativeFiniteNumberSchema,
  harnessKey: harnessKeySchema,
  harnessLabel: Schema.String.check(Schema.isMaxLength(MAX_OBSERVED_SKILL_NAME_LENGTH)),
  lastObservedAt: observationTimestampSchema,
  tier: Schema.Literals(skillObservationTiers),
});

/**
 * The verdict, decided on the server where the inventory is (decision 3).
 *
 * - `invoked` — a managed skill some harness recorded being used.
 * - `invoked-unmanaged` — used, but resolving to no inventory entry: the adoption candidate.
 * - `offered-only` — the skill was put in front of a model and there is no evidence it was used.
 *   That is a fact about *offering*, not about use, so it can never carry an adoption verdict; the
 *   `exposed` tier is what a catalogue injection looks like, and a catalogue lists everything.
 * - `never-observed` — no harness that can observe recorded anything at all.
 */
export const skillObservationVerdicts = ['invoked', 'invoked-unmanaged', 'offered-only', 'never-observed'] as const;

const observedSkillSchema = Schema.Struct({
  /**
   * Managed *and* projected everywhere *and* never invoked. Computed from the inventory's
   * projections rather than from managed-ness alone: a skill that is not actually installed in
   * every runtime has an unremarkable reason to be unused, and proposing its deletion on that
   * evidence would be wrong.
   */
  deletionCandidate: Schema.Boolean,
  lastObservedAt: Schema.NullOr(observationTimestampSchema),
  /** Whether the name resolves to an entry in the managed inventory. */
  managed: Schema.Boolean,
  /** Whether every projection this skill has is healthy, and it has at least one. */
  projectedEverywhere: Schema.Boolean,
  // Empty is the unresolved case and is carried, not dropped.
  resolvedPaths: boundedArray(boundedStringSchema, MAX_OBSERVATION_RESOLVED_PATHS),
  /**
   * The skill resolved to more directories than this list carries. Required, not optional: every
   * bound in this family reports itself, and an omitted flag would let a producer ship a short list
   * that reads as complete.
   */
  resolvedPathsTruncated: Schema.Boolean,
  skillName: observedSkillNameSchema,
  /** A skill can appear with no tallies: that is the never-observed verdict, not a dropped row. */
  tallies: boundedArray(skillObservationTallySchema, MAX_OBSERVATION_TALLIES),
  /**
   * Where an unmanaged name lives, decided at the join from data the read already carries
   * (runtime-directory unmanaged entries and known project paths). It refines the adoption verdict
   * for presentation — three populations calling for three different treatments — without touching
   * verdict semantics (ADR 0022):
   *
   * - `runtime-installed` — the name has an unmanaged entry in a runtime skills directory. This is
   *   the adoptable backlog: files this product could own.
   * - `project-owned` — a resolved directory sits inside a known project. Deliberately
   *   project-scoped; adopting it would change its ownership, not repair an omission.
   * - `external` — everything else: harness-bundled, plugin-provided, or since deleted.
   *
   * `null` for managed names, whose home is the source repository and needs no classifying.
   */
  unmanagedResidence: Schema.NullOr(Schema.Literals(['runtime-installed', 'project-owned', 'external'])),
  verdict: Schema.Literals(skillObservationVerdicts),
  /**
   * The read was bounded or skipped rows, so this verdict rests on an incomplete absence. Set only
   * where absence is what the verdict claims — a positive verdict is not weakened by a short read.
   */
  verdictProvisional: Schema.Boolean,
});

/**
 * Harness coverage is enumerated rather than implied. `not-observable` is what keeps a harness with
 * no collector — Cursor today — from being rendered as a harness that observed nothing.
 */
const skillObservationHarnessSchema = Schema.Struct({
  harnessKey: harnessKeySchema,
  label: boundedText(1, MAX_OBSERVED_SKILL_NAME_LENGTH),
  observability: Schema.Literals(['observable', 'not-observable']),
});

/**
 * Which harnesses each incompleteness belongs to.
 *
 * On the wire because a count on this surface always belongs to one harness, so the browser must be
 * able to render Claude Code's fully-collected invocations as an exact number while Codex's are
 * floors. Without this field the two global booleans are the only answer available, and one
 * harness's rejected line hedges every number on the page (ADR 0022 decision 4: provenance is per
 * metric, not global).
 *
 * The `*Unattributed` flags are the fail-closed half: some losses cannot name a harness — a bounded
 * read stops somewhere in a recency-ordered stream, and a refusal count does not carry whose row it
 * refused — and those hedge every harness, including one with a clean producer answer.
 *
 * Both lists are bounded by the harness roster cap, because a harness that cannot appear in
 * `harnesses` has no count on this surface to qualify. The server clamps to this cap and sets the
 * matching unattributed flag when it does, so a truncated list never reads as a complete one.
 */
const skillObservationHarnessIncompletenessSchema = Schema.Struct({
  exposure: boundedArray(harnessKeySchema, MAX_OBSERVATION_HARNESSES),
  exposureUnattributed: Schema.Boolean,
  invocation: boundedArray(harnessKeySchema, MAX_OBSERVATION_HARNESSES),
  invocationUnattributed: Schema.Boolean,
});

const skillObservationsShapeSchema = Schema.Struct({
  harnesses: Schema.Array(skillObservationHarnessSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_OBSERVATION_HARNESSES),
  ),
  /** Per-harness detail behind the two global bounds below; see the schema's own doc comment. */
  harnessIncompleteness: skillObservationHarnessIncompletenessSchema,
  /**
   * The `declared`/`inferred` read reached its own budget, so invocation evidence is incomplete.
   *
   * Distinct from `lowerBound`, and the distinction is the point. Exposure is written once per
   * catalogue entry per session, so it dwarfs the invocation tiers and a read that truncates it is
   * routine. Only this flag says the evidence behind "never invoked" was itself cut short — which is
   * why it, and not `lowerBound`, is what makes an absence verdict provisional.
   */
  invocationLowerBound: Schema.Boolean,
  /**
   * The read stopped at its bound, so every count is a lower bound rather than a number.
   *
   * This and `invocationLowerBound` stay **global on purpose**. Every cross-harness claim —
   * `deletionCandidate`, `never-observed`, `offered-only`, `verdictProvisional` — asserts that a
   * skill was not invoked in *any* observable harness, and one harness's short evidence is enough to
   * make that unprovable. `harnessIncompleteness` refines a number that already belongs to one
   * harness; it must never be substituted for these in a claim about all of them.
   */
  lowerBound: Schema.Boolean,
  /** At least one expected producer lacks usable current state (missing, stale, disabled, or omitted). */
  producerCompletenessMissing: Schema.Boolean,
  /**
   * End-to-end expiry of the producer-completeness proof behind this response. `null` explicitly
   * means no time-bounded proof is available; consumers must then qualify absence as provisional.
   */
  producerProofValidUntil: Schema.NullOr(observationTimestampSchema),
  skills: boundedArray(observedSkillSchema, MAX_COLLECTION_ITEMS),
  /** Persisted rows the reader could not re-validate. Reported, never folded into a count. */
  skipped: nonNegativeFiniteNumberSchema,
});

export const skillObservationsSchema = contractSchema(
  jsonWire(skillObservationsShapeSchema).check(
    jsonWithinBytes(MAX_OBSERVATION_BYTES, 'Skill observations exceed their byte budget.'),
  ),
);

/**
 * The response caps, published so the server can clamp *to* them instead of assembling a response
 * this schema will reject. A store may legitimately hold more skills or more bytes than one
 * response carries; the producer's job is to bound and say so, not to fail.
 *
 * Every cap the assembled response can grow past is published, not only the ones the read applies:
 * the read is clamped before the inventory join, and the join adds rows, harness keys, and fields.
 * A cap that only the pre-join read knows about is a cap the final payload can still exceed.
 */
export const MAX_SKILL_OBSERVATION_SKILLS = MAX_COLLECTION_ITEMS;
export const MAX_SKILL_OBSERVATIONS_RESPONSE_BYTES = MAX_OBSERVATION_BYTES;
export const MAX_SKILL_OBSERVATION_HARNESS_ROSTER = MAX_OBSERVATION_HARNESSES;
export const MAX_SKILL_OBSERVATION_SKILL_TALLIES = MAX_OBSERVATION_TALLIES;
export const MAX_SKILL_OBSERVATION_SKILL_RESOLVED_PATHS = MAX_OBSERVATION_RESOLVED_PATHS;

const projectSkillObservationSchema = Schema.Struct({
  description: Schema.String,
  diagnostics: boundedArray(diagnosticSchema, MAX_COLLECTION_ITEMS),
  invocation: Schema.Literals(['auto', 'manual']),
  markdownReadable: Schema.Boolean,
  name: skillNameSchema,
  path: boundedStringSchema,
  placement: Schema.Literals(['owned-directory', 'symlink-to-source', 'project-symlink', 'external-symlink']),
  runtimeDirId: Schema.Literals(['claude-project', 'agents-project']),
  skillMdPath: boundedStringSchema,
  tokenCount: Schema.optional(tokenCountSchema),
  validationStatus: Schema.Literals(['valid', 'warning', 'invalid']),
});

const projectSkillInventoryShapeSchema = Schema.Struct({
  diagnostics: boundedArray(diagnosticSchema, MAX_COLLECTION_ITEMS),
  observations: boundedArray(projectSkillObservationSchema, MAX_COLLECTION_ITEMS),
  projectPath: boundedStringSchema,
});

export const projectSkillInventorySchema = contractSchema(jsonWire(projectSkillInventoryShapeSchema));

const skillMarkdownDocumentShapeSchema = Schema.Struct({
  content: markdownContentSchema,
  path: boundedStringSchema,
  sha256: sha256Schema,
  skillName: skillNameSchema,
});

const projectSkillMarkdownDocumentShapeSchema = Schema.Struct({
  content: projectMarkdownContentSchema,
  path: boundedStringSchema,
  skillName: skillNameSchema,
  truncated: Schema.Boolean,
});

export const skillMarkdownDocumentSchema = contractSchema(
  jsonWire(skillMarkdownDocumentShapeSchema).check(
    jsonWithinBytes(MAX_MANAGED_MARKDOWN_DOCUMENT_BYTES, 'Managed Skills markdown document exceeds its byte budget.'),
  ),
);
export const projectSkillMarkdownDocumentSchema = contractSchema(
  jsonWire(projectSkillMarkdownDocumentShapeSchema).check(
    jsonWithinBytes(MAX_PROJECT_MARKDOWN_DOCUMENT_BYTES, 'Project Skills markdown document exceeds its byte budget.'),
  ),
);

export const skillMarkdownSaveResultSchema = contractSchema(
  jsonWire(
    Schema.Union([
      Schema.Struct({ reason: Schema.Literals(['conflict', 'not-found', 'too-large']) }),
      Schema.Struct({
        document: skillMarkdownDocumentSchema,
        snapshot: skillManagementSnapshotSchema,
      }),
    ]),
  ).check(jsonWithinBytes(MAX_RECONCILE_BYTES, 'Managed Skills markdown save result exceeds its byte budget.')),
);

export const saveSkillMarkdownInputSchema = contractSchema(
  jsonWire(
    Schema.Struct({
      baseSha256: sha256Schema,
      content: markdownContentSchema,
      skillName: skillNameSchema,
    }),
  ).check(
    jsonWithinBytes(MAX_MANAGED_MARKDOWN_DOCUMENT_BYTES, 'Managed Skills markdown input exceeds its byte budget.'),
  ),
);

export const projectSkillMarkdownInputSchema = contractSchema(
  jsonWire(
    Schema.Struct({
      projectPath: projectPathSchema,
      runtimeDirId: Schema.Literals(['claude-project', 'agents-project']),
      skillName: skillNameSchema,
    }),
  ),
);

export const skillToggleInputSchema = contractSchema(
  jsonWire(
    Schema.Struct({
      enabled: Schema.Boolean,
      skillName: skillNameSchema,
    }),
  ),
);

export const skillNameInputSchema = contractSchema(jsonWire(Schema.Struct({ skillName: skillNameSchema })));
export const skillTargetInputSchema = contractSchema(jsonWire(Schema.Struct({ targetId: targetIdSchema })));

export const knownSkillProjectPathsSchema = contractSchema(
  // Mutable: the Skills capability types name these lists `T[]`.
  jsonWire(Schema.mutable(Schema.Array(knownSkillProjectPathSchema))).check(
    Schema.isMaxLength(MAX_COLLECTION_ITEMS),
    jsonWithinBytes(MAX_COLLECTION_BYTES, 'Known Skills project paths exceed their byte budget.'),
  ),
);

export const projectSkillInventoriesSchema = contractSchema(
  jsonWire(Schema.mutable(Schema.Array(projectSkillInventorySchema))).check(
    Schema.isMaxLength(MAX_COLLECTION_ITEMS),
    jsonWithinBytes(MAX_COLLECTION_BYTES, 'Project Skills inventories exceed their byte budget.'),
  ),
);

export const skillsErrorMap = {
  ForbiddenDemo: {
    data: publicErrorMap.Unavailable.data,
    message: 'Skills are unavailable in demo mode.',
    status: 403,
  },
  InvalidInput: {
    data: publicErrorMap.Unavailable.data,
    message: 'The Skills request is invalid.',
    status: 400,
  },
  SkillsConflict: {
    data: publicErrorMap.Unavailable.data,
    message: 'Skills state changed. Refresh and try again.',
    status: 409,
  },
  Unavailable: {
    data: publicErrorMap.Unavailable.data,
    message: 'Skills are unavailable.',
    status: 503,
  },
} as const;

export const skillsContract = {
  createTargetDirectory: rpcProcedure({
    errors: skillsErrorMap,
    method: 'POST',
    path: '/skills/targets',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(skillTargetInputSchema)
    .output(skillManagementSnapshotSchema),
  projectInventories: rpcProcedure({
    errors: skillsErrorMap,
    method: 'GET',
    path: '/skills/inventories',
    requestSize: 'none',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(EmptyInput)
    .output(projectSkillInventoriesSchema),
  knownProjectPaths: rpcProcedure({
    errors: skillsErrorMap,
    method: 'GET',
    path: '/skills/known-paths',
    requestSize: 'none',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(EmptyInput)
    .output(knownSkillProjectPathsSchema),
  observations: rpcProcedure({
    errors: skillsErrorMap,
    method: 'GET',
    path: '/skills/observations',
    requestSize: 'none',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(EmptyInput)
    .output(skillObservationsSchema),
  managedMarkdown: rpcProcedure({
    errors: skillsErrorMap,
    method: 'POST',
    path: '/skills/markdown/read',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(skillNameInputSchema)
    .output(skillMarkdownDocumentSchema),
  previewReconcileAll: rpcProcedure({
    errors: skillsErrorMap,
    method: 'GET',
    path: '/skills/reconcile/preview',
    requestSize: 'none',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(EmptyInput)
    .output(skillReconcileResultSchema),
  projectMarkdown: rpcProcedure({
    errors: skillsErrorMap,
    method: 'GET',
    path: '/skills/project-markdown',
    requestSize: 'bounded-url',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(projectSkillMarkdownInputSchema)
    .output(projectSkillMarkdownDocumentSchema),
  reconcileAll: rpcProcedure({
    errors: skillsErrorMap,
    method: 'POST',
    path: '/skills/reconcile',
    requestSize: 'none',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(EmptyInput)
    .output(skillReconcileResultSchema),
  reconcileOne: rpcProcedure({
    errors: skillsErrorMap,
    method: 'POST',
    path: '/skills/reconcile/:skillName',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(skillNameInputSchema)
    .output(skillReconcileResultSchema),
  refreshSnapshot: rpcProcedure({
    errors: skillsErrorMap,
    method: 'POST',
    path: '/skills/refresh',
    requestSize: 'none',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(EmptyInput)
    .output(skillManagementSnapshotSchema),
  saveConfig: rpcProcedure({
    errors: skillsErrorMap,
    method: 'POST',
    path: '/skills/config',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(skillManagementConfigSchema)
    .output(skillManagementSnapshotSchema),
  saveManagedMarkdown: rpcProcedure({
    errors: skillsErrorMap,
    method: 'POST',
    path: '/skills/markdown',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(saveSkillMarkdownInputSchema)
    .output(skillMarkdownSaveResultSchema),
  snapshot: rpcProcedure({
    errors: skillsErrorMap,
    method: 'GET',
    path: '/skills',
    requestSize: 'none',
    responseSize: 'bounded-json',
    transport: 'query',
  })
    .input(EmptyInput)
    .output(skillManagementSnapshotSchema),
  toggleProjection: rpcProcedure({
    errors: skillsErrorMap,
    method: 'POST',
    path: '/skills/toggle',
    requestSize: 'bounded-rpc-json',
    responseSize: 'bounded-json',
    transport: 'mutation',
  })
    .input(skillToggleInputSchema)
    .output(skillReconcileResultSchema),
};

export const skillsProcedureIntents = {
  createTargetDirectory: 'mutation',
  projectInventories: 'query',
  knownProjectPaths: 'query',
  observations: 'query',
  managedMarkdown: 'query',
  previewReconcileAll: 'query',
  projectMarkdown: 'query',
  reconcileAll: 'mutation',
  reconcileOne: 'mutation',
  refreshSnapshot: 'mutation',
  saveConfig: 'mutation',
  saveManagedMarkdown: 'mutation',
  snapshot: 'query',
  toggleProjection: 'mutation',
} as const;

export type KnownSkillProjectPath = typeof knownSkillProjectPathSchema.Type;
export type ProjectSkillInventory = typeof projectSkillInventorySchema.Type;
export type ProjectSkillMarkdownDocument = typeof projectSkillMarkdownDocumentSchema.Type;
export type ProjectSkillMarkdownInput = typeof projectSkillMarkdownInputSchema.Type;
export type SaveSkillMarkdownInput = typeof saveSkillMarkdownInputSchema.Type;
export type SkillManagementConfig = typeof skillManagementConfigSchema.Type;
export type SkillManagementSnapshot = typeof skillManagementSnapshotSchema.Type;
export type SkillMarkdownDocument = typeof skillMarkdownDocumentSchema.Type;
export type SkillMarkdownSaveResult = typeof skillMarkdownSaveResultSchema.Type;
export type SkillNameInput = typeof skillNameInputSchema.Type;
export type SkillObservations = typeof skillObservationsSchema.Type;
export type SkillObservationHarnessIncompleteness = typeof skillObservationHarnessIncompletenessSchema.Type;
export type ObservedSkill = typeof observedSkillSchema.Type;
export type SkillObservationTally = typeof skillObservationTallySchema.Type;
export type SkillObservationHarness = typeof skillObservationHarnessSchema.Type;
export type SkillObservationVerdict = (typeof skillObservationVerdicts)[number];
export type SkillUnmanagedResidence = NonNullable<ObservedSkill['unmanagedResidence']>;
/**
 * Re-exported so browser code never has to reach past the contract for the tier vocabulary
 * (ADR 0010/0012). The values themselves are owned by `report-core`.
 */
export {
  SKILL_OBSERVATION_TIERS,
  type SkillObservationTier,
  skillObservationHarnessInvocationIsComplete,
  skillObservationHarnessSignalsAreComplete,
} from '@ai-usage/report-core/skill-observation-evidence';
/**
 * The per-tally bound predicate, re-exported for the same reason as the tier vocabulary: browser
 * code answers "is this number exact?" from the contract alone and never reaches past it.
 */
export { skillObservationTallyIsLowerBound } from '@ai-usage/report-core/skill-observation-summary';
export type SkillReconcileResult = typeof skillReconcileResultSchema.Type;
export type SkillTargetInput = typeof skillTargetInputSchema.Type;
export type SkillToggleInput = typeof skillToggleInputSchema.Type;
