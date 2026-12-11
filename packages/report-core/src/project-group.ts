import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { decodeOwned } from './schema-boundary';

export interface ProjectSourceSelector {
  gitRemote?: string;
  machineId?: string;
  project?: string;
  sourcePath?: string;
}

export interface ProjectGroupConfig {
  id: string;
  name: string;
  sources: ProjectSourceSelector[];
}

export interface ProjectSourceIdentityInput {
  machineId: string;
  project: string;
  sourcePath?: string | null;
}

export interface ProjectSourceMatchInput extends ProjectSourceIdentityInput {
  gitRemote?: string | null;
}

const PROJECT_IDENTITY_SEPARATOR_PATTERN = /[\p{P}\p{S}\s]+/gu;

export const normalizeProjectIdentity = (value: string): string =>
  value.normalize('NFKC').toLowerCase().replace(PROJECT_IDENTITY_SEPARATOR_PATTERN, ' ').trim();

export const projectLabelWithMachine = (project: string, machine: string): string => {
  const projectLabel = project.trim() || '(unknown)';
  const machineLabel = machine.trim();
  if (!machineLabel) {
    return projectLabel;
  }

  const projectIdentity = normalizeProjectIdentity(projectLabel);
  const machineIdentity = normalizeProjectIdentity(machineLabel);
  const hasRedundantTerminalMachine =
    machineIdentity.length > 0 &&
    (projectIdentity === machineIdentity || projectIdentity.endsWith(` ${machineIdentity}`));
  return hasRedundantTerminalMachine ? projectLabel : `${projectLabel} — ${machineLabel}`;
};

export type ProjectGroupingWarningReason = 'unmatched-group' | 'partial-group' | 'broad-selector' | 'legacy-alias';

export interface ProjectGroupingWarning {
  groupId?: string;
  groupName?: string;
  message: string;
  operation: 'projectGrouping';
  reason: ProjectGroupingWarningReason;
}

export const projectSourceId = (source: ProjectSourceIdentityInput) =>
  [source.machineId, source.sourcePath || source.project].join('|');

/**
 * Inverse of `projectSourceId` for the machine-prefixed form: the remainder
 * after `${machineId}|`, or null when the id belongs to another machine or
 * carries nothing after the separator. Whether the remainder is a path or a
 * bare project name is the caller's concern.
 */
export const projectSourcePathFromId = (id: string, machineId: string): string | null => {
  const prefix = `${machineId}|`;
  if (!id.startsWith(prefix)) {
    return null;
  }
  const remainder = id.slice(prefix.length);
  return remainder.length > 0 ? remainder : null;
};

export const projectSourceSelectorFor = (source: ProjectSourceMatchInput): ProjectSourceSelector => ({
  machineId: source.machineId,
  ...(source.sourcePath ? { sourcePath: source.sourcePath } : { project: source.project }),
  ...(source.gitRemote ? { gitRemote: source.gitRemote } : {}),
});

export const projectSourceSelectorKey = (selector: ProjectSourceSelector) =>
  JSON.stringify([
    selector.machineId ?? '',
    selector.sourcePath ?? '',
    selector.project?.toLowerCase() ?? '',
    selector.gitRemote ?? '',
  ]);

export const projectSourceSelectorsEqual = (left: ProjectSourceSelector, right: ProjectSourceSelector) =>
  projectSourceSelectorKey(left) === projectSourceSelectorKey(right);

export const uniqueProjectSourceSelectors = (selectors: ProjectSourceSelector[]) => {
  const seen = new Set<string>();
  const result: ProjectSourceSelector[] = [];
  for (const selector of selectors) {
    const key = projectSourceSelectorKey(selector);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(selector);
    }
  }
  return result;
};

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

