/**
 * Writes the golden files of this directory from the TypeScript code: `bun crates/ai-usage-config/tests/golden/make.js`.
 * Synthetic data only, in throwaway directories. The TypeScript application runs the configuration of an installation,
 * so its file is a module that parses the same JSON.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const source = (file) => import(path.join(root, file));
const { Effect, Result } = await import(Bun.resolveSync('effect', path.join(root, 'packages/local-machine/src')));
const { createLocalHistoryStorage, LocalHistoryStorage } = await source('packages/local-machine/src/local-history.ts');
const { formatLocalHistoryError } = await source('packages/local-machine/src/errors.ts');
const { readAiUsageConfig, readMachineConfigIfPresent, readMergedAiUsageConfigFrom } = await source(
  'packages/local-machine/src/machine-config.ts',
);
const { resolvePathCandidates, resolvePaths } = await source('packages/local-machine/src/platform-paths.ts');
const { collectionSourceDefinitions, resolveSourceEnabled } = await source(
  'packages/report-core/src/source-control.ts',
);
const { parseSkillConfigInput } = await source('packages/skills/src/config.ts');
const { resolveUsageRuntimePaths } = await source('packages/usage-engine-control/src/runtime-paths.ts');
const { usageStorePath } = await source('packages/usage-store/src/machine-fleet.ts');

const write = (name, value) => Bun.write(path.join(import.meta.dir, name), `${JSON.stringify(value, null, 2)}\n`);

/** Reads with the files in place, and says what came out with the places named. */
const reading = async (effect, files) => {
  const home = await mkdtemp(path.join(tmpdir(), 'ai-usage-golden-home-'));
  const installation = await mkdtemp(path.join(tmpdir(), 'ai-usage-golden-installation-'));
  try {
    const directory = path.join(home, '.config', 'ai-usage');
    await mkdir(directory, { mode: 0o700, recursive: true });
    for (const [name, text] of Object.entries(files.home)) {
      await writeFile(path.join(directory, name), text, { mode: 0o600 });
    }
    if (files.installation !== undefined) {
      await writeFile(
        path.join(installation, 'ai-usage.config.ts'),
        `export default JSON.parse(${JSON.stringify(files.installation)});\n`,
      );
    }
    const result = await Effect.runPromise(
      Effect.result(
        effect(installation).pipe(Effect.provideService(LocalHistoryStorage, createLocalHistoryStorage(home))),
      ),
    );
    if (Result.isSuccess(result)) {
      // As text: the order of the members counts, and the reader of this file must not change the numbers.
      return { value: JSON.stringify(result.success) };
    }
    const message = formatLocalHistoryError(result.failure);
    return {
      refusal: message
        .replaceAll(home, '<home>')
        .replaceAll(installation, '<installation>')
        .replaceAll('ai-usage.config.ts', 'ai-usage.config.json'),
    };
  } finally {
    await rm(home, { force: true, recursive: true });
    await rm(installation, { force: true, recursive: true });
  }
};

const account = { ghUser: 'fixture-user', host: 'github.com', owner: 'fixture-owner' };
const group = (id, ...sources) => ({ id, name: `Group ${id}`, sources });
const target = { enabled: true, kind: 'native', path: '/work/skills', scope: 'system' };
const numbered = (count, name) => Array.from({ length: count }, (_, index) => name(index));
const aliases = (count) =>
  Object.fromEntries(numbered(count, (index) => [`alias-${index}.example.test`, 'github.com']));
const labels = (count, label = 'A name') => numbered(count, (index) => ({ campaignKey: `key-${index}`, label }));
const site = (last) => `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.${'e'.repeat(last)}`;

