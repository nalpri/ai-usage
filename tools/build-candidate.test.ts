import { afterEach, describe, expect, test } from 'bun:test';
import { access, chmod, constants, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseCandidateArguments } from './build-candidate';

/**
 * The tool runs as it does for a developer, with a cargo that writes small files: what the programs are is not its
 * business, and a machine without a Rust toolchain can still run this suite.
 */

const repositoryRoot = path.resolve(import.meta.dir, '..');
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

/**
 * Answers as cargo does, one program per selected crate. `contents` is what every program contains, and `during` runs
 * while cargo would be compiling.
 */
const fakeCargo = (directory: string, contents: string, during: string): string => `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" > '${directory}/arguments'
${during}
echo '{"reason":"compiler-artifact","target":{"name":"serde"},"executable":null}'
for name in ai-usage ai-usage-engine ai-usage-mcp ai-usage-web ai-usage-seams; do
  crate="$name"
  if [ "$name" = ai-usage ]; then crate=ai-usage-cli; fi
  case " $* " in
    *" --package $crate "*)
      printf 'program %s ${contents}' "$name" > "${directory}/$name"
      chmod 755 "${directory}/$name"
      echo '{"reason":"compiler-artifact","target":{"name":"'"$name"'"},"executable":"${directory}/'"$name"'"}'
      ;;
  esac
done
`;

/** Replaces each program just before it is copied, as another build of the same checkout could. */
const REPLACED_BEFORE_THE_COPY = `import { mock } from 'bun:test';
import promises from 'node:fs/promises';
const real = { ...promises };
await mock.module('node:fs/promises', () => ({
  ...real,
  copyFile: async (from, to) => {
    await real.writeFile(from, 'program VERIFICATION_INTERRUPTION');
    await real.copyFile(from, to);
  },
}));
`;

const setUp = async ({
  contents = '',
  during = '',
  isReplaced = false,
  checkout = repositoryRoot,
  out: chosen,
}: {
  readonly checkout?: string;
  readonly contents?: string;
  readonly during?: string;
  readonly isReplaced?: boolean;
  readonly out?: string;
} = {}) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-candidate-'));
  temporaryDirectories.push(directory);
  const tools = path.join(directory, 'tools');
  await mkdir(tools);
  await writeFile(path.join(tools, 'cargo'), fakeCargo(tools, contents, during));
  await chmod(path.join(tools, 'cargo'), 0o755);
  await writeFile(path.join(tools, 'preload.ts'), isReplaced ? REPLACED_BEFORE_THE_COPY : '');
  const out = chosen ?? path.join(directory, 'candidate');
  const build = async (...options: readonly string[]) => {
    const command = ['bun', '--preload', path.join(tools, 'preload.ts'), 'tools/build-candidate.ts'];
    const child = Bun.spawn([...command, '--out', out, ...options], {
      cwd: checkout,
      env: { ...process.env, PATH: `${tools}:${process.env.PATH ?? ''}` },
      stderr: 'pipe',
      stdout: 'ignore',
    });
    const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    return { exitCode, stderr };
  };
  return {
    build,
    cargoArguments: () => readFile(path.join(tools, 'arguments'), 'utf8'),
    directory,
    manifest: async (): Promise<unknown> => JSON.parse(await readFile(path.join(out, 'candidate.json'), 'utf8')),
    out,
  };
};

