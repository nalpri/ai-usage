import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Holds the crates of the Rust workspace to their layers, from what `cargo metadata` resolves: through any path, under
 * any name and for any target. Tests may use any crate of the workspace: the rules on dependencies are about what ends
 * up in a program.
 *
 * The rules name crates of the workspace. Each name stands for the member cargo resolved, never for a crate from
 * elsewhere that is called the same.
 */

/** A crate depends only on crates of the layers above its own in this list, so the graph has no cycle. */
const LAYERS: readonly (readonly string[])[] = [
  ['ai-usage-domain', 'ai-usage-platform'],
  ['ai-usage-skills'],
  ['ai-usage-config', 'ai-usage-contract'],
  ['ai-usage-control', 'ai-usage-sources', 'ai-usage-store'],
  ['ai-usage-reports', 'ai-usage-session-detail', 'ai-usage-store-writer'],
  ['ai-usage-work'],
  ['ai-usage-cli', 'ai-usage-engine', 'ai-usage-mcp', 'ai-usage-seams', 'ai-usage-web'],
];

const STORE = 'ai-usage-store';
const WRITER = 'ai-usage-store-writer';
const WRITING_PROGRAMS: ReadonlySet<string> = new Set(['ai-usage-engine', 'ai-usage-seams']);

const SOURCES = 'ai-usage-sources';
/** Reads the history of one Session when a page asks for it, and hands on nothing else of the sources. */
const SESSION_DETAIL = 'ai-usage-session-detail';

/** SQLite is reached through these crates only. The sources read the databases of the harnesses. */
const DATABASE = ['libsqlite3-sys', 'rusqlite'] as const;
const DATABASE_CRATES: ReadonlySet<string> = new Set([SOURCES, STORE, WRITER]);

/**
 * Never reached, directly or through another crate. For the domain these are the usual runtime and network crates, and
 * not every crate that could do the same.
 */
const FORBIDDEN_REACH: ReadonlyMap<string, readonly string[]> = new Map([
  ['ai-usage-domain', ['axum', 'hyper', 'mio', 'reqwest', 'rustix', 'tokio', 'tower-http']],
  ['ai-usage-cli', [SOURCES]],
  ['ai-usage-mcp', [SOURCES]],
  // The writer is kept from it as from every crate that is no writing program.
  [SESSION_DETAIL, ['ai-usage-control', STORE]],
]);

/** Reached through the gate and through nothing else. */
const GATED_REACH: ReadonlyMap<string, { readonly gate: string; readonly name: string }> = new Map([
  ['ai-usage-web', { gate: SESSION_DETAIL, name: SOURCES }],
]);

const PROGRAMS = LAYERS.at(-1) ?? [];

const VERIFICATION = 'verification';
const PLATFORM = 'ai-usage-platform';
/** Exists only with the feature. */
const VERIFICATION_PROGRAM = 'ai-usage-seams';
const VERIFICATION_CRATES: ReadonlySet<string> = new Set([PLATFORM, VERIFICATION_PROGRAM]);
/** How tools/build-candidate.ts --verification asks for it. */
const VERIFICATION_REQUEST = `${VERIFICATION_PROGRAM}/${VERIFICATION}`;

const HOST_LINE = /^host: (\S+)$/m;
const DEPENDENCY_TABLES = ['dependencies', 'dev-dependencies', 'build-dependencies'] as const;

export interface CargoDependency {
  readonly features: readonly string[];
  /** `null` for an ordinary dependency. */
  readonly kind: 'build' | 'dev' | null;
  readonly name: string;
}

export interface CargoPackage {
  readonly dependencies: readonly CargoDependency[];
  readonly features: Readonly<Record<string, readonly string[]>>;
  readonly id: string;
  readonly manifest_path: string;
  readonly name: string;
  /** `null` for a crate that comes from a directory. */
  readonly source: string | null;
  readonly targets: readonly {
    readonly kind: readonly string[];
    readonly name: string;
    readonly 'required-features'?: readonly string[];
  }[];
}

export interface CargoMetadata {
  readonly packages: readonly CargoPackage[];
  readonly resolve: {
    readonly nodes: readonly {
      readonly deps: readonly {
        readonly dep_kinds: readonly { readonly kind: 'build' | 'dev' | null }[];
        readonly pkg: string;
      }[];
      readonly features: readonly string[];
      readonly id: string;
    }[];
  };
  readonly workspace_members: readonly string[];
}

type Table = Readonly<Record<string, unknown>>;

const isTable = (value: unknown): value is Table =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const tableAt = (table: Table, key: string): Table => {
  const value = table[key];
  return isTable(value) ? value : {};
};

const layerOf = (name: string): number => LAYERS.findIndex((layer) => layer.includes(name));

const memberIds = (metadata: CargoMetadata): ReadonlyMap<string, string> => {
  const members = new Set(metadata.workspace_members);
  return new Map(metadata.packages.filter(({ id }) => members.has(id)).map(({ id, name }) => [name, id]));
};

