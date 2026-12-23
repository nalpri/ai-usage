import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Holds the crates of the Rust workspace to their layers, from what `cargo metadata` resolves: through any path, under
 * any name and for any target. Tests may use any crate of the workspace: the rules on dependencies are about what ends
 * up in a program.
 */

/** A crate depends only on crates of the layers above its own in this list, so the graph has no cycle. */
const LAYERS: readonly (readonly string[])[] = [
  ['ai-usage-domain', 'ai-usage-platform'],
  ['ai-usage-skills'],
  ['ai-usage-config', 'ai-usage-contract'],
  ['ai-usage-control', 'ai-usage-sources', 'ai-usage-store'],
  ['ai-usage-reports', 'ai-usage-store-writer'],
  ['ai-usage-work'],
  ['ai-usage-cli', 'ai-usage-engine', 'ai-usage-mcp', 'ai-usage-seams', 'ai-usage-web'],
];

const WRITER = 'ai-usage-store-writer';
const WRITING_PROGRAMS: ReadonlySet<string> = new Set(['ai-usage-engine', 'ai-usage-seams']);

/** SQLite is reached through these crates only. The sources read the databases of the harnesses. */
const DATABASE = ['libsqlite3-sys', 'rusqlite'] as const;
const DATABASE_CRATES: ReadonlySet<string> = new Set(['ai-usage-sources', 'ai-usage-store', WRITER]);

/** Never reached, directly or through another crate. */
const FORBIDDEN_REACH: ReadonlyMap<string, readonly string[]> = new Map([
  ['ai-usage-domain', ['axum', 'hyper', 'mio', 'reqwest', 'rustix', 'tokio', 'tower-http']],
  ['ai-usage-cli', ['ai-usage-sources']],
  ['ai-usage-mcp', ['ai-usage-sources']],
  ['ai-usage-web', ['ai-usage-sources']],
]);

const PROGRAMS = LAYERS.at(-1) ?? [];

const VERIFICATION = 'verification';
const PLATFORM = 'ai-usage-platform';
/** Exists only with the feature. */
const VERIFICATION_PROGRAM = 'ai-usage-seams';
const VERIFICATION_CRATES: ReadonlySet<string> = new Set([PLATFORM, VERIFICATION_PROGRAM]);
/** How tools/build-candidate.ts --verification asks for it. */
const VERIFICATION_REQUEST = `${VERIFICATION_PROGRAM}/${VERIFICATION}`;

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

/** Every crate `start` is made of, by name, without what lies behind the crates of `gates`. */
const reachedFrom = (
  metadata: CargoMetadata,
  start: string,
  gates: ReadonlySet<string> = new Set(),
): ReadonlySet<string> => {
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const names = new Map(metadata.packages.map(({ id, name }) => [id, name]));
  const seen = new Set<string>([start]);
  const pending = [start];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    if (gates.has(names.get(id) ?? '')) {
      continue;
    }
    for (const dependency of nodes.get(id)?.deps ?? []) {
      const isShipped = dependency.dep_kinds.some(({ kind }) => kind !== 'dev');
      if (isShipped && !seen.has(dependency.pkg)) {
        seen.add(dependency.pkg);
        pending.push(dependency.pkg);
      }
    }
  }
  seen.delete(start);
  return new Set([...seen].flatMap((id) => names.get(id) ?? []));
};

const dependencyProblems = (metadata: CargoMetadata, crate: CargoPackage, members: ReadonlySet<string>): string[] => {
  const layer = layerOf(crate.name);
  if (layer === -1) {
    return [`${crate.name} has no layer. Give it one in tools/check-rust-boundaries.ts.`];
  }
  const problems: string[] = [];
  const shipped = new Set(crate.dependencies.filter(({ kind }) => kind !== 'dev').map(({ name }) => name));
  for (const name of shipped) {
    if (members.has(name) && layerOf(name) >= layer) {
      problems.push(`${crate.name} may not depend on ${name}: its layer is not below.`);
    }
  }
  const reached = reachedFrom(metadata, crate.id);
  if (reached.has(WRITER) && !WRITING_PROGRAMS.has(crate.name)) {
    problems.push(`${crate.name} may not reach ${WRITER}: only ${[...WRITING_PROGRAMS].join(' and ')} may.`);
  }
  const reachedByItself = reachedFrom(metadata, crate.id, DATABASE_CRATES);
  if (!DATABASE_CRATES.has(crate.name) && DATABASE.some((name) => reachedByItself.has(name))) {
    problems.push(`${crate.name} may not reach SQLite except through ${[...DATABASE_CRATES].join(', ')}.`);
  }
  for (const name of FORBIDDEN_REACH.get(crate.name) ?? []) {
    if (reached.has(name)) {
      problems.push(`${crate.name} may not reach ${name}, directly or through another crate.`);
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

const platformFeatures = ({ packages, resolve }: CargoMetadata): readonly string[] => {
  const platform = packages.find(({ name }) => name === PLATFORM);
  return resolve.nodes.find(({ id }) => id === platform?.id)?.features ?? [];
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
  // One build compiles the platform once, so a program that reaches it has what the build turned on.
  for (const name of PROGRAMS) {
    const program = verification.packages.find((candidate) => candidate.name === name);
    if (program === undefined || !reachedFrom(verification, program.id).has(PLATFORM)) {
      problems.push(`${name} does not reach ${PLATFORM}, so its verification build has no stated clock.`);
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
  /** The parsed Cargo.toml of each crate of the workspace, by crate name. */
  readonly manifests: ReadonlyMap<string, Table>;
  /** Resolved as a production build asks. */
  readonly ordinary: CargoMetadata;
  /** Resolved as a verification build asks. */
  readonly verification: CargoMetadata;
}

export const findRustBoundaryProblems = (workspace: RustWorkspace): readonly string[] => {
  const { complete, manifests } = workspace;
  const memberIds = new Set(complete.workspace_members);
  const crates = complete.packages.filter(({ id }) => memberIds.has(id));
  const members = new Set(crates.map(({ name }) => name));
  return [
    ...complete.packages
      .filter(({ id, source }) => source === null && !memberIds.has(id))
      .map(({ name }) => `${name} comes from a directory and is not a crate of the workspace, so no rule covers it.`),
    ...crates.flatMap((crate) => [
      ...dependencyProblems(complete, crate, members),
      ...verificationProblems(crate),
      ...manifestProblems(crate.name, manifests.get(crate.name) ?? {}),
    ]),
    ...resolvedProblems(workspace),
  ];
};

const readMetadata = async (root: string, ...features: readonly string[]): Promise<CargoMetadata> => {
  const child = Bun.spawn(['cargo', 'metadata', '--format-version', '1', '--locked', ...features], {
    cwd: root,
    stderr: 'inherit',
    stdout: 'pipe',
  });
  const [exitCode, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  if (exitCode !== 0) {
    throw new Error(`cargo metadata exited ${exitCode}.`);
  }
  return JSON.parse(output) as CargoMetadata;
};

if (import.meta.main) {
  const root = path.resolve(import.meta.dir, '..');
  const complete = await readMetadata(root, '--all-features');
  const ordinary = await readMetadata(root);
  const verification = await readMetadata(root, '--features', VERIFICATION_REQUEST);
  const members = new Set(complete.workspace_members);
  const manifests = await Promise.all(
    complete.packages
      .filter(({ id }) => members.has(id))
      .map(async ({ manifest_path, name }): Promise<[string, Table]> => {
        const manifest: unknown = Bun.TOML.parse(await readFile(manifest_path, 'utf8'));
        return [name, isTable(manifest) ? manifest : {}];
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