const EVERY_SECTION = {
  campaignLabelOverrides: [{ campaignKey: 'machine-corpus:codex:root-a', label: 'Corpus campaign' }],
  cursor: {
    clusterGapMs: 1_800_000,
    maxSessionSpanMs: 14_400_000,
    reconcileWindowMs: 600_000,
    usageExportDir: '/work/example/cursor-exports',
    usageExportPaths: ['/work/example/cursor-usage.csv'],
    user: 'corpus-user@example.test',
  },
  delegation: {
    defaults: { maxAttempts: 2, reservePercent: 25 },
    models: [{ declaredAt: '2026-12-01T08:00:00Z', id: 'opus', provider: 'anthropic' }],
    preferences: { harnesses: ['claude-code'], nearResetMinutes: 45 },
    routes: [{ accountScope: 'personal', context: 'personal', harness: 'claude-code' }],
    rules: [{ effect: 'forbid', id: 'no-work-on-personal', match: { githubOwner: 'corpus-org' } }],
  },
  github: {
    accounts: [account],
    enabled: true,
    hostAliases: { 'github-alias.example.test': 'github.com' },
    sharedBranches: ['release'],
  },
  jira: { enabled: true, handedOffStatuses: ['In Review'], site: 'corpus.example.test' },
  projectAliases: [{ match: ['/work/example/project*'], name: 'project' }],
  projectGroups: [group('corpus', { machineId: 'machine-corpus', sourcePath: '/work/example/project' })],
  routing: {
    executors: [{ accountScope: 'personal', harness: 'claude-code' }],
    reviewTargets: [{ checkoutPath: '/work/example/project/', label: 'main' }],
  },
  skills: {
    ignoredTargetFindings: ['claude:duplicate-skill'],
    projectPaths: ['/work/example/project'],
    projectsRootPath: '/work/example',
    sourceRepoPath: '/work/example/skills',
  },
  sourcePolicies: { 'codex.sessions': { enabled: false } },
};
const SECTIONS = Object.keys(EVERY_SECTION);

