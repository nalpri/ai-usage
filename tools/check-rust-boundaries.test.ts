import { describe, expect, test } from 'bun:test';
import {
  type CargoMetadata,
  type CargoPackage,
  findRustBoundaryProblems,
  type RustWorkspace,
} from './check-rust-boundaries';

interface Dependency {
  readonly features?: readonly string[];
  readonly kind?: 'build' | 'dev' | null;
  readonly name: string;
}

interface Crate {
  readonly dependencies?: readonly (Dependency | string)[];
  readonly features?: Readonly<Record<string, readonly string[]>>;
  /** The features cargo turns on in a verification build. */
  readonly inVerification?: readonly string[];
  readonly manifest?: Readonly<Record<string, unknown>>;
  readonly name: string;
  /** From a registry, or from a directory outside the workspace. */
  readonly origin?: 'directory' | 'registry';
  readonly targets?: CargoPackage['targets'];
}

const dependenciesOf = ({ dependencies = [] }: Crate): Required<Dependency>[] =>
  dependencies.map((dependency) => ({
    features: [],
    kind: null,
    ...(typeof dependency === 'string' ? { name: dependency } : dependency),
  }));

const isMember = ({ origin }: Crate): boolean => origin === undefined;

/** The part of `cargo metadata` the rules read, for these crates. A crate is its own id. */
const metadataOf = (crates: readonly Crate[], turnedOn: (crate: Crate) => readonly string[]): CargoMetadata => ({
  packages: crates.map((crate) => ({
    dependencies: dependenciesOf(crate),
    features: crate.features ?? {},
    id: crate.name,
    manifest_path: `/workspace/crates/${crate.name}/Cargo.toml`,
    name: crate.name,
    source: crate.origin === 'registry' ? 'registry+https://github.com/rust-lang/crates.io-index' : null,
    targets: crate.targets ?? [{ kind: ['lib'], name: crate.name }],
  })),
  resolve: {
    nodes: crates.map((crate) => ({
      deps: dependenciesOf(crate).map(({ kind, name }) => ({ dep_kinds: [{ kind }], pkg: name })),
      features: turnedOn(crate),
      id: crate.name,
    })),
  },
  workspace_members: crates.filter(isMember).map(({ name }) => name),
});

const PLATFORM: Crate = { features: { verification: [] }, inVerification: ['verification'], name: 'ai-usage-platform' };
const PROGRAMS: readonly Crate[] = [
  'ai-usage-cli',
  'ai-usage-engine',
  'ai-usage-mcp',
  'ai-usage-seams',
  'ai-usage-web',
].map((name) => ({
  dependencies: ['ai-usage-platform'],
  name,
  ...(name === 'ai-usage-seams' ? { targets: [{ kind: ['bin'], name, 'required-features': ['verification'] }] } : {}),
}));

const workspaceOf = (crates: readonly Crate[]): RustWorkspace => ({
  complete: metadataOf(crates, ({ features = {} }) => Object.keys(features)),
  manifests: new Map(crates.map(({ manifest, name }) => [name, { lints: { workspace: true }, ...manifest }])),
  ordinary: metadataOf(crates, () => []),
  verification: metadataOf(crates, ({ inVerification = [] }) => inVerification),
});

/** The problems of a sound workspace once these crates are added to it or take the place of their namesake. */
const problemsOf = (...crates: readonly Crate[]): readonly string[] => {
  const given = new Set(crates.map(({ name }) => name));
  return findRustBoundaryProblems(
    workspaceOf([...[PLATFORM, ...PROGRAMS].filter(({ name }) => !given.has(name)), ...crates]),
  );
};

const DOMAIN = { name: 'ai-usage-domain' };
const SOURCES = { name: 'ai-usage-sources' };
const RUSQLITE: Crate = { name: 'rusqlite', origin: 'registry' };
const STORE: Crate = { dependencies: ['rusqlite'], name: 'ai-usage-store' };
const WRITER: Crate = { dependencies: ['ai-usage-store', 'rusqlite'], name: 'ai-usage-store-writer' };

