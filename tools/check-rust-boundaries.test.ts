import { describe, expect, test } from 'bun:test';
import {
  type CargoMetadata,
  type CargoPackage,
  findRustBoundaryProblems,
  findSurfaceProblems,
  type RustWorkspace,
} from './check-rust-boundaries';

interface Dependency {
  readonly features?: readonly string[];
  /** The package cargo resolves it to, when it is not the one its name suggests. */
  readonly id?: string;
  readonly kind?: 'build' | 'dev' | null;
  readonly name: string;
}

interface Crate {
  readonly dependencies?: readonly (Dependency | string)[];
  readonly features?: Readonly<Record<string, readonly string[]>>;
  /** Its name, unless another crate has that name too. */
  readonly id?: string;
  /** The features cargo turns on in a verification build. */
  readonly inVerification?: readonly string[];
  readonly manifest?: Readonly<Record<string, unknown>>;
  readonly name: string;
  /** From a registry, or from a directory outside the workspace. */
  readonly origin?: 'directory' | 'registry';
  readonly targets?: CargoPackage['targets'];
}

const idOf = ({ id, name }: { readonly id?: string; readonly name: string }): string => id ?? name;

const dependenciesOf = ({ dependencies = [] }: Crate): Required<Dependency>[] =>
  dependencies.map((dependency) => {
    const declared: Dependency = typeof dependency === 'string' ? { name: dependency } : dependency;
    return { features: [], kind: null, ...declared, id: idOf(declared) };
  });

const isMember = ({ origin }: Crate): boolean => origin === undefined;

/** The part of `cargo metadata` the rules read, for these crates. */
const metadataOf = (crates: readonly Crate[], turnedOn: (crate: Crate) => readonly string[]): CargoMetadata => ({
  packages: crates.map((crate) => ({
    dependencies: dependenciesOf(crate),
    features: crate.features ?? {},
    id: idOf(crate),
    manifest_path: `/workspace/crates/${crate.name}/Cargo.toml`,
    name: crate.name,
    source: crate.origin === 'registry' ? 'registry+https://github.com/rust-lang/crates.io-index' : null,
    targets: crate.targets ?? [{ kind: ['lib'], name: crate.name }],
  })),
  resolve: {
    nodes: crates.map((crate) => ({
      deps: dependenciesOf(crate).map(({ id, kind }) => ({ dep_kinds: [{ kind }], pkg: id })),
      features: turnedOn(crate),
      id: idOf(crate),
    })),
  },
  workspace_members: crates.filter(isMember).map(idOf),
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
  manifests: new Map(crates.map((crate) => [idOf(crate), { lints: { workspace: true }, ...crate.manifest }])),
  ordinary: metadataOf(crates, () => []),
  verification: metadataOf(crates, ({ inVerification = [] }) => inVerification),
});

/** The problems of a sound workspace once these crates are added to it or take the place of their namesake. */
const problemsOf = (...crates: readonly Crate[]): readonly string[] => {
  const given = new Set(crates.map(idOf));
  return findRustBoundaryProblems(
    workspaceOf([...[PLATFORM, ...PROGRAMS].filter(({ name }) => !given.has(name)), ...crates]),
  );
};