/** Documents of the home file. Each is read alone. */
const HOME_DOCUMENTS = [
  '{}',
  '[]',
  '7',
  'null',
  '"config"',
  'true',
  '',
  ' {} ',
  '\ufeff{}',
  '{"sourcePolicies": fixturetoken}',
  '{"a": 1, "a": 2, "b": 3}',
  '{"cursor": {"__proto__": {"usageExportDir": 7}}}',
  '{"cursor": {"clusterGapMs": 1e300}}',
  '{"cursor": {"clusterGapMs": 1.0}}',
  '{"cursor": {"reconcileWindowMs": 9007199254740993}}',
  '{"cursor": {"maxSessionSpanMs": -0}}',
  EVERY_SECTION,
  ...SECTIONS.flatMap((section) => [{ [section]: null }, { [section]: 7 }, { [section]: [] }, { [section]: {} }]),
  // What a later version or a hand wrote stays where the file is tolerant.
  {
    cursor: { user: 'fixture-user', zzCursorExtra: { nested: true } },
    projectAliases: [{ match: ['/work/alpha'], name: 'alpha', zzAliasExtra: 1 }],
    projectGroups: [{ ...group('one', { project: 'a', zzSelectorExtra: 1 }), zzGroupExtra: 1 }],
    skills: { sourceRepoPath: '/work/skills', zzSkillsExtra: 1 },
    zzTopExtra: ['kept'],
  },
  ...[1.5, '1', -1, 0].map((value) => ({ cursor: { clusterGapMs: value } })),
  { cursor: { usageExportDir: 1 } },
  { cursor: { usageExportDir: '' } },
  { cursor: { usageExportPaths: [1] } },
  { cursor: { usageExportPaths: 'one' } },
  { cursor: { user: null } },
  { projectAliases: [{ match: 'one', name: 'one' }] },
  { projectAliases: [{ match: [], name: '' }] },
  { projectAliases: [{ name: 'one' }] },
  { projectAliases: [['one']] },
  { projectAliases: [null] },
  { projectGroups: [group('one')] },
  { projectGroups: [group('one', {})] },
  { projectGroups: [group('one', { project: '' })] },
  { projectGroups: [group('one', { project: null, sourcePath: '/a' })] },
  { projectGroups: [group('', { project: 'a' })] },
  { projectGroups: [{ id: 'one', sources: [{ project: 'a' }] }] },
  { projectGroups: [group('one', { project: 'a' }), group('one', { project: 'b' })] },
  { projectGroups: [group('one', { project: 'a' }), group('two', { project: 'A' })] },
  { projectGroups: [group('one', { project: 'a' }), group('two', { sourcePath: '/a' })] },
  { projectGroups: [group('one', { machineId: 'a', project: 'a' }), group('two', { machineId: 'b', project: 'a' })] },
  { projectGroups: [group('one', { project: 'a' }, { project: 'a' })] },
  { projectGroups: [group('one', { gitRemote: 'g' }), group('two', { gitRemote: 'G' })] },
  { campaignLabelOverrides: labels(1) },
  { campaignLabelOverrides: labels(2, 'a'.repeat(256)) },
  { campaignLabelOverrides: labels(1, 'a'.repeat(257)) },
  { campaignLabelOverrides: labels(1, 'é'.repeat(256)) },
  { campaignLabelOverrides: labels(1, '😀'.repeat(129)) },
  { campaignLabelOverrides: labels(1, ' a') },
  { campaignLabelOverrides: labels(1, 'a\ufeff') },
  { campaignLabelOverrides: labels(1, 'a\u0085') },
  { campaignLabelOverrides: labels(1, ' ') },
  { campaignLabelOverrides: labels(1, '') },
  { campaignLabelOverrides: labels(1, null) },
  { campaignLabelOverrides: [...labels(1), ...labels(1)] },
  { campaignLabelOverrides: [{ campaignKey: '', label: 'a' }] },
  { campaignLabelOverrides: [{ campaignKey: ' ', label: 'a' }] },
  { campaignLabelOverrides: [{ campaignKey: 'a', label: 'a', more: 1 }] },
  { campaignLabelOverrides: [{ campaignKey: 'a' }] },
  { sourcePolicies: { 'cursor.commit-attribution': { enabled: true } } },
  { sourcePolicies: { 'cursor.sqlite': { enabled: false } } },
  { sourcePolicies: { 'codex.sessions': { enabled: 'no' } } },
  { sourcePolicies: { 'codex.sessions': { enabled: true, more: 1 } } },
  { sourcePolicies: { 'codex.sessions': {} } },
  { routing: { executors: [{ authorization: 'maybe', harness: 'claude-code' }] } },
  { routing: { executors: [7, null], reviewTargets: [null] } },
  { routing: { executors: 'all' } },
  { routing: { executors: [], reviewTargets: null } },
  { routing: { executors: [], more: [] } },
  { routing: { reviewTargets: [] } },
  { delegation: { rules: [{ effect: 'maybe', id: 'r1', match: {} }] } },
  { delegation: { rules: 'none' } },
  { delegation: { defaults: [] } },
  { delegation: { defaults: null } },
  { delegation: { models: {} } },
  { delegation: { more: [] } },
  { github: { enabled: 'yes' } },
  { github: { enabled: true, more: 1 } },
  { github: { accounts: [{ ...account, more: 1 }] } },
  { github: { accounts: [{ ...account, host: 'ghe.example.test' }] } },
  { github: { accounts: [{ ...account, ghUser: '   ' }] } },
  { github: { accounts: [{ ...account, ghUser: 'é'.repeat(256) }] } },
  { github: { accounts: [{ ...account, ghUser: 'a'.repeat(257) }] } },
  { github: { accounts: [{ ...account, owner: 'fixture/project' }] } },
  { github: { accounts: [{ ...account, owner: '-a' }] } },
  { github: { accounts: [{ ...account, owner: 'A-1' }] } },
  { github: { accounts: [{ ghUser: 'a', host: 'github.com' }] } },
  { github: { accounts: numbered(33, () => account) } },
  { github: { hostAliases: ['github.com'] } },
  { github: { hostAliases: { 'github-perso.com': 'https://github.com' } } },
  { github: { hostAliases: { 'https://github.com': 'github.com' } } },
  { github: { hostAliases: { GitHub: 'K.com' } } },
  { github: { hostAliases: { '\u212a.com': 'github.com' } } },
  { github: { hostAliases: { 'a.com': 'github.com\n' } } },
  { github: { hostAliases: aliases(32) } },
  { github: { hostAliases: aliases(33) } },
  { github: { sharedBranches: numbered(32, (index) => `branch-${index}`) } },
  { github: { sharedBranches: numbered(33, (index) => `branch-${index}`) } },
  { github: { sharedBranches: ['a'.repeat(255)] } },
  { github: { sharedBranches: ['a'.repeat(256)] } },
  { github: { sharedBranches: [' '] } },
  { github: { sharedBranches: 'release' } },
  { jira: { enabled: true, token: 'never' } },
  { jira: { site: 'https://example.atlassian.net' } },
  { jira: { site: 'not a host' } },
  { jira: { site: 'nodot' } },
  { jira: { site: site(12) } },
  { jira: { site: site(13) } },
  { jira: { handedOffStatuses: ['To Review (IT)'] } },
  { jira: { handedOffStatuses: numbered(33, (index) => `status-${index}`) } },
  { jira: { handedOffStatuses: ['s'.repeat(129)] } },
  { jira: { handedOffStatuses: [''] } },
  { skills: { projectsRootPath: '' } },
  { skills: { targets: { codex: target } } },
  { skills: { targets: { Codex: target } } },
];

