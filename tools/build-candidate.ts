import { renameSync, rmSync } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

/**
 * Builds the application into one self-contained directory, which runs wherever it is copied to:
 *
 * - `bun tools/build-candidate.ts --application`, which is `bun run build`, into the place where the commands of this
 *   checkout start it. What was there is replaced as a whole, and only once the new one is complete. It stays beside it
 *   until the next build, for the programs that still run from it.
 * - `bun tools/build-candidate.ts --out <absolute directory> [--verification]`, into a directory that is new or empty.
 *
 * `--verification` compiles the same sources with what the verification harness steers from outside, in a target
 * directory of its own. A production program that contains any of it fails the build.
 *
 * `web` holds the pages, as `apps/web` builds them for the Rust web server, and `web-demo` those that the same server
 * gives as a demo.
 *
 * A build that fails, or is interrupted, removes nothing but its own staging directory.
 */

/** What the builds of a checkout are in. Git ignores it. */
const BUILDS = '.output-build';

/** The place of `bun run build`, and of whatever starts what it built. */
export const applicationDirectory = (root: string): string => path.join(root, BUILDS, 'app');
/** The place of what `bun run demo` needs: one program and its pages. */
export const demoDirectory = (root: string): string => path.join(root, BUILDS, 'demo');

const PROGRAMS: ReadonlyMap<string, string> = new Map([
  ['ai-usage', 'ai-usage-cli'],
  ['ai-usage-engine', 'ai-usage-engine'],
  ['ai-usage-mcp', 'ai-usage-mcp'],
  ['ai-usage-web', 'ai-usage-web'],
]);
const SEAMS = 'ai-usage-seams';
/** The pages by the directory that they are in, each with the options of its build. */
const PAGES: ReadonlyMap<string, readonly string[]> = new Map([
  ['web', []],
  ['web-demo', ['--demo']],
]);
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

/** Builds these programs, and says where each one is. */
export const buildPrograms = async (
  root: string,
  names: readonly string[],
  options: readonly string[],
): Promise<ReadonlyMap<string, string>> => {
  const { exitCode, output } = await outputOf(
    root,
    [
      ...['cargo', 'build', ...options, '--bins'],
      ...['--message-format', 'json-render-diagnostics'],
      ...names.flatMap((name) => ['--package', PROGRAMS.get(name) ?? name]),
    ],
    'inherit',
  );
  if (exitCode !== 0) {
    throw new Error(`cargo build exited ${exitCode}.`);
  }
  const executables = executablesIn(output);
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

interface Contents {
  readonly isVerification: boolean;
  readonly pages: ReadonlyMap<string, readonly string[]>;
  readonly programs: readonly string[];
}

/** Stages a whole build beside `out`, and has `publish` put it there. */
const build = async (
  root: string,
  out: string,
  { isVerification, pages, programs }: Contents,
  publish: (staging: string, out: string) => Promise<void>,
): Promise<void> => {
  await mkdir(path.dirname(out), { recursive: true });
  const staging = await mkdtemp(`${out}.partial-`);
  const interrupted = (signal: NodeJS.Signals): never => {
    rmSync(staging, { force: true, recursive: true });
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  process.once('SIGINT', interrupted).once('SIGTERM', interrupted);
  try {
    await chmod(staging, 0o755);
    const commitBefore = await checkedOutCommit(root, staging);
    // First, since two builds cannot make the pages at once: the second one says so before it compiles anything.
    for (const [directory, options] of pages) {
      await buildPages(root, path.join(staging, directory), ...options);
    }
    const executables = await buildPrograms(root, programs, [
      ...['--release', '--locked'],
      ...['--target-dir', path.join(root, 'target', ...(isVerification ? ['verification'] : []))],
      ...(isVerification ? ['--features', `${SEAMS}/verification`] : []),
    ]);
    await mkdir(path.join(staging, 'bin'));
    for (const [name, executable] of executables) {
      const staged = path.join(staging, 'bin', name);
      await copyFile(executable, staged);
      // The copy, not the original: another build may replace that one at any time.
      if (!isVerification) {
        await refuseVerificationIn(name, staged);
      }
    }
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
    await publish(staging, out);
  } catch (error) {
    await rm(staging, { force: true, recursive: true });
    throw error;
  } finally {
    process.off('SIGINT', interrupted).off('SIGTERM', interrupted);
  }
};

export const buildCandidate = async (
  root: string,
  { isVerification, out }: { readonly isVerification: boolean; readonly out: string },
): Promise<void> => {
  if (!(await isNewOrEmpty(out))) {
    throw new Error(`${out} is not an empty directory. Name a new one.`);
  }
  const programs = [...PROGRAMS.keys(), ...(isVerification ? [SEAMS] : [])];
  // Fails when something else has come to be there.
  await build(root, out, { isVerification, pages: PAGES, programs }, rename);
};

/**
 * Puts a complete build in the place of the last one. That one stays beside it until the next build: an engine that still
 * runs from it starts its own program again for what it launches.
 */
const replace = async (staging: string, out: string): Promise<void> => {
  const previous = `${out}.previous`;
  await rm(previous, { force: true, recursive: true });
  const hasLast = (await lstat(out).catch(() => undefined)) !== undefined;
  // Not one after the other with a wait between them, in which an interruption would leave no build at all.
  if (hasLast) {
    renameSync(out, previous);
  }
  renameSync(staging, out);
};

/** The four programs and the pages, for the commands of this checkout. Answers where they are. */
export const buildApplication = async (root: string): Promise<string> => {
  const out = applicationDirectory(root);
  await build(root, out, { isVerification: false, pages: PAGES, programs: [...PROGRAMS.keys()] }, replace);
  return out;
};

/** The web server and the pages of the demo alone. Answers where they are. */
export const buildDemo = async (root: string): Promise<string> => {
  const out = demoDirectory(root);
  const pages = new Map([...PAGES].filter(([directory]) => directory === 'web-demo'));
  await build(root, out, { isVerification: false, pages, programs: ['ai-usage-web'] }, replace);
  return out;
};

export const parseCandidateArguments = (
  args: readonly string[],
): { readonly isVerification: boolean; readonly out: string } => {
  const usage = 'Usage: bun tools/build-candidate.ts --application, or --out <absolute directory> [--verification]';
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
  const root = path.resolve(import.meta.dir, '..');
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--application') {
    console.log(await buildApplication(root));
  } else {
    const request = parseCandidateArguments(args);
    await buildCandidate(root, request);
    console.log(request.out);
  }
}
