import { readFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Holds the crates of the Rust workspace to their layers, from what `cargo metadata` resolves. Tests may use any crate
 * of the workspace: the rules on dependencies are about what ends up in a program.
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

/** Never reached, directly or through another crate. */
const FORBIDDEN_REACH: ReadonlyMap<string, readonly string[]> = new Map([
  [
    'ai-usage-domain',
    ['axum', 'hyper', 'libsqlite3-sys', 'mio', 'reqwest', 'rusqlite', 'rustix', 'tokio', 'tower-http'],
  ],
  ['ai-usage-cli', ['ai-usage-sources']],
  ['ai-usage-mcp', ['ai-usage-sources']],
  ['ai-usage-web', ['ai-usage-sources']],
]);

const VERIFICATION = 'verification';
/** The crate that has the feature, then the program that exists only with it. */
const VERIFICATION_CRATES: ReadonlySet<string> = new Set(['ai-usage-platform', 'ai-usage-seams']);
const VERIFICATION_PROGRAM = 'ai-usage-seams';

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

/** Every crate a program of `start` is made of, by name. */
const reachedFrom = (metadata: CargoMetadata, start: string): ReadonlySet<string> => {
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const names = new Map(metadata.packages.map(({ id, name }) => [id, name]));
  const seen = new Set<string>([start]);
  const pending = [start];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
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
  if (shipped.has(WRITER) && !WRITING_PROGRAMS.has(crate.name)) {
    problems.push(`${crate.name} may not depend on ${WRITER}: only ${[...WRITING_PROGRAMS].join(' and ')} may.`);
  }
  const reached = reachedFrom(metadata, crate.id);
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

export const findRustBoundaryProblems = (
  metadata: CargoMetadata,
  /** The parsed Cargo.toml of each crate of the workspace, by crate name. */
  manifests: ReadonlyMap<string, Table>,
): readonly string[] => {
  const memberIds = new Set(metadata.workspace_members);
  const crates = metadata.packages.filter(({ id }) => memberIds.has(id));
  const members = new Set(crates.map(({ name }) => name));
  return crates.flatMap((crate) => [
    ...dependencyProblems(metadata, crate, members),
    ...verificationProblems(crate),
    ...manifestProblems(crate.name, manifests.get(crate.name) ?? {}),
  ]);
};

const readMetadata = async (root: string): Promise<CargoMetadata> => {
  const child = Bun.spawn(['cargo', 'metadata', '--format-version', '1', '--locked', '--all-features'], {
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
  const metadata = await readMetadata(path.resolve(import.meta.dir, '..'));
  const members = new Set(metadata.workspace_members);
  const manifests = await Promise.all(
    metadata.packages
      .filter(({ id }) => members.has(id))
      .map(async ({ manifest_path, name }): Promise<[string, Table]> => {
        const manifest: unknown = Bun.TOML.parse(await readFile(manifest_path, 'utf8'));
        return [name, isTable(manifest) ? manifest : {}];
      }),
  );
  const problems = findRustBoundaryProblems(metadata, new Map(manifests));
  for (const problem of problems) {
    console.error(problem);
  }
  if (problems.length > 0) {
    process.exitCode = 1;
  }
}