/** The packages a rule means: the member of the workspace for the name of one, every crate of that name otherwise. */
const idsOf = (metadata: CargoMetadata, name: string): readonly string[] => {
  if (layerOf(name) !== -1) {
    const id = memberIds(metadata).get(name);
    return id === undefined ? [] : [id];
  }
  return metadata.packages.filter((candidate) => candidate.name === name).map(({ id }) => id);
};

const membersNamed = (metadata: CargoMetadata, names: Iterable<string>): ReadonlySet<string> =>
  new Set([...names].flatMap((name) => idsOf(metadata, name)));

type DependencyKind = CargoDependency['kind'];
/** What can end up in a program or take part in its build, for any target. */
const isShipped = (kind: DependencyKind): boolean => kind !== 'dev';
/** What a program is linked with. */
const isLinked = (kind: DependencyKind): boolean => kind === null;

/** Every package reached from `start` over the followed dependencies, without what lies behind `gates`. */
const reachedFrom = (
  metadata: CargoMetadata,
  start: string,
  isFollowed: (kind: DependencyKind) => boolean,
  gates: ReadonlySet<string> = new Set(),
): ReadonlySet<string> => {
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const seen = new Set<string>([start]);
  const pending = [start];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (gates.has(id)) {
      continue;
    }
    for (const { dep_kinds, pkg } of nodes.get(id)?.deps ?? []) {
      if (!seen.has(pkg) && dep_kinds.some(({ kind }) => isFollowed(kind))) {
        seen.add(pkg);
        pending.push(pkg);
      }
    }
  }
  seen.delete(start);
  return seen;
};

const dependencyProblems = (metadata: CargoMetadata, crate: CargoPackage): string[] => {
  const layer = layerOf(crate.name);
  if (layer === -1) {
    return [`${crate.name} has no layer. Give it one in tools/check-rust-boundaries.ts.`];
  }
  const problems: string[] = [];
  const dependencies = metadata.resolve.nodes.find(({ id }) => id === crate.id)?.deps ?? [];
  const shipped = new Set(
    dependencies.filter(({ dep_kinds }) => dep_kinds.some(({ kind }) => isShipped(kind))).map(({ pkg }) => pkg),
  );
  for (const [name, id] of memberIds(metadata)) {
    if (shipped.has(id) && layerOf(name) >= layer) {
      problems.push(`${crate.name} may not depend on ${name}: its layer is not below.`);
    }
  }
  const reached = reachedFrom(metadata, crate.id, isShipped);
  const reaches = (name: string): boolean => idsOf(metadata, name).some((id) => reached.has(id));
  if (reaches(WRITER) && !WRITING_PROGRAMS.has(crate.name)) {
    problems.push(`${crate.name} may not reach ${WRITER}: only ${[...WRITING_PROGRAMS].join(' and ')} may.`);
  }
  const reachedByItself = reachedFrom(metadata, crate.id, isShipped, membersNamed(metadata, DATABASE_CRATES));
  const isDatabaseReached = DATABASE.some((name) => idsOf(metadata, name).some((id) => reachedByItself.has(id)));
  if (isDatabaseReached && !DATABASE_CRATES.has(crate.name)) {
    problems.push(`${crate.name} may not reach SQLite except through ${[...DATABASE_CRATES].join(', ')}.`);
  }
  for (const name of FORBIDDEN_REACH.get(crate.name) ?? []) {
    if (reaches(name)) {
      problems.push(`${crate.name} may not reach ${name}, directly or through another crate.`);
    }
  }
  const gated = GATED_REACH.get(crate.name);
  if (gated !== undefined) {
    const reachedOutside = reachedFrom(metadata, crate.id, isShipped, membersNamed(metadata, [gated.gate]));
    if (idsOf(metadata, gated.name).some((id) => reachedOutside.has(id))) {
      problems.push(`${crate.name} may not reach ${gated.name} except through ${gated.gate}.`);
    }
  }
  return problems;
};

const isVerificationFeature = (feature: string): boolean =>
  feature === VERIFICATION || feature.endsWith(`/${VERIFICATION}`);

const verificationProblems = (crate: CargoPackage): string[] => {
  const problems: string[] = [];
  if (crate.features[VERIFICATION] !== undefined && !VERIFICATION_CRATES.has(crate.name)) {
    problems.push(`${crate.name} may not have a ${VERIFICATION} feature.`);
  }
  for (const [feature, enabled] of Object.entries(crate.features)) {
    if (feature !== VERIFICATION && enabled.some(isVerificationFeature)) {
      problems.push(`${crate.name} may not enable ${VERIFICATION} through its feature ${feature}.`);
    }
  }
  for (const { features, name } of crate.dependencies) {
    if (features.some(isVerificationFeature)) {
      problems.push(`${crate.name} may not enable ${VERIFICATION} of ${name}: the build decides.`);
    }
  }
  if (crate.name === VERIFICATION_PROGRAM) {
    for (const target of crate.targets) {
      if (target.kind.includes('bin') && target['required-features']?.includes(VERIFICATION) !== true) {
        problems.push(`The program ${target.name} must require the feature ${VERIFICATION}.`);
      }
    }
  }
  return problems;
};

