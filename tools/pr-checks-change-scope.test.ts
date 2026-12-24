import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { bundlePlot } from './build-candidate';
import { fixtureEnvironment, fixtureGit } from './git-fixture.test-helper';
import { workflowScript, workflowShell } from './workflow-script.test-helper';

/**
 * The Change Scope job of the PR workflow decides from a pull request's changed files which jobs run. Its
 * script is read from the workflow and run, as GitHub runs it, in a scratch repository whose last commit
 * changes exactly the given files.
 */

const repositoryRoot = path.resolve(import.meta.dir, '..');
const temporaryDirectories: string[] = [];
const OUTPUT_LINE = /^(\w+)=(.*)$/;
// The one GitHub expression in the scope script; the runner substitutes it before the shell starts.
const EVENT_NAME_EXPRESSION = /\$\{\{\s*github\.event_name\s*\}\}/g;

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

const scopeScript = async (): Promise<string> =>
  (await workflowScript('changes', 'scope')).replace(EVENT_NAME_EXPRESSION, 'pull_request');

const run = async (command: readonly string[], cwd: string, env: Record<string, string> = {}): Promise<void> => {
  const child = Bun.spawn([...command], {
    cwd,
    env: fixtureEnvironment(env),
    stderr: 'pipe',
    stdout: 'ignore',
  });
  const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  if (exitCode !== 0) {
    throw new Error(`${command.slice(0, 2).join(' ')} exited ${exitCode}: ${stderr}`);
  }
};

const commitFiles = async (repository: string, files: readonly string[], message: string): Promise<void> => {
  for (const file of files) {
    await mkdir(path.dirname(path.join(repository, file)), { recursive: true });
    await writeFile(path.join(repository, file), `${message}\n`);
  }
  await fixtureGit(repository, 'add', '--', ...files);
  await fixtureGit(repository, 'commit', '--quiet', '--no-gpg-sign', '-m', message);
};

const scopeOf = async (changedFiles: readonly string[]): Promise<Record<string, string>> => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-change-scope-'));
  temporaryDirectories.push(root);
  const repository = path.join(root, 'repository');
  await mkdir(repository);
  await fixtureGit(repository, 'init', '--quiet');
  await commitFiles(repository, ['base.txt'], 'base');
  await commitFiles(repository, changedFiles, 'change');
  const output = path.join(root, 'github-output');
  await writeFile(output, '');
  await run(workflowShell(await scopeScript()), repository, {
    GITHUB_OUTPUT: output,
    RUNNER_TEMP: root,
  });
  return Object.fromEntries(
    (await readFile(output, 'utf8')).split('\n').flatMap((line) => {
      const match = OUTPUT_LINE.exec(line);
      return match?.[1] === undefined ? [] : [[match[1], match[2] ?? '']];
    }),
  );
};

const NOTHING = { browser: 'false', code: 'false', rust: 'false', verification: 'none' };
const APPLICATION = { ...NOTHING, browser: 'true', code: 'true' };
const RUST = { ...NOTHING, rust: 'true' };
const SPECIFICATION = { ...APPLICATION, rust: 'true' };
const HARNESS = { ...NOTHING, code: 'true', rust: 'true', verification: 'complete' };
const TOOLCHAIN = { browser: 'true', code: 'true', rust: 'true', verification: 'fast' };