const HOME_AND_INSTALLATION = [
  [{ cursor: { user: 'home', clusterGapMs: 1 } }, undefined],
  [{ cursor: { user: 'home', clusterGapMs: 1 } }, {}],
  [
    { cursor: { user: 'home', clusterGapMs: 1 }, zz: 1 },
    { cursor: { user: 'installation', usageExportDir: './exports' } },
  ],
  [undefined, { cursor: { usageExportDir: './exports' } }],
  [undefined, undefined],
  [
    { projectAliases: [{ match: ['a'], name: 'home' }], projectGroups: [group('home', { project: 'a' })] },
    { projectAliases: [], projectGroups: [group('installation', { project: 'a' })] },
  ],
  [{ projectAliases: [{ match: ['a'], name: 'home' }] }, { projectGroups: [group('installation', { project: 'a' })] }],
  [EVERY_SECTION, { cursor: { clusterGapMs: 5 }, projectAliases: [], projectGroups: [], skills: {} }],
  [{ skills: { sourceRepoPath: '/home', zz: 1 } }, undefined],
  [{ skills: {} }, { skills: {} }],
  [
    {
      skills: {
        connectors: { one: { consumesTargets: ['codex'], enabled: true } },
        ignoredTargetFindings: ['home'],
        projectPaths: ['/home'],
        sourceRepoPath: '/home',
        targets: { claude: target, codex: { ...target, path: '/home' } },
        tokenThresholds: {
          referenceFile: { high: 2, warn: 1 },
          skillMd: { high: 2, warn: 1 },
          totalSkill: { high: 2.5, warn: 1 },
        },
      },
    },
    {
      skills: {
        connectors: { two: { consumesTargets: [], enabled: false } },
        projectPaths: [],
        projectsRootPath: '/installation',
        targets: { codex: { ...target, path: '/installation' }, cursor: target },
      },
    },
  ],
  [{}, []],
  [{}, 7],
  [{}, { cursor: { clusterGapMs: -1, user: 'fixturetoken' } }],
  [{}, { projectGroups: 'fixturetoken' }],
  [{}, { skills: { targets: { codex: {} } } }],
  [{ cursor: 7 }, { cursor: 7 }],
  ...['campaignLabelOverrides', 'delegation', 'github', 'jira', 'routing', 'sourcePolicies'].map((section) => [
    {},
    { [section]: EVERY_SECTION[section] },
  ]),
  // The first of the two in the order they are looked for, before any value is judged.
  [{}, { cursor: 7, sourcePolicies: 7, delegation: 7 }],
];

const MACHINES = [
  undefined,
  '{"id": "machine-corpus", "label": "Corpus workstation"}',
  '{"id": "machine-corpus", "label": "", "zzExtra": "kept"}',
  '{"id": "", "label": "Corpus"}',
  '{"id": "machine-corpus"}',
  '{"id": 7, "label": "Corpus"}',
  '[]',
  '{"id": fixturetoken}',
];

const threshold = { high: 2, warn: 1 };
const SKILL_SETTINGS = [
  {},
  null,
  [],
  { sourceRepoPath: ' ' },
  { sourceRepoPath: null },
  { projectsRootPath: 7 },
  { projectPaths: 'one' },
  { projectPaths: ['one', ' '] },
  { projectPaths: [1] },
  { targets: [] },
  { targets: { Codex: target } },
  { targets: { codex: 7 } },
  { targets: { codex: { ...target, kind: 'other' } } },
  { targets: { codex: { ...target, scope: 'other', enabled: 1 } } },
  { targets: { codex: { ...target, enabled: 1, path: '' } } },
  { targets: { codex: { enabled: true, kind: 'native', scope: 'project' } } },
  { targets: { codex: { path: '/a', scope: 'project', kind: 'custom', enabled: false, more: 1 } } },
  { connectors: { one: { consumesTargets: ['Codex'], enabled: true } } },
  { connectors: { one: { consumesTargets: ['Codex'], enabled: 1 } } },
  { connectors: { one: { consumesTargets: [1], enabled: true } } },
  { connectors: { one: { enabled: true, consumesTargets: ['codex'], more: 1 } } },
  { tokenThresholds: { referenceFile: threshold, skillMd: threshold, totalSkill: threshold, more: 1 } },
  { tokenThresholds: { referenceFile: threshold, skillMd: threshold } },
  { tokenThresholds: { referenceFile: { high: 0, warn: 1 }, skillMd: threshold, totalSkill: threshold } },
  { tokenThresholds: { referenceFile: { high: 2, warn: '1' }, skillMd: threshold, totalSkill: threshold } },
  { ignoredTargetFindings: ['', 'a'] },
  { ignoredTargetFindings: 'a' },
  { ignoredTargetFindings: 7, sourceRepoPath: 7 },
  { ignoredTargetFindings: [], targets: {}, projectsRootPath: '/b', sourceRepoPath: '/a', more: 1 },
];