const DOMAIN = { name: 'ai-usage-domain' };
const SOURCES = { name: 'ai-usage-sources' };
const RUSQLITE: Crate = { name: 'rusqlite', origin: 'registry' };
const SESSION_DETAIL: Crate = { dependencies: ['ai-usage-sources'], name: 'ai-usage-session-detail' };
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

  test('give a crate from elsewhere nothing of its namesake in the workspace', () => {
    const elsewhere = { id: 'elsewhere/ai-usage-store', name: 'ai-usage-store' };
    expect(
      problemsOf(
        RUSQLITE,
        STORE,
        { ...elsewhere, dependencies: ['rusqlite'], origin: 'registry' },
        { dependencies: ['ai-usage-platform', elsewhere], name: 'ai-usage-web' },
      ),
    ).toEqual([
      'ai-usage-web may not reach SQLite except through ai-usage-sources, ai-usage-store, ai-usage-store-writer.',
    ]);

    const platform = { id: 'elsewhere/ai-usage-platform', name: 'ai-usage-platform' };
    expect(
      problemsOf(
        { ...platform, features: { verification: [] }, inVerification: ['verification'], origin: 'registry' },
        { dependencies: [platform], name: 'ai-usage-web' },
      ),
    ).toEqual(['ai-usage-web is not linked with ai-usage-platform, so its verification build has no stated clock.']);
    // The feature of the namesake is not the one of the workspace either.
    expect(
      problemsOf(
        { ...platform, features: { verification: [] }, inVerification: ['verification'], origin: 'registry' },
        { ...PLATFORM, inVerification: [] },
      ),
    ).toEqual(['ai-usage-seams/verification does not turn on verification of ai-usage-platform.']);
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

  test.each(['ai-usage-cli', 'ai-usage-mcp'])('keep the sources out of %s, whatever the way', (name) => {
    for (const way of ['ai-usage-session-detail', 'ai-usage-sources', 'ai-usage-work']) {
      expect(
        problemsOf(
          SOURCES,
          SESSION_DETAIL,
          { dependencies: ['ai-usage-sources'], name: 'ai-usage-work' },
          { dependencies: ['ai-usage-platform', way], name },
        ),
      ).toEqual([`${name} may not reach ai-usage-sources, directly or through another crate.`]);
    }
  });

  test('open the sources to the web server through the detail of a Session alone, tests apart', () => {
    const web = (...dependencies: readonly (Dependency | string)[]) =>
      problemsOf(
        SOURCES,
        SESSION_DETAIL,
        { dependencies: ['ai-usage-sources'], name: 'ai-usage-work' },
        { dependencies: ['ai-usage-platform', ...dependencies], name: 'ai-usage-web' },
      );
    const problem = 'ai-usage-web may not reach ai-usage-sources except through ai-usage-session-detail.';
    expect(web('ai-usage-session-detail')).toEqual([]);
    expect(web('ai-usage-session-detail', { kind: 'dev', name: 'ai-usage-sources' })).toEqual([]);
    expect(web('ai-usage-sources')).toEqual([problem]);
    // The gate opens nothing beside it.
    expect(web('ai-usage-session-detail', 'ai-usage-sources')).toEqual([problem]);
    expect(web('ai-usage-session-detail', 'ai-usage-work')).toEqual([problem]);
  });

  test('keep the usage database and the engine out of the detail of a Session', () => {
    const detail = (dependency: string) =>
      problemsOf(
        RUSQLITE,
        SOURCES,
        STORE,
        WRITER,
        { name: 'ai-usage-control' },
        { ...SESSION_DETAIL, dependencies: ['ai-usage-sources', dependency] },
      );
    expect(detail('ai-usage-control')).toEqual([
      'ai-usage-session-detail may not reach ai-usage-control, directly or through another crate.',
    ]);
    const store = 'ai-usage-session-detail may not reach ai-usage-store, directly or through another crate.';
    expect(detail('ai-usage-store')).toEqual([store]);
    expect(detail('ai-usage-store-writer')).toEqual([
      'ai-usage-session-detail may not depend on ai-usage-store-writer: its layer is not below.',
      'ai-usage-session-detail may not reach ai-usage-store-writer: only ai-usage-engine and ai-usage-seams may.',
      store,
    ]);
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

  test.each(PROGRAMS.map(({ name }) => name))(
    'refuse a verification build of %s not linked with the platform',
    (name) => {
      const program = PROGRAMS.find((candidate) => candidate.name === name);
      const problem = `${name} is not linked with ai-usage-platform, so its verification build has no stated clock.`;
      expect(problemsOf({ ...program, dependencies: [], name })).toEqual([problem]);
      // A build script is another program.
      expect(problemsOf({ ...program, dependencies: [{ kind: 'build', name: 'ai-usage-platform' }], name })).toEqual([
        problem,
      ]);
    },
  );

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

describe('the public surface of a crate', () => {
  const SOURCE = `
mod detail;
pub use detail::{Detail, Turn};
pub(crate) use ai_usage_sources::Raw;

/// Why nothing is there. A pub fn of a comment is none.
#[derive(Clone, Copy)]
pub enum Why {
    Gone,
    /// From this line on.
    Broken {
        line: u64,
    },
}

pub struct Session {
    pub detail: Detail,
    raw: Raw,
}

impl Session {
    pub(crate) fn raw(&self) -> &Raw {
        &self.raw
    }
}

pub fn read(
    home: &Path,
    id: &str,
) -> Result<Session, Why> {
    Session::of(home, id).ok_or(Why::Gone)
}
`;
  const SURFACE = [
    'detail: Detail',
    'enum Why { Gone, Broken { line: u64 } }',
    'fn read(home: &Path, id: &str) -> Result<Session, Why>',
    'struct Session',
    'use detail::{Detail, Turn}',
  ];
  const surfaceProblems = (...sources: readonly string[]) => findSurfaceProblems('gate', SURFACE, sources);
  const unlisted = (declaration: string) =>
    `gate makes this public, which is not on its list in tools/check-rust-boundaries.ts: pub ${declaration}`;
  const gone = (declaration: string) =>
    `gate does not have this, which is on its list in tools/check-rust-boundaries.ts: pub ${declaration}`;

  test('is accepted as it is listed', () => {
    expect(surfaceProblems(SOURCE)).toEqual([]);
    expect(surfaceProblems(SOURCE, 'pub(crate) struct Text(String);\npub(super) fn of(public: bool) {}\n')).toEqual([]);
  });

  test.each([
    [
      'a function',
      'pub fn list(home: &Path) -> Vec<String> {\n    Vec::new()\n}',
      'fn list(home: &Path) -> Vec<String>',
    ],
    ['a function behind an attribute', '#[must_use] pub const fn most() -> u8 {\n    1\n}', 'const fn most() -> u8'],
    ['a method', 'impl Why {\n    pub fn raw(&self) -> &Raw {\n        &self.0\n    }\n}', 'fn raw(&self) -> &Raw'],
    ['a function like a listed one', SOURCE.slice(SOURCE.indexOf('pub fn read')), SURFACE[2]],
    ['a type', 'pub struct Path(pub String);', 'struct Path(pub String)'],
    [
      'another name of a type',
      'pub type Analysis = ai_usage_sources::Analysis;',
      'type Analysis = ai_usage_sources::Analysis',
    ],
    ['a trait', 'pub trait History {\n    fn text(&self) -> &str;\n}', 'trait History'],
    ['a module', 'pub mod detail;', 'mod detail'],
    ['a module with a body', 'pub mod raw {\n    fn of() {}\n}', 'mod raw'],
    [
      'a re-export',
      'pub use ai_usage_sources::{\n    codex_sessions,\n    Raw,\n};',
      'use ai_usage_sources::{ codex_sessions, Raw }',
    ],
    ['a re-exported crate', 'pub extern crate ai_usage_sources;', 'extern crate ai_usage_sources'],
  ])('does not grow by %s', (_, added, declaration = '') => {
    expect(surfaceProblems(SOURCE, added)).toEqual([unlisted(declaration)]);
  });

  test.each([
    ['a field', 'raw: Raw', 'pub raw: Raw', [unlisted('raw: Raw')]],
    [
      'a variant',
      'Gone,',
      'Gone(Raw),',
      [gone('enum Why { Gone, Broken { line: u64 } }'), unlisted('enum Why { Gone(Raw), Broken { line: u64 } }')],
    ],
    [
      'what a function gives',
      '-> Result<Session, Why>',
      '-> Result<Raw, Why>',
      [
        gone('fn read(home: &Path, id: &str) -> Result<Session, Why>'),
        unlisted('fn read(home: &Path, id: &str) -> Result<Raw, Why>'),
      ],
    ],
    [
      'the names of a re-export',
      '{Detail, Turn}',
      '{Detail, Raw, Turn}',
      [gone('use detail::{Detail, Turn}'), unlisted('use detail::{Detail, Raw, Turn}')],
    ],
  ])('does not open %s', (_, before, after, problems) => {
    expect(surfaceProblems(SOURCE.replace(before, after))).toEqual(problems);
  });

  test('has nothing on its list that is gone', () => {
    expect(surfaceProblems()).toEqual(SURFACE.map(gone));
  });
});