describe('the boundaries of the Rust workspace', () => {
  test('accept the intended shape', () => {
    expect(
      problemsOf(RUSQLITE, DOMAIN, SOURCES, STORE, WRITER, {
        dependencies: [
          'ai-usage-domain',
          'ai-usage-platform',
          'ai-usage-sources',
          'ai-usage-store',
          'ai-usage-store-writer',
        ],
        name: 'ai-usage-engine',
      }),
    ).toEqual([]);
  });

  test('refuse a dependency that is not in a lower layer, and so every cycle', () => {
    expect(problemsOf({ dependencies: ['ai-usage-platform'], name: 'ai-usage-domain' })).toEqual([
      'ai-usage-domain may not depend on ai-usage-platform: its layer is not below.',
    ]);
    expect(problemsOf(WRITER, { dependencies: ['ai-usage-store-writer'], name: 'ai-usage-store' })).toContain(
      'ai-usage-store may not depend on ai-usage-store-writer: its layer is not below.',
    );
  });

  test('keep the writer to the engine and the seams, tests apart', () => {
    const web = (kind: 'dev' | null) =>
      problemsOf(RUSQLITE, STORE, WRITER, {
        dependencies: ['ai-usage-platform', { kind, name: 'ai-usage-store-writer' }],
        name: 'ai-usage-web',
      });
    expect(web(null)).toEqual([
      'ai-usage-web may not reach ai-usage-store-writer: only ai-usage-engine and ai-usage-seams may.',
    ]);
    expect(web('dev')).toEqual([]);
  });

  test('find the writer behind a crate of a directory outside the workspace, and refuse such a crate', () => {
    expect(
      problemsOf(
        RUSQLITE,
        STORE,
        WRITER,
        { dependencies: ['ai-usage-store-writer'], name: 'helper', origin: 'directory' },
        { dependencies: ['ai-usage-platform', 'helper'], name: 'ai-usage-web' },
      ),
    ).toEqual([
      'helper comes from a directory and is not a crate of the workspace, so no rule covers it.',
      'ai-usage-web may not reach ai-usage-store-writer: only ai-usage-engine and ai-usage-seams may.',
    ]);
  });

  test('open SQLite to the store, the writer and the sources, tests apart', () => {
    const problem =
      'ai-usage-web may not reach SQLite except through ai-usage-sources, ai-usage-store, ai-usage-store-writer.';
    const web = (...dependencies: readonly (Dependency | string)[]) =>
      problemsOf(RUSQLITE, STORE, { dependencies: ['ai-usage-platform', ...dependencies], name: 'ai-usage-web' });
    expect(web('ai-usage-store')).toEqual([]);
    expect(web('ai-usage-store', { kind: 'dev', name: 'rusqlite' })).toEqual([]);
    expect(web('ai-usage-store', 'rusqlite')).toEqual([problem]);
    expect(
      problemsOf(
        RUSQLITE,
        { dependencies: ['rusqlite'], name: 'pool', origin: 'registry' },
        { dependencies: ['ai-usage-platform', 'pool'], name: 'ai-usage-web' },
      ),
    ).toEqual([problem]);
    expect(problemsOf(RUSQLITE, { dependencies: ['rusqlite'], name: 'ai-usage-sources' })).toEqual([]);
  });

  test('find an input or output crate below the domain through another crate', () => {
    expect(
      problemsOf(
        { dependencies: ['harmless'], name: 'ai-usage-domain' },
        { dependencies: ['tokio'], name: 'harmless', origin: 'registry' },
        { name: 'tokio', origin: 'registry' },
      ),
    ).toEqual(['ai-usage-domain may not reach tokio, directly or through another crate.']);
  });

  test.each(['ai-usage-cli', 'ai-usage-mcp', 'ai-usage-web'])('keep the sources out of %s', (name) => {
    expect(
      problemsOf(
        SOURCES,
        { dependencies: ['ai-usage-sources'], name: 'ai-usage-work' },
        { dependencies: ['ai-usage-platform', 'ai-usage-work'], name },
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
      problemsOf({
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
    expect(problemsOf({ ...PLATFORM, features: { default: ['verification'], verification: [] } })).toEqual([
      'ai-usage-platform may not enable verification through its feature default.',
    ]);
    expect(
      problemsOf({
        dependencies: [{ features: ['verification'], kind: 'dev', name: 'ai-usage-platform' }],
        name: 'ai-usage-store',
      }),
    ).toEqual(['ai-usage-store may not enable verification of ai-usage-platform: the build decides.']);
  });

  test('hold the builds to what cargo turns on in the end', () => {
    const sound = workspaceOf([PLATFORM, ...PROGRAMS]);
    expect(findRustBoundaryProblems(sound)).toEqual([]);
    expect(findRustBoundaryProblems({ ...sound, ordinary: sound.verification })).toEqual([
      'An ordinary build turns on verification of ai-usage-platform.',
    ]);
    // As when the feature of the seams no longer names the one of the platform.
    expect(findRustBoundaryProblems({ ...sound, verification: sound.ordinary })).toEqual([
      'ai-usage-seams/verification does not turn on verification of ai-usage-platform.',
    ]);
  });

  test.each(PROGRAMS.map(({ name }) => name))('refuse a verification build of %s without the platform', (name) => {
    expect(problemsOf({ ...PROGRAMS.find((program) => program.name === name), dependencies: [], name })).toEqual([
      `${name} does not reach ai-usage-platform, so its verification build has no stated clock.`,
    ]);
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