const parsedSkills = (settings) => {
  try {
    return { value: JSON.stringify(parseSkillConfigInput(settings)) };
  } catch (error) {
    return { refusal: error.message };
  }
};

const ENVIRONMENTS = [
  { AI_USAGE_HOME: '/isolated/home' },
  { HOME: '/home/fixture' },
  { AI_USAGE_HOME: '/isolated/home', HOME: '/home/fixture' },
  { AI_USAGE_HOME: '', HOME: '/home/fixture' },
  { AI_USAGE_HOME: 'relative' },
  { AI_USAGE_ROOT_DIR: '/installation/../other/./here//' },
  { AI_USAGE_ROOT_DIR: 'relative' },
  { AI_USAGE_DATABASE_PATH: '/elsewhere/store.sqlite', AI_USAGE_ENGINE_STATE_DIR: '/state/', AI_USAGE_TEMP_ROOT: '/t' },
  { AI_USAGE_DATABASE_PATH: 'relative.sqlite', AI_USAGE_HOME: '/isolated/home' },
  { AI_USAGE_ENGINE_STATE_DIR: '' },
  { AI_USAGE_TEMP_ROOT: './t' },
  // A state directory that is wrong is told before a home that is right, and after one that is wrong.
  { AI_USAGE_ENGINE_STATE_DIR: 'x', AI_USAGE_HOME: 'y', AI_USAGE_ROOT_DIR: 'z' },
  { AI_USAGE_ENGINE_STATE_DIR: 'x', AI_USAGE_ROOT_DIR: 'z' },
];

const runtimePaths = (env) => {
  try {
    const paths = resolveUsageRuntimePaths({
      cwd: '/workspace',
      databasePathForHome: usageStorePath,
      env,
      systemHome: '/home/system',
      systemTemporaryRoot: '/tmp',
    });
    return {
      paths: {
        database: paths.databasePath,
        home: paths.homeDirectory,
        inbox: paths.inboxDirectory,
        installation: paths.configCwd,
        rendezvous: paths.rendezvousPath,
        state: paths.stateDirectory,
        temporary_root: paths.temporaryRoot,
        working_directory: paths.operatorCwd,
      },
    };
  } catch (error) {
    return { refusal: error.message };
  }
};

const asText = (document) => (typeof document === 'string' ? document : JSON.stringify(document));

if (process.platform !== 'linux') {
  throw new Error(`host.json holds the paths of Linux, and this is ${process.platform}`);
}
await write(
  'home.json',
  await Promise.all(
    HOME_DOCUMENTS.map(asText).map(async (home) => ({
      home,
      ...(await reading(() => readAiUsageConfig, { home: { 'config.json': home } })),
    })),
  ),
);
await write(
  'effective.json',
  await Promise.all(
    HOME_AND_INSTALLATION.map(async ([home, installation]) => {
      const files = {
        home: home === undefined ? {} : { 'config.json': JSON.stringify(home) },
        installation: installation === undefined ? undefined : JSON.stringify(installation),
      };
      return {
        home: files.home['config.json'] ?? null,
        installation: files.installation ?? null,
        ...(await reading(readMergedAiUsageConfigFrom, files)),
      };
    }),
  ),
);
await write(
  'machines.json',
  await Promise.all(
    MACHINES.map(async (machine) => ({
      machine: machine ?? null,
      ...(await reading(() => readMachineConfigIfPresent, {
        home: machine === undefined ? {} : { 'machine.json': machine },
      })),
    })),
  ),
);
await write(
  'skills.json',
  SKILL_SETTINGS.map((settings) => ({ settings, ...parsedSkills(settings) })),
);
await write(
  'runtime-paths.json',
  ENVIRONMENTS.map((environment) => ({ environment, ...runtimePaths(environment) })),
);
await write('host.json', {
  candidates: resolvePathCandidates({ home: '/home/fixture' }),
  linux: resolvePaths({ home: '/home/fixture' }),
  sources: collectionSourceDefinitions.map((definition) => ({
    ...definition,
    isEnabledByDefault: resolveSourceEnabled(definition.id),
  })),
});
