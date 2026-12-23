import { describe, expect, test } from 'bun:test';
import { type CargoMetadata, type CargoPackage, findRustBoundaryProblems } from './check-rust-boundaries';

interface Dependency {
  readonly features?: readonly string[];
  readonly kind?: 'build' | 'dev' | null;
  readonly name: string;
}

interface Crate {
  readonly dependencies?: readonly (Dependency | string)[];
  readonly features?: Readonly<Record<string, readonly string[]>>;
  readonly isExternal?: boolean;
  readonly manifest?: Readonly<Record<string, unknown>>;
  readonly name: string;
  readonly targets?: CargoPackage['targets'];
}

const dependenciesOf = ({ dependencies = [] }: Crate): Required<Dependency>[] =>
  dependencies.map((dependency) => ({
    features: [],
    kind: null,
    ...(typeof dependency === 'string' ? { name: dependency } : dependency),
  }));

/** The part of `cargo metadata` the rules read, for these crates. A crate is its own id. */
const problemsOf = (...crates: readonly Crate[]): readonly string[] => {
  const metadata: CargoMetadata = {
    packages: crates.map((crate) => ({
      dependencies: dependenciesOf(crate),
      features: crate.features ?? {},
      id: crate.name,
      manifest_path: `/workspace/crates/${crate.name}/Cargo.toml`,
      name: crate.name,
      targets: crate.targets ?? [{ kind: ['lib'], name: crate.name }],
    })),
    resolve: {
      nodes: crates.map((crate) => ({
        deps: dependenciesOf(crate).map(({ kind, name }) => ({ dep_kinds: [{ kind }], pkg: name })),
        id: crate.name,
      })),
    },
    workspace_members: crates.filter(({ isExternal }) => isExternal !== true).map(({ name }) => name),
  };
  const manifests = crates.map(({ manifest, name }): [string, Readonly<Record<string, unknown>>] => [
    name,
    { lints: { workspace: true }, ...manifest },
  ]);
  return findRustBoundaryProblems(metadata, new Map(manifests));
};

const DOMAIN = { name: 'ai-usage-domain' };
const PLATFORM = { features: { verification: [] }, name: 'ai-usage-platform' };
const SOURCES = { name: 'ai-usage-sources' };
const STORE = { name: 'ai-usage-store' };
const WRITER = { dependencies: ['ai-usage-store'], name: 'ai-usage-store-writer' };

describe('the boundaries of the Rust workspace', () => {
  test('accept the intended shape', () => {
    expect(
      problemsOf(DOMAIN, PLATFORM, SOURCES, STORE, WRITER, {
        dependencies: ['ai-usage-domain', 'ai-usage-sources', 'ai-usage-store', 'ai-usage-store-writer'],
        name: 'ai-usage-engine',
      }),
    ).toEqual([]);
  });

  test('refuse a dependency that is not in a lower layer, and so every cycle', () => {
    expect(problemsOf(PLATFORM, { dependencies: ['ai-usage-platform'], name: 'ai-usage-domain' })).toEqual([
      'ai-usage-domain may not depend on ai-usage-platform: its layer is not below.',
    ]);
    expect(problemsOf(WRITER, { dependencies: ['ai-usage-store-writer'], name: 'ai-usage-store' })).toContain(
      'ai-usage-store may not depend on ai-usage-store-writer: its layer is not below.',
    );
  });

  test('keep the writer to the engine and the seams, tests apart', () => {
    const web = (kind: 'dev' | null) =>
      problemsOf(STORE, WRITER, { dependencies: [{ kind, name: 'ai-usage-store-writer' }], name: 'ai-usage-web' });
    expect(web(null)).toEqual([
      'ai-usage-web may not depend on ai-usage-store-writer: only ai-usage-engine and ai-usage-seams may.',
    ]);
    expect(web('dev')).toEqual([]);
  });

  test('find an input or output crate below the domain through another crate', () => {
    expect(
      problemsOf(
        { dependencies: ['harmless'], name: 'ai-usage-domain' },
        { dependencies: ['tokio'], isExternal: true, name: 'harmless' },
        { isExternal: true, name: 'tokio' },
      ),
    ).toEqual(['ai-usage-domain may not reach tokio, directly or through another crate.']);
  });

  test.each(['ai-usage-cli', 'ai-usage-mcp', 'ai-usage-web'])('keep the sources out of %s', (name) => {
    expect(
      problemsOf(
        SOURCES,
        { dependencies: ['ai-usage-sources'], name: 'ai-usage-work' },
        { dependencies: ['ai-usage-work'], name },
      ),
    ).toEqual([`${name} may not reach ai-usage-sources, directly or through another crate.`]);
  });

  test('refuse a crate without a layer', () => {
    expect(problemsOf({ name: 'ai-usage-helpers' })).toEqual([
      'ai-usage-helpers has no layer. Give it one in tools/check-rust-boundaries.ts.',
    ]);
  });

  test('keep the verification feature to its chain and out of every ordinary build', () => {
    const seams = (requiredFeatures: readonly string[]) =>
      problemsOf(PLATFORM, {
        dependencies: ['ai-usage-platform'],
        features: { verification: ['ai-usage-platform/verification'] },
        name: 'ai-usage-seams',
        targets: [{ kind: ['bin'], name: 'ai-usage-seams', 'required-features': requiredFeatures }],
      });
    expect(seams(['verification'])).toEqual([]);
    expect(seams([])).toEqual(['The program ai-usage-seams must require the feature verification.']);
    expect(problemsOf({ features: { verification: [] }, name: 'ai-usage-store' })).toEqual([
      'ai-usage-store may not have a verification feature.',
    ]);
    expect(
      problemsOf({ features: { default: ['verification'], verification: [] }, name: 'ai-usage-platform' }),
    ).toEqual(['ai-usage-platform may not enable verification through its feature default.']);
    expect(
      problemsOf(PLATFORM, {
        dependencies: [{ features: ['verification'], kind: 'dev', name: 'ai-usage-platform' }],
        name: 'ai-usage-store',
      }),
    ).toEqual(['ai-usage-store may not enable verification of ai-usage-platform: the build decides.']);
  });

  test('take every version and lint from the workspace', () => {
    expect(
      problemsOf({
        manifest: {
          dependencies: { hex: '0.4', serde: { workspace: true } },
          'dev-dependencies': { tempfile: { version: '3' } },
          lints: {},
          target: { 'cfg(unix)': { dependencies: { rustix: { path: '../rustix' } } } },
        },
        name: 'ai-usage-domain',
      }),
    ).toEqual([
      'ai-usage-domain must take hex from the workspace table of the root Cargo.toml.',
      'ai-usage-domain must take tempfile from the workspace table of the root Cargo.toml.',
      'ai-usage-domain must take rustix from the workspace table of the root Cargo.toml.',
      'ai-usage-domain must take the lints of the workspace.',
    ]);
  });
});