export const isProjectSourceSelector = (value: unknown): value is ProjectSourceSelector => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const hasSelector =
    record.gitRemote !== undefined ||
    record.machineId !== undefined ||
    record.project !== undefined ||
    record.sourcePath !== undefined;
  return (
    hasSelector &&
    (record.gitRemote === undefined || isNonEmptyString(record.gitRemote)) &&
    (record.machineId === undefined || isNonEmptyString(record.machineId)) &&
    (record.project === undefined || isNonEmptyString(record.project)) &&
    (record.sourcePath === undefined || isNonEmptyString(record.sourcePath))
  );
};

export const isProjectGroupConfig = (value: unknown): value is ProjectGroupConfig => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    isNonEmptyString(record.id) &&
    isNonEmptyString(record.name) &&
    Array.isArray(record.sources) &&
    record.sources.length > 0 &&
    record.sources.every(isProjectSourceSelector)
  );
};

type ProjectSourceSelectorKey = keyof ProjectSourceSelector;

const SELECTOR_KEYS: ProjectSourceSelectorKey[] = ['gitRemote', 'machineId', 'project', 'sourcePath'];

const selectorValuesConflict = (key: ProjectSourceSelectorKey, left: string | undefined, right: string | undefined) => {
  if (left === undefined || right === undefined) {
    return false;
  }
  return key === 'project' ? left.toLowerCase() !== right.toLowerCase() : left !== right;
};

export const projectSourceSelectorsOverlap = (left: ProjectSourceSelector, right: ProjectSourceSelector) =>
  !SELECTOR_KEYS.some((key) => selectorValuesConflict(key, left[key], right[key]));

// The project group configs schema (plan 148 packet E2): a yes/no decision that accepts exactly what the hand
// parser accepted, pinned by `quota-executor-context-characterization.test.ts`. Groups and selectors keep any
// other key, as they always did; a hole in a source list is skipped and kept; the parser returns its input.

/** Unknown keys are kept: the hand guards read only the keys they knew, string or symbol. */
const OPEN_KEYS = [Schema.Record(Schema.String, Schema.Unknown), Schema.Record(Schema.Symbol, Schema.Unknown)] as const;

const SelectorText = Schema.String.check(Schema.isMinLength(1));

const ProjectSourceSelectorSchema = Schema.StructWithRest(
  Schema.Struct({
    gitRemote: Schema.optional(SelectorText),
    machineId: Schema.optional(SelectorText),
    project: Schema.optional(SelectorText),
    sourcePath: Schema.optional(SelectorText),
  }),
  OPEN_KEYS,
).check(
  Schema.makeFilter(
    (selector) =>
      selector.gitRemote !== undefined ||
      selector.machineId !== undefined ||
      selector.project !== undefined ||
      selector.sourcePath !== undefined,
    { expected: 'at least one source selector' },
  ),
);

const decodeProjectSourceSelector = decodeOwned(ProjectSourceSelectorSchema);

/** At least one source; a hole is skipped (it counts toward the length), as the hand guard's `every` did. */
const ProjectSourceSelectorList = Schema.declare(
  (value: unknown): value is readonly (ProjectSourceSelector | undefined)[] =>
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((selector) => Result.isSuccess(decodeProjectSourceSelector(selector))),
  { expected: 'at least one source selector' },
);

const ProjectGroupConfigSchema = Schema.StructWithRest(
  Schema.Struct({ id: SelectorText, name: SelectorText, sources: ProjectSourceSelectorList }),
  OPEN_KEYS,
);

const decodeProjectGroupConfig = decodeOwned(ProjectGroupConfigSchema);

/** Every present group well formed (a hole passes here and is refused by the identity rule). */
const ProjectGroupConfigList = Schema.declare(
  (value: unknown): value is readonly (ProjectGroupConfig | undefined)[] =>
    Array.isArray(value) && value.every((group) => Result.isSuccess(decodeProjectGroupConfig(group))),
  { expected: 'a list of project groups' },
);

/** No hole and distinct ids: the hand parser's identity loop threw on a hole and on a repeated id. */
const hasDistinctGroupIds = (groups: readonly (ProjectGroupConfig | undefined)[]): boolean => {
  const ids = new Set<string>();
  for (let index = 0; index < groups.length; index += 1) {
    const group = groups[index];
    if (!Object.hasOwn(groups, index) || group === undefined || ids.has(group.id)) {
      return false;
    }
    ids.add(group.id);
  }
  return true;
};

