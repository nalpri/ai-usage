import { afterEach, describe, expect, test } from 'bun:test';
import {
  access,
  chmod,
  constants,
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseCandidateArguments } from './build-candidate';
import { fixtureEnvironment, fixtureGit } from './git-fixture.test-helper';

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

/**
 * The pages take a build of the whole application, and those of the demo another one, so `bun` stands in for these two
 * commands and is itself for every other. The product runs the real one in CI, before the browser suite of the static pages.
 */
const fakeBun = (pages: string): string => `#!/usr/bin/env bash
set -eu
case "$*" in
  "--no-env-file run --cwd apps/web build:static --out \${@: -1}") kind=application ;;
  "--no-env-file run --cwd apps/web build:static --demo --out \${@: -1}") kind=demo ;;
  *) exec '${process.execPath}' "$@" ;;
esac
${pages}
mkdir "\${@: -1}"
echo "$kind" > "\${@: -1}/shell.html"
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
  pages = '',
}: {
  readonly checkout?: string;
  readonly contents?: string;
  readonly during?: string;
  readonly isReplaced?: boolean;
  readonly out?: string;
  /** Runs before the pages are written. */
  readonly pages?: string;
} = {}) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-candidate-'));
  temporaryDirectories.push(directory);
  const tools = path.join(directory, 'tools');
  await mkdir(tools);
  await writeFile(path.join(tools, 'cargo'), fakeCargo(tools, contents, during));
  await chmod(path.join(tools, 'cargo'), 0o755);
  await writeFile(path.join(tools, 'bun'), fakeBun(pages));
  await chmod(path.join(tools, 'bun'), 0o755);
  await writeFile(path.join(tools, 'preload.ts'), isReplaced ? REPLACED_BEFORE_THE_COPY : '');
  const out = chosen ?? path.join(directory, 'candidate');
  const start = (...command: readonly string[]) =>
    Bun.spawn([process.execPath, '--preload', path.join(tools, 'preload.ts'), ...command], {
      cwd: checkout,
      env: fixtureEnvironment({ PATH: `${tools}:${process.env.PATH ?? ''}` }),
      stderr: 'pipe',
      stdout: 'ignore',
    });
  const run = async (...command: readonly string[]) => {
    const child = start(...command);
    const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    return { exitCode, stderr };
  };
  return {
    build: async (...options: readonly string[]) => await run('tools/build-candidate.ts', '--out', out, ...options),
    buildApplication: async () => await run('tools/build-candidate.ts', '--application'),
    run,
    start,
    cargoArguments: () => readFile(path.join(tools, 'arguments'), 'utf8'),
    directory,
    manifest: async (): Promise<unknown> => JSON.parse(await readFile(path.join(out, 'candidate.json'), 'utf8')),
    out,
  };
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
  await fixtureGit(checkout, 'init', '--quiet');
  await fixtureGit(checkout, 'add', '--all');
  await fixtureGit(checkout, 'commit', '--quiet', '--no-gpg-sign', '-m', 'sources');
  return checkout;
};

const printedBy = async (command: readonly string[], input: unknown): Promise<unknown> => {
  const child = Bun.spawn([...command], {
    cwd: tmpdir(),
    env: fixtureEnvironment(),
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

/** Where a build of this checkout is, as the one before it and whatever is left of others. */
const buildsOf = async (checkout: string): Promise<readonly string[]> =>
  (await readdir(path.join(checkout, '.output-build'))).sort();

const COMMIT_OR_NULL = /^(?:null|[0-9a-f]{40})$/;
const PRODUCTION_PROGRAMS = ['ai-usage', 'ai-usage-engine', 'ai-usage-mcp', 'ai-usage-web'];

describe('the build of the candidate', () => {
  test('writes the production programs and what they are', async () => {
    const { build, cargoArguments, directory, manifest, out } = await setUp();
    expect(await build()).toMatchObject({ exitCode: 0 });

    expect((await readdir(out)).sort()).toEqual(['bin', 'candidate.json', 'web', 'web-demo']);
    expect(await readFile(path.join(out, 'web/shell.html'), 'utf8')).toBe('application\n');
    expect(await readFile(path.join(out, 'web-demo/shell.html'), 'utf8')).toBe('demo\n');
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

    expect((await readdir(out)).sort()).toEqual(['bin', 'candidate.json', 'seams', 'web', 'web-demo']);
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

  test('publishes nothing without its pages', async () => {
    const { build, directory } = await setUp({ pages: 'exit 3' });
    const { exitCode, stderr } = await build();
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain('The build of the pages exited 3.');
    expect(await readdir(directory)).toEqual(['tools']);
  });

  test('inspects the bytes it publishes, not those it found', async () => {
    const { build, directory } = await setUp({ isReplaced: true });
    const { exitCode, stderr } = await build();
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain('The production program ai-usage contains VERIFICATION_INTERRUPTION.');
    expect(await readdir(directory)).toEqual(['tools']);
  });

  test('fills an empty directory, and nothing that holds a file', async () => {
    const { build, directory, manifest, out } = await setUp();
    await mkdir(out);
    expect(await build()).toMatchObject({ exitCode: 0 });

    const { exitCode, stderr } = await build('--verification');
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain(`${out} is not an empty directory. Name a new one.`);
    expect(await manifest()).toMatchObject({ verification: false });
    expect((await readdir(directory)).sort()).toEqual(['candidate', 'tools']);
  });

  test.each([
    ['a file', (out: string) => writeFile(out, 'kept')],
    ['a link to an empty directory', (out: string) => symlink(tmpdir(), out)],
    ['a link to nowhere', (out: string) => symlink('/nowhere', out)],
  ])('refuses %s as its output', async (_name, make) => {
    const { build, out } = await setUp();
    await make(out);
    const { exitCode, stderr } = await build();
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain('is not an empty directory');
  });

  test('keeps what reaches its output during the build, and leaves only that', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-candidate-output-'));
    temporaryDirectories.push(root);
    const out = path.join(root, 'candidate');
    const { build } = await setUp({ during: `mkdir '${out}' && echo kept > '${out}/notes.txt'`, out });
    expect((await build()).exitCode).not.toBe(0);
    expect(await readdir(root)).toEqual(['candidate']);
    expect(await readdir(out)).toEqual(['notes.txt']);
    expect(await readFile(path.join(out, 'notes.txt'), 'utf8')).toBe('kept\n');
  });

  test('names the commit of a clean checkout, even when it builds there', async () => {
    const checkout = await createCheckout();
    const { build, manifest } = await setUp({ checkout, out: path.join(checkout, 'builds/[candidate] *') });
    expect(await build()).toMatchObject({ exitCode: 0 });
    expect(await manifest()).toMatchObject({ commit: await fixtureGit(checkout, 'rev-parse', 'HEAD') });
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
      expect(Bun.spawnSync(['bash', '-c', before], { cwd: checkout, env: fixtureEnvironment() }).exitCode).toBe(0);
    }
    const { build, manifest } = await setUp({ checkout, during });
    expect(await build()).toMatchObject({ exitCode: 0 });
    expect(await manifest()).toMatchObject({ commit: null });
  });

  test.each([
    [[]],
    [['--application', '--verification']],
    [['--application', '--out', '/a']],
    [['--out']],
    [['--out', 'relative']],
    [['--verification']],
    [['--out', '/a', '--out', '/b']],
    [['--out', '/a', '--debug']],
  ])('refuses the arguments %j', (args) => {
    expect(() => parseCandidateArguments(args)).toThrow('Usage:');
  });
});

describe('the build of this checkout', () => {
  test('replaces the last one as a whole, and keeps that one until the next', async () => {
    const checkout = await createCheckout();
    const app = path.join(checkout, '.output-build/app');
    const first = await setUp({ checkout, contents: 'first' });
    expect(await first.buildApplication()).toMatchObject({ exitCode: 0 });
    expect((await readdir(app)).sort()).toEqual(['bin', 'candidate.json', 'web', 'web-demo']);
    expect((await readdir(path.join(app, 'bin'))).sort()).toEqual(PRODUCTION_PROGRAMS);
    await writeFile(path.join(app, 'web/of-the-first'), '');

    const second = await setUp({ checkout, contents: 'second' });
    expect(await second.buildApplication()).toMatchObject({ exitCode: 0 });
    expect(await readdir(path.join(app, 'web'))).toEqual(['shell.html']);
    expect(await readFile(path.join(app, 'bin/ai-usage-engine'), 'utf8')).toBe('program ai-usage-engine second');
    expect(await buildsOf(checkout)).toEqual(['app', 'app.previous']);
    expect(await readFile(path.join(`${app}.previous`, 'bin/ai-usage-engine'), 'utf8')).toEndWith('first');

    expect(await second.buildApplication()).toMatchObject({ exitCode: 0 });
    expect(await buildsOf(checkout)).toEqual(['app', 'app.previous']);
    expect(await readFile(path.join(`${app}.previous`, 'bin/ai-usage-engine'), 'utf8')).toEndWith('second');
  });

  test.each([
    ['cargo fails', { during: 'exit 101' }, 'cargo build exited 101.'],
    ['the pages fail', { pages: 'exit 3' }, 'The build of the pages exited 3.'],
  ])('leaves the last one as it was when %s', async (_name, failing, reason) => {
    const checkout = await createCheckout();
    const good = await setUp({ checkout, contents: 'good' });
    expect(await good.buildApplication()).toMatchObject({ exitCode: 0 });

    const { exitCode, stderr } = await (await setUp({ checkout, contents: 'bad', ...failing })).buildApplication();
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain(reason);
    expect(await buildsOf(checkout)).toEqual(['app']);
    const engine = path.join(checkout, '.output-build/app/bin/ai-usage-engine');
    expect(await readFile(engine, 'utf8')).toBe('program ai-usage-engine good');
  });

  test('compiles nothing when the pages cannot be built, as during another build of them', async () => {
    const { buildApplication, cargoArguments } = await setUp({ checkout: await createCheckout(), pages: 'exit 3' });
    expect((await buildApplication()).stderr).toContain('The build of the pages exited 3.');
    await expect(cargoArguments()).rejects.toThrow('ENOENT');
  });

  test('leaves nothing of a build that is interrupted', async () => {
    const checkout = await createCheckout();
    const stopped = path.join(checkout, 'the-pages-have-begun');
    const { start } = await setUp({ checkout, pages: `touch '${stopped}'; exec sleep 5` });
    const child = start('tools/build-candidate.ts', '--application');
    const deadline = Date.now() + 5000;
    while (!(await Bun.file(stopped).exists()) && Date.now() < deadline) {
      await Bun.sleep(10);
    }
    expect(await buildsOf(checkout)).toHaveLength(1);

    child.kill('SIGINT');
    expect(await child.exited).toBe(130);
    expect(await buildsOf(checkout)).toEqual([]);
  });

  test('makes no more than the demo needs, in a place of its own', async () => {
    const checkout = await createCheckout();
    const { cargoArguments, run } = await setUp({ checkout });
    const command = "import { buildDemo } from './tools/build-candidate.ts'; await buildDemo(process.cwd());";
    expect(await run('--eval', command)).toMatchObject({ exitCode: 0 });

    expect(await buildsOf(checkout)).toEqual(['demo']);
    const demo = path.join(checkout, '.output-build/demo');
    expect((await readdir(demo)).sort()).toEqual(['bin', 'candidate.json', 'web-demo']);
    expect(await readdir(path.join(demo, 'bin'))).toEqual(['ai-usage-web']);
    expect(await cargoArguments()).not.toContain('ai-usage-engine');
  });
});
