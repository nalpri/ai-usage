import { afterEach, describe, expect, test } from 'bun:test';
import { access, chmod, constants, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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

/** Answers as cargo does, one program per selected crate. `extra` is what every program contains. */
const fakeCargo = (directory: string, extra: string): string => `#!/usr/bin/env bash
set -eu
printf '%s\\n' "$*" > '${directory}/arguments'
echo '{"reason":"compiler-artifact","target":{"name":"serde"},"executable":null}'
for name in ai-usage ai-usage-engine ai-usage-mcp ai-usage-web ai-usage-seams; do
  crate="$name"
  if [ "$name" = ai-usage ]; then crate=ai-usage-cli; fi
  case " $* " in
    *" --package $crate "*)
      printf 'program %s ${extra}' "$name" > "${directory}/$name"
      chmod 755 "${directory}/$name"
      echo '{"reason":"compiler-artifact","target":{"name":"'"$name"'"},"executable":"${directory}/'"$name"'"}'
      ;;
  esac
done
`;

const setUp = async (extra = '') => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-candidate-'));
  temporaryDirectories.push(directory);
  const tools = path.join(directory, 'tools');
  await mkdir(tools);
  await writeFile(path.join(tools, 'cargo'), fakeCargo(tools, extra));
  await chmod(path.join(tools, 'cargo'), 0o755);
  const out = path.join(directory, 'candidate');
  const build = async (...options: readonly string[]) => {
    const child = Bun.spawn(['bun', 'tools/build-candidate.ts', '--out', out, ...options], {
      cwd: repositoryRoot,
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
    const { build, cargoArguments, manifest, out } = await setUp('AI_USAGE_VERIFICATION_CLOCK');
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
      const { build, directory } = await setUp(variable);
      const { exitCode, stderr } = await build();
      expect(exitCode).not.toBe(0);
      expect(stderr).toContain(`The production program ai-usage contains ${variable}.`);
      expect(await readdir(directory)).toEqual(['tools']);
    },
  );

  test('replaces an earlier candidate and nothing else', async () => {
    const { build, manifest, out } = await setUp();
    await mkdir(out);
    await writeFile(path.join(out, 'notes.txt'), 'kept');
    const refused = await build();
    expect(refused.exitCode).not.toBe(0);
    expect(refused.stderr).toContain('holds something other than a candidate');
    expect(await readdir(out)).toEqual(['notes.txt']);

    await rm(path.join(out, 'notes.txt'));
    expect(await build('--verification')).toMatchObject({ exitCode: 0 });
    expect(await build()).toMatchObject({ exitCode: 0 });
    expect(await manifest()).toMatchObject({ verification: false });
    expect((await readdir(out)).sort()).toEqual(['bin', 'candidate.json']);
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