/** No two groups share a source: a selector of one overlaps none of another's (holes skipped). */
const hasDisjointGroups = (groups: readonly (ProjectGroupConfig | undefined)[]): boolean =>
  groups.every(
    (left, leftIndex) =>
      left === undefined ||
      groups
        .slice(leftIndex + 1)
        .every(
          (right) =>
            right === undefined ||
            !left.sources.some((leftSelector) =>
              right.sources.some((rightSelector) => projectSourceSelectorsOverlap(leftSelector, rightSelector)),
            ),
        ),
  );

/** Project group configs as `parseProjectGroupConfigs` accepts them. */
export const ProjectGroupConfigsSchema = ProjectGroupConfigList.check(
  Schema.makeFilter(hasDistinctGroupIds, { expected: 'distinct project group ids' }),
  Schema.makeFilter(hasDisjointGroups, { expected: 'project groups without a shared source' }),
);

const decodeProjectGroupConfigs = decodeOwned(ProjectGroupConfigsSchema);

/**
 * Throws the message of refused configs: the first fault in the order they have always been read (shape,
 * then identity, then overlap). It only picks the message; the schema has already refused the value.
 */
const refuseProjectGroupConfigs = (value: unknown): never => {
  if (!(Array.isArray(value) && value.every(isProjectGroupConfig))) {
    throw new Error('Invalid project groups: every group must have an id, name, and at least one source selector');
  }
  const groups = value as ProjectGroupConfig[];
  const groupIds = new Set<string>();
  for (const group of groups) {
    if (groupIds.has(group.id)) {
      throw new Error(`Invalid project groups: duplicate id "${group.id}"`);
    }
    groupIds.add(group.id);
  }
  for (const [leftIndex, leftGroup] of groups.entries()) {
    for (const rightGroup of groups.slice(leftIndex + 1)) {
      const overlapping = leftGroup.sources.some((leftSelector) =>
        rightGroup.sources.some((rightSelector) => projectSourceSelectorsOverlap(leftSelector, rightSelector)),
      );
      if (overlapping) {
        throw new Error(
          `Invalid project groups: overlapping selectors between "${leftGroup.id}" and "${rightGroup.id}"`,
        );
      }
    }
  }
  throw new Error('Invalid project groups');
};

export const parseProjectGroupConfigs = (value: unknown): ProjectGroupConfig[] => {
  if (Result.isFailure(decodeProjectGroupConfigs(value))) {
    return refuseProjectGroupConfigs(value);
  }
  return value as ProjectGroupConfig[];
};

export const isProjectGroupConfigArray = (value: unknown): value is ProjectGroupConfig[] =>
  Result.isSuccess(decodeProjectGroupConfigs(value));

const matchesOptional = (actual: string | null | undefined, expected: string | undefined) =>
  expected === undefined || actual === expected;

const matchesProject = (actual: string, expected: string | undefined) =>
  expected === undefined || actual.toLowerCase() === expected.toLowerCase();

export const matchesProjectSourceSelector = (source: ProjectSourceMatchInput, selector: ProjectSourceSelector) =>
  matchesOptional(source.machineId, selector.machineId) &&
  matchesOptional(source.sourcePath, selector.sourcePath) &&
  matchesProject(source.project, selector.project) &&
  matchesOptional(source.gitRemote, selector.gitRemote);

export const projectSourceSelectorLabel = (selector: ProjectSourceSelector) =>
  [
    selector.machineId ? `machine=${selector.machineId}` : null,
    selector.sourcePath ? `path=${selector.sourcePath}` : null,
    selector.project ? `project=${selector.project}` : null,
    selector.gitRemote ? `git=${selector.gitRemote}` : null,
  ]
    .filter((item): item is string => item !== null)
    .join(', ');
