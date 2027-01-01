import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Builds the Rust candidate of plan 163 into one self-contained directory:
 * `bun tools/build-candidate.ts --out <absolute directory> [--verification]`.
 *
 * `--verification` compiles the same sources with what the verification harness steers from outside, in a target
 * directory of its own. A production program that contains any of it fails the build.
 *
 * `web` holds the pages, as `apps/web` builds them for the Rust web server, and `web-demo` those that the same server
 * gives as a demo.
 *
 * The output directory must be new or empty. The build removes nothing but its own staging directory, when it fails.
 */

const PROGRAMS: ReadonlyMap<string, string> = new Map([
  ['ai-usage', 'ai-usage-cli'],
  ['ai-usage-engine', 'ai-usage-engine'],
  ['ai-usage-mcp', 'ai-usage-mcp'],
  ['ai-usage-web', 'ai-usage-web'],
]);
const SEAMS = 'ai-usage-seams';
/** The variables only a verification build reads. */
const VERIFICATION_VARIABLES = ['AI_USAGE_VERIFICATION_CLOCK', 'VERIFICATION_INTERRUPTION'] as const;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const outputOf = async (root: string, command: readonly string[], stderr: 'ignore' | 'inherit') => {
  const child = Bun.spawn([...command], { cwd: root, stderr, stdin: 'ignore', stdout: 'pipe' });
  const [exitCode, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  return { exitCode, output };
};

/** Where cargo put each program, as cargo says it: a configured target or directory moves them. */
const executablesIn = (messages: string): ReadonlyMap<string, string> => {
  const executables = new Map<string, string>();
  for (const line of messages.split('\n')) {
    if (line === '') {
      continue;
    }
    const message: unknown = JSON.parse(line);
    if (isRecord(message) && message.reason === 'compiler-artifact' && typeof message.executable === 'string') {
      const target = isRecord(message.target) ? message.target.name : undefined;
      executables.set(String(target), message.executable);
    }
  }
  return executables;
};

const compile = async (root: string, isVerification: boolean): Promise<ReadonlyMap<string, string>> => {
  const crates = [...PROGRAMS.values(), ...(isVerification ? [SEAMS] : [])];
  const { exitCode, output } = await outputOf(
    root,
    [
      ...['cargo', 'build', '--release', '--locked', '--bins'],
      ...['--message-format', 'json-render-diagnostics'],
      ...['--target-dir', path.join(root, 'target', ...(isVerification ? ['verification'] : []))],
      ...crates.flatMap((crate) => ['--package', crate]),
      ...(isVerification ? ['--features', `${SEAMS}/verification`] : []),
    ],
    'inherit',
  );
  if (exitCode !== 0) {
    throw new Error(`cargo build exited ${exitCode}.`);
  }
  const executables = executablesIn(output);
  const names = [...PROGRAMS.keys(), ...(isVerification ? [SEAMS] : [])];
  return new Map(
    names.map((name) => {
      const executable = executables.get(name);
      if (executable === undefined) {
        throw new Error(`cargo built no program ${name}.`);
      }
      return [name, executable];
    }),
  );
};

/** By the scripts of `apps/web`, which know what its build needs. They need the dependencies of the repository. */
const buildPages = async (root: string, out: string, ...options: readonly string[]): Promise<void> => {
  const command = ['bun', '--no-env-file', 'run', '--cwd', 'apps/web', 'build:static', ...options, '--out', out];
  const child = Bun.spawn(command, { cwd: root, stderr: 'inherit', stdin: 'ignore', stdout: 'ignore' });
  const exitCode = await child.exited;
  if (exitCode !== 0) {
    throw new Error(`The build of the pages exited ${exitCode}.`);
  }
};

const refuseVerificationIn = async (name: string, file: string): Promise<void> => {
  const program = await readFile(file);
  for (const variable of VERIFICATION_VARIABLES) {
    if (program.includes(variable)) {
      throw new Error(`The production program ${name} contains ${variable}.`);
    }
  }
};

/**
 * The drawing of the Quotas chart stays in TypeScript: the same function the page calls, reached from a process.
 * Returns the files of the repository it is made of.
 */
export const bundlePlot = async (root: string, outdir: string): Promise<readonly string[]> => {
  const entry = path.join(root, 'plot.ts');
  const plot = path.join(root, 'apps/web/src/lib/features/quotas/plot.ts');
  const result = await Bun.build({
    entrypoints: [entry],
    files: {
      [entry]: `import { buildPlot } from ${JSON.stringify(plot)};
const input = JSON.parse(await Bun.stdin.text());
let outcome;
try {
  outcome = buildPlot(input.points, input.window, input.partial);
} catch (error) {
  outcome = { failure: String(error) };
}
process.stdout.write(JSON.stringify(outcome) + '\\n');
`,
    },
    metafile: true,
    outdir,
    target: 'bun',
  });
  if (!(result.success && result.metafile)) {
    throw new AggregateError(result.logs, 'The Quotas chart could not be bundled.');
  }
  return Object.keys(result.metafile.inputs)
    .map((file) => path.resolve(file))
    .filter((file) => file !== entry)
    .map((file) => path.relative(root, file));
};

/** The commit the checkout is exactly, or null when it is not one. The staging directory is no difference. */
const checkedOutCommit = async (root: string, staging?: string): Promise<string | null> => {
  const relative = staging === undefined ? '' : path.relative(root, staging);
  const isInside = relative !== '' && !relative.startsWith('..');
  const exclusions = isInside ? [`:(top,exclude,literal)${relative}`] : [];
  const [head, status] = await Promise.all([
    outputOf(root, ['git', 'rev-parse', 'HEAD'], 'ignore'),
    outputOf(root, ['git', 'status', '--porcelain', '--untracked-files=all', '--', '.', ...exclusions], 'ignore'),
  ]);
  const isExact = head.exitCode === 0 && status.exitCode === 0 && status.output === '';
  return isExact ? head.output.trim() : null;
};

const isNewOrEmpty = async (directory: string): Promise<boolean> => {
  try {
    return (await lstat(directory)).isDirectory() && (await readdir(directory)).length === 0;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return true;
    }
    throw error;
  }
};