const platformFeatures = (metadata: CargoMetadata): readonly string[] => {
  const platform = memberIds(metadata).get(PLATFORM);
  return metadata.resolve.nodes.find(({ id }) => id === platform)?.features ?? [];
};

/** What cargo turns on in the end, whatever path a feature takes. */
const resolvedProblems = ({ ordinary, verification }: RustWorkspace): string[] => {
  const problems: string[] = [];
  if (platformFeatures(ordinary).includes(VERIFICATION)) {
    problems.push(`An ordinary build turns on ${VERIFICATION} of ${PLATFORM}.`);
  }
  if (!platformFeatures(verification).includes(VERIFICATION)) {
    problems.push(`${VERIFICATION_REQUEST} does not turn on ${VERIFICATION} of ${PLATFORM}.`);
  }
  // One build compiles the platform once, so a program linked with it has what the build turned on.
  const members = memberIds(verification);
  const platform = members.get(PLATFORM);
  for (const name of PROGRAMS) {
    const program = members.get(name);
    const linked = program === undefined ? undefined : reachedFrom(verification, program, isLinked);
    if (platform === undefined || linked?.has(platform) !== true) {
      problems.push(`${name} is not linked with ${PLATFORM}, so its verification build has no stated clock.`);
    }
  }
  return problems;
};

/** What `cargo metadata` does not say: where a version comes from, and whether the shared lints apply. */
const manifestProblems = (name: string, manifest: Table): string[] => {
  const problems: string[] = [];
  const scopes = [manifest, ...Object.values(tableAt(manifest, 'target')).filter(isTable)];
  for (const table of scopes.flatMap((scope) => DEPENDENCY_TABLES.map((key) => tableAt(scope, key)))) {
    for (const [dependency, declaration] of Object.entries(table)) {
      if (!(isTable(declaration) && declaration.workspace === true)) {
        problems.push(`${name} must take ${dependency} from the workspace table of the root Cargo.toml.`);
      }
    }
  }
  if (tableAt(manifest, 'lints').workspace !== true) {
    problems.push(`${name} must take the lints of the workspace.`);
  }
  return problems;
};

export interface RustWorkspace {
  /** Resolved with every feature, so that no optional dependency hides. */
  readonly complete: CargoMetadata;
  /** The parsed Cargo.toml of each crate of the workspace, by package id. */
  readonly manifests: ReadonlyMap<string, Table>;
  /** Resolved as a production build asks. */
  readonly ordinary: CargoMetadata;
  /** Resolved as a verification build asks, for the target it builds. */
  readonly verification: CargoMetadata;
}

export const findRustBoundaryProblems = (workspace: RustWorkspace): readonly string[] => {
  const { complete, manifests } = workspace;
  const members = new Set(complete.workspace_members);
  const crates = complete.packages.filter(({ id }) => members.has(id));
  return [
    ...complete.packages
      .filter(({ id, source }) => source === null && !members.has(id))
      .map(({ name }) => `${name} comes from a directory and is not a crate of the workspace, so no rule covers it.`),
    ...crates.flatMap((crate) => [
      ...dependencyProblems(complete, crate),
      ...verificationProblems(crate),
      ...manifestProblems(crate.name, manifests.get(crate.id) ?? {}),
    ]),
    ...resolvedProblems(workspace),
  ];
};

const answerOf = async (root: string, command: readonly string[]): Promise<string> => {
  const child = Bun.spawn([...command], { cwd: root, stderr: 'inherit', stdout: 'pipe' });
  const [exitCode, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  if (exitCode !== 0) {
    throw new Error(`${command.slice(0, 2).join(' ')} exited ${exitCode}.`);
  }
  return output;
};

const readMetadata = async (root: string, ...options: readonly string[]): Promise<CargoMetadata> =>
  JSON.parse(await answerOf(root, ['cargo', 'metadata', '--format-version', '1', '--locked', ...options]));

/** The target of a build that names none, which is how tools/build-candidate.ts builds. */
const hostTarget = async (root: string): Promise<string> => {
  const host = HOST_LINE.exec(await answerOf(root, ['rustc', '--version', '--verbose']))?.[1];
  if (host === undefined) {
    throw new Error('rustc does not say which target it runs on.');
  }
  return host;
};

if (import.meta.main) {
  const root = path.resolve(import.meta.dir, '..');
  const complete = await readMetadata(root, '--all-features');
  const ordinary = await readMetadata(root);
  const verification = await readMetadata(
    root,
    ...['--features', VERIFICATION_REQUEST],
    ...['--filter-platform', await hostTarget(root)],
  );
  const members = new Set(complete.workspace_members);
  const manifests = await Promise.all(
    complete.packages
      .filter(({ id }) => members.has(id))
      .map(async ({ id, manifest_path }): Promise<[string, Table]> => {
        const manifest: unknown = Bun.TOML.parse(await readFile(manifest_path, 'utf8'));
        return [id, isTable(manifest) ? manifest : {}];
      }),
  );
  const problems = findRustBoundaryProblems({ complete, manifests: new Map(manifests), ordinary, verification });
  for (const problem of problems) {
    console.error(problem);
  }
  if (problems.length > 0) {
    process.exitCode = 1;
  }
}