describe('PR Checks change scope', () => {
  test.each([
    ['documentation only', ['README.md', 'docs/guide.md', 'plans/999-example.md'], NOTHING],
    ['agent notes and instructions', ['.claude/CLAUDE.md', '.agent-memory/note.md'], NOTHING],
    // A tools test runs the hook command this file declares.
    ['the Claude Code hook configuration', ['.claude/settings.json'], { ...NOTHING, code: 'true' }],
    ['CLI code, which the crates are compared with', ['apps/cli/src/main.ts'], { ...RUST, code: 'true' }],
    ['the CLI beside its code', ['apps/cli/package.json'], { ...NOTHING, code: 'true' }],
    ['workspace code', ['packages/mcp-adapter/src/server.ts'], APPLICATION],
    ['the verification harness', ['tools/verification/checks.ts'], HARNESS],
    ['a text of the verification harness', ['tools/verification/notes.md'], HARNESS],
    ['a name that Git would quote', ['tools/verification/né "x".json'], HARNESS],
    ['the toolchain', ['bun.lock'], TOOLCHAIN],
    ['the scripts', ['package.json'], TOOLCHAIN],
    ['the workflow itself', ['.github/workflows/pr-checks.yml'], TOOLCHAIN],
    ['the harness and its toolchain', ['bun.lock', 'tools/verification/checks.ts'], { ...HARNESS, browser: 'true' }],
    ['Rust code', ['crates/ai-usage-domain/src/lib.rs', 'crates/parity.json'], RUST],
    [
      'the Rust workspace',
      ['Cargo.toml', 'Cargo.lock', 'rust-toolchain.toml', 'rustfmt.toml', 'clippy.toml', 'docs/guide.md'],
      RUST,
    ],
    ['the configuration of cargo', ['.cargo/config.toml', '.cargo/config'], RUST],
    ['a script beside the configuration of cargo', ['.cargo/hooks/check.ts'], APPLICATION],
    // The text can be what a Rust test reads.
    ['a text of a crate', ['crates/ai-usage-skills/tests/fixtures/SKILL.md'], RUST],
    ['a manifest of cargo outside the workspace', ['apps/web/Cargo.toml'], APPLICATION],
    ['what builds the candidate', ['tools/build-candidate.ts'], { ...APPLICATION, rust: 'true' }],
    ['the description of the API', ['packages/api-client/openapi.json'], { ...APPLICATION, rust: 'true' }],
    [
      'the client of the engine, which a Rust test speaks to',
      ['packages/usage-engine-control/src/client.ts'],
      { ...APPLICATION, rust: 'true' },
    ],
    ['the engine itself', ['apps/usage-engine/src/control-server.ts'], { ...APPLICATION, rust: 'true' }],
    [
      'the state that the engine tells',
      ['packages/report-core/src/source-control.ts'],
      { ...APPLICATION, rust: 'true' },
    ],
    ...[
      'report-core/src/merge-bundle.ts',
      'usage-store/src/local-rows.ts',
      'report-data/src/project-projection.ts',
      'usage-engine-runtime/src/live.ts',
    ].map((file) => [`${file}, which the crates are compared with`, [`packages/${file}`], SPECIFICATION] as const),
    [
      'the collectors, which the crates are compared with',
      ['packages/local-collectors/src/collectors/codex.ts'],
      SPECIFICATION,
    ],
    ...[
      'packages/web-contract/src/session.ts',
      'apps/web/src/server/report-observation.server.ts',
      'apps/web/src/lib/server/rpc/router.ts',
    ].map((file) => [`${file}, which the Rust web server has to answer as`, [file], SPECIFICATION] as const),
    [
      'the events that the engine tells',
      ['packages/usage-engine-runtime/src/runtime.ts'],
      { ...APPLICATION, rust: 'true' },
    ],
    [
      'the identity of the machine, which a Rust test compares',
      ['packages/local-machine/src/machine-config.ts'],
      { ...APPLICATION, rust: 'true' },
    ],
    [
      'the answers that both languages are tested against',
      ['crates/ai-usage-web/tests/golden/quota-history.json'],
      { ...RUST, code: 'true' },
    ],
    [
      'the schema of the configuration, which its export tool is tested against',
      ['crates/ai-usage-config/ai-usage.config.schema.json'],
      { ...RUST, code: 'true' },
    ],
    ['what checks the crates', ['tools/check-rust-boundaries.ts'], { ...APPLICATION, rust: 'true' }],
    [
      'Rust and application code',
      ['crates/ai-usage-domain/src/lib.rs', 'packages/web-contract/src/contract.ts'],
      { ...APPLICATION, rust: 'true' },
    ],
  ] as const)('%s', async (_name, files, scope) => {
    expect(await scopeOf(files)).toEqual(scope);
  });

  test.each(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'svelte'])(
    'a .%s file of a crate gets the static checks of its extension',
    async (extension) => {
      expect(await scopeOf([`crates/ai-usage-domain/tests/golden/make.${extension}`])).toEqual({
        ...RUST,
        code: 'true',
      });
    },
  );

  test('every file the candidate draws the Quotas chart with', async () => {
    const outdir = await mkdtemp(path.join(tmpdir(), 'ai-usage-plot-'));
    temporaryDirectories.push(outdir);
    const files = await bundlePlot(repositoryRoot, outdir);
    expect(files).toContain('apps/web/src/lib/features/quotas/plot.ts');
    for (const file of files) {
      expect({ file, scope: await scopeOf([file]) }).toEqual({ file, scope: { ...APPLICATION, rust: 'true' } });
    }
  });
});