export const buildCandidate = async (
  root: string,
  { isVerification, out }: { readonly isVerification: boolean; readonly out: string },
): Promise<void> => {
  if (!(await isNewOrEmpty(out))) {
    throw new Error(`${out} is not an empty directory. Name a new one.`);
  }
  const commitBefore = await checkedOutCommit(root);
  const executables = await compile(root, isVerification);
  await mkdir(path.dirname(out), { recursive: true });
  const staging = await mkdtemp(`${out}.partial-`);
  try {
    await chmod(staging, 0o755);
    await mkdir(path.join(staging, 'bin'));
    for (const [name, executable] of executables) {
      const staged = path.join(staging, 'bin', name);
      await copyFile(executable, staged);
      // The copy, not the original: another build may replace that one at any time.
      if (!isVerification) {
        await refuseVerificationIn(name, staged);
      }
    }
    await buildPages(root, path.join(staging, 'web'));
    await buildPages(root, path.join(staging, 'web-demo'), '--demo');
    if (isVerification) {
      await bundlePlot(root, path.join(staging, 'seams'));
    }
    const commitAfter = await checkedOutCommit(root, staging);
    const manifest = {
      version: 1,
      commit: commitBefore === commitAfter ? commitBefore : null,
      profile: 'release',
      verification: isVerification,
      binaries: [...executables.keys()],
    };
    await writeFile(path.join(staging, 'candidate.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    // Fails when something else has come to be there.
    await rename(staging, out);
  } catch (error) {
    await rm(staging, { force: true, recursive: true });
    throw error;
  }
};

export const parseCandidateArguments = (
  args: readonly string[],
): { readonly isVerification: boolean; readonly out: string } => {
  const usage = 'Usage: bun tools/build-candidate.ts --out <absolute directory> [--verification]';
  let out: string | undefined;
  let isVerification = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--verification' && !isVerification) {
      isVerification = true;
    } else if (args[index] === '--out' && out === undefined) {
      index++;
      out = args[index];
    } else {
      throw new Error(usage);
    }
  }
  if (out === undefined || !path.isAbsolute(out)) {
    throw new Error(usage);
  }
  return { isVerification, out: path.resolve(out) };
};

if (import.meta.main) {
  const request = parseCandidateArguments(process.argv.slice(2));
  await buildCandidate(path.resolve(import.meta.dir, '..'), request);
  console.log(request.out);
}