const git = async (repository: string, ...args: readonly string[]): Promise<string> => {
  const child = Bun.spawn(['git', '-c', 'user.name=Build', '-c', 'user.email=build@example.invalid', ...args], {
    cwd: repository,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
    stderr: 'inherit',
    stdout: 'pipe',
  });
  const [exitCode, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  if (exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} exited ${exitCode}.`);
  }
  return output.trim();
};

/** A clean checkout that holds the tool, so that a test decides what Git says of it. */
const createCheckout = async (): Promise<string> => {
  const checkout = await mkdtemp(path.join(tmpdir(), 'ai-usage-candidate-checkout-'));
  temporaryDirectories.push(checkout);
  await mkdir(path.join(checkout, 'tools'));
  await copyFile(
    path.join(repositoryRoot, 'tools/build-candidate.ts'),
    path.join(checkout, 'tools/build-candidate.ts'),
  );
  await git(checkout, 'init', '--quiet');
  await git(checkout, 'add', '--all');
  await git(checkout, 'commit', '--quiet', '--no-gpg-sign', '-m', 'sources');
  return checkout;
};

const printedBy = async (command: readonly string[], input: unknown): Promise<unknown> => {
  const child = Bun.spawn([...command], {
    cwd: tmpdir(),
    stderr: 'inherit',
    stdin: new Blob([JSON.stringify(input)]),
    stdout: 'pipe',
  });
  const [exitCode, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  if (exitCode !== 0) {
    throw new Error(`${command.join(' ')} exited ${exitCode}.`);
  }
  return JSON.parse(output);
};

const COMMIT_OR_NULL = /^(?:null|[0-9a-f]{40})$/;
const PRODUCTION_PROGRAMS = ['ai-usage', 'ai-usage-engine', 'ai-usage-mcp', 'ai-usage-web'];

describe('the build of the candidate', () => {
  test('writes the production programs and what they are', async () => {
    const { build, cargoArguments, directory, manifest, out } = await setUp();
    expect(await build()).toMatchObject({ exitCode: 0 });

    expect((await readdir(out)).sort()).toEqual(['bin', 'candidate.json']);
    expect((await readdir(path.join(out, 'bin'))).sort()).toEqual(PRODUCTION_PROGRAMS);
    const { commit, ...built } = (await manifest()) as Record<string, unknown>;
    expect(String(commit)).toMatch(COMMIT_OR_NULL);
    expect(built).toEqual({ binaries: PRODUCTION_PROGRAMS, profile: 'release', verification: false, version: 1 });
    await access(path.join(out, 'bin/ai-usage'), constants.X_OK);
    const requested = await cargoArguments();
    expect(requested).toContain('--release --locked');
    expect(requested).not.toContain('verification');
    expect((await readdir(directory)).sort()).toEqual(['candidate', 'tools']);
  });

  test('adds the seams to a verification build, made in a target directory of its own', async () => {
    const { build, cargoArguments, manifest, out } = await setUp({ contents: 'AI_USAGE_VERIFICATION_CLOCK' });
    expect(await build('--verification')).toMatchObject({ exitCode: 0 });

    expect((await readdir(out)).sort()).toEqual(['bin', 'candidate.json', 'seams']);
    expect(await manifest()).toMatchObject({
      binaries: [...PRODUCTION_PROGRAMS, 'ai-usage-seams'],
      verification: true,
    });
    const requested = await cargoArguments();
    expect(requested).toContain('--features ai-usage-seams/verification');
    expect(requested).toContain(`--target-dir ${path.join(repositoryRoot, 'target/verification')}`);

    // The seam the harness has for the reference, over the same source.
    const point = (firstObservedAt: string, lastObservedAt: string, usedPercent: number) => ({
      firstObservedAt,
      lastObservedAt,
      resetsAt: '2026-12-08T00:00:00.000Z',
      usedPercent,
    });
    const input = {
      partial: false,
      points: [
        point('2026-12-01T01:00:00.000Z', '2026-12-01T02:00:00.000Z', 10),
        point('2026-12-01T02:05:00.000Z', '2026-12-01T03:00:00.000Z', 25),
      ],
      window: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-02T00:00:00.000Z' },
    };
    const reference = path.join(repositoryRoot, 'tools/verification/sandbox/reference-seams.ts');
    const drawn = await printedBy(['bun', path.join(out, 'seams/plot.js')], input);
    expect(drawn).not.toHaveProperty('failure');
    expect(drawn).toEqual(await printedBy(['bun', reference, repositoryRoot, 'plot'], input));
  });

  test.each(['AI_USAGE_VERIFICATION_CLOCK', 'VERIFICATION_INTERRUPTION'])(
    'refuses a production program that contains %s',
    async (variable) => {
      const { build, directory } = await setUp({ contents: variable });
      const { exitCode, stderr } = await build();
      expect(exitCode).not.toBe(0);
      expect(stderr).toContain(`The production program ai-usage contains ${variable}.`);
      expect(await readdir(directory)).toEqual(['tools']);
    },
  );

  test('inspects the bytes it publishes, not those it found', async () => {
    const { build, directory } = await setUp({ isReplaced: true });
    const { exitCode, stderr } = await build();
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain('The production program ai-usage contains VERIFICATION_INTERRUPTION.');
    expect(await readdir(directory)).toEqual(['tools']);
  });

  test('replaces an earlier candidate, and an empty directory', async () => {
    const { build, directory, manifest, out } = await setUp();
    await mkdir(out);
    expect(await build('--verification')).toMatchObject({ exitCode: 0 });
    expect(await build()).toMatchObject({ exitCode: 0 });
    expect(await manifest()).toMatchObject({ verification: false });
    expect((await readdir(out)).sort()).toEqual(['bin', 'candidate.json']);
    expect((await readdir(directory)).sort()).toEqual(['candidate', 'tools']);
  });

  const MANIFEST = JSON.stringify({
    binaries: ['ai-usage'],
    commit: null,
    profile: 'release',
    verification: false,
    version: 1,
  });
  test.each([
    ['without a manifest', { 'notes.txt': 'kept' }],
    ['whose manifest is of something else', { 'candidate.json': '{ "name": "Ada" }', 'history.sqlite': 'kept' }],
    ['whose manifest is no JSON', { 'candidate.json': 'kept' }],
    ['with a file beside a candidate', { 'bin/ai-usage': '', 'candidate.json': MANIFEST, 'notes.txt': 'kept' }],
    ['with a file among the programs', { 'bin/ai-usage': '', 'bin/notes.txt': 'kept', 'candidate.json': MANIFEST }],
    ['with a program its manifest does not name', { 'bin/ai-usage-web': 'kept', 'candidate.json': MANIFEST }],
  ] as const)('refuses a directory %s, and leaves it alone', async (_name, files) => {
    const { build, out } = await setUp();
    for (const [file, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(out, file)), { recursive: true });
      await writeFile(path.join(out, file), text);
    }
    const { exitCode, stderr } = await build();
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain('holds something other than a candidate');
    for (const [file, text] of Object.entries(files)) {
      expect(await readFile(path.join(out, file), 'utf8')).toBe(text);
    }
  });

  test('keeps a file that reaches an earlier candidate during the build', async () => {
    const checkout = await createCheckout();
    const out = path.join(checkout, 'candidate');
    expect(await (await setUp({ checkout, out })).build()).toMatchObject({ exitCode: 0 });
    const { build } = await setUp({ checkout, during: `echo kept > '${out}/notes.txt'`, out });
    expect((await build()).exitCode).not.toBe(0);
    expect(await readFile(path.join(out, 'notes.txt'), 'utf8')).toBe('kept\n');
  });

  test('names the commit of a clean checkout, whatever it writes there itself', async () => {
    const checkout = await createCheckout();
    const { build, manifest } = await setUp({ checkout, out: path.join(checkout, 'builds/[candidate] *') });
    for (const attempt of ['first', 'over the first']) {
      expect({ attempt, ...(await build()) }).toMatchObject({ attempt, exitCode: 0 });
      expect(await manifest()).toMatchObject({ commit: await git(checkout, 'rev-parse', 'HEAD') });
    }
  });

  test.each([
    ['has a change', 'echo change > note.txt', ''],
    ['changes during the build', '', 'echo change > note.txt'],
    [
      'moves to another commit during the build',
      '',
      'git -c user.name=Build -c user.email=build@example.invalid commit --quiet --no-gpg-sign --allow-empty -m moved',
    ],
  ])('names no commit when the checkout %s', async (_name, before, during) => {
    const checkout = await createCheckout();
    if (before !== '') {
      expect(Bun.spawnSync(['bash', '-c', before], { cwd: checkout }).exitCode).toBe(0);
    }
    const { build, manifest } = await setUp({ checkout, during });
    expect(await build()).toMatchObject({ exitCode: 0 });
    expect(await manifest()).toMatchObject({ commit: null });
  });

  test.each([
    [[]],
    [['--out']],
    [['--out', 'relative']],
    [['--verification']],
    [['--out', '/a', '--out', '/b']],
    [['--out', '/a', '--debug']],
  ])('refuses the arguments %j', (args) => {
    expect(() => parseCandidateArguments(args)).toThrow('Usage:');
  });
});
