import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

/**
 * Builds the Rust candidate of plan 163 into one self-contained directory:
 * `bun tools/build-candidate.ts --out <absolute directory> [--verification]`.
 *
 * `--verification` compiles the same sources with what the verification harness steers from outside, in a target
 * directory of its own. A production program that contains any of it fails the build.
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
const MANIFEST = 'candidate.json';
const PLOT = 'seams/plot.js';
const COMMIT = /^[0-9a-f]{40}$/;

interface CandidateManifest {
  readonly binaries: readonly string[];
  /** The commit the sources were, or null when they were not exactly one. */
  readonly commit: string | null;
  readonly profile: 'release';
  readonly verification: boolean;
  readonly version: 1;
}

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

/** The commit the checkout is exactly, or null when it is not one. What the build writes itself is no difference. */
const checkedOutCommit = async (root: string, written: readonly string[]): Promise<string | null> => {
  const exclusions = written
    .map((file) => path.relative(root, file))
    .filter((file) => file !== '' && !file.startsWith('..'))
    .map((file) => `:(top,exclude,literal)${file}`);
  const [head, status] = await Promise.all([
    outputOf(root, ['git', 'rev-parse', 'HEAD'], 'ignore'),
    outputOf(root, ['git', 'status', '--porcelain', '--untracked-files=all', '--', '.', ...exclusions], 'ignore'),
  ]);
  const isExact = head.exitCode === 0 && status.exitCode === 0 && status.output === '';
  return isExact ? head.output.trim() : null;
};

const isManifest = (value: unknown): value is CandidateManifest =>
  isRecord(value) &&
  value.version === 1 &&
  (value.commit === null || (typeof value.commit === 'string' && COMMIT.test(value.commit))) &&
  value.profile === 'release' &&
  typeof value.verification === 'boolean' &&
  Array.isArray(value.binaries) &&
  value.binaries.every((name) => PROGRAMS.has(name) || name === SEAMS);

/** Every file of the candidate this manifest describes, from its root. */
const filesOf = ({ binaries, verification }: CandidateManifest): readonly string[] => [
  MANIFEST,
  ...binaries.map((name) => `bin/${name}`),
  ...(verification ? [PLOT] : []),
];

const parseManifest = (text: string): CandidateManifest | undefined => {
  try {
    const manifest: unknown = JSON.parse(text);
    return isManifest(manifest) ? manifest : undefined;
  } catch {
    // Not JSON: somebody else's file of that name.
  }
};

/** The files of the candidate in `directory`, none when it is empty. Refuses a directory that holds anything else. */
const candidateFilesIn = async (directory: string): Promise<readonly string[]> => {
  const refusal = new Error(`${directory} holds something other than a candidate.`);
  if (!(await lstat(directory)).isDirectory()) {
    throw refusal;
  }
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  if (entries.length === 0) {
    return [];
  }
  const manifestFile = entries.find(
    (entry) => entry.isFile() && path.join(entry.parentPath, entry.name) === path.join(directory, MANIFEST),
  );
  const manifest =
    manifestFile === undefined ? undefined : parseManifest(await readFile(path.join(directory, MANIFEST), 'utf8'));
  if (manifest === undefined) {
    throw refusal;
  }
  const files = filesOf(manifest);
  const directories = new Set(files.map((file) => path.dirname(file)));
  for (const entry of entries) {
    const name = path.relative(directory, path.join(entry.parentPath, entry.name));
    const isOwned = entry.isDirectory() ? directories.has(name) : entry.isFile() && files.includes(name);
    if (!isOwned) {
      throw refusal;
    }
  }
  return files;
};

const exists = async (file: string): Promise<boolean> => {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
};

/** Removes these files and the directories they leave empty. A directory that holds anything else fails, and stays. */
const removeOwned = async (directory: string, files: readonly string[]): Promise<void> => {
  for (const file of files) {
    await unlink(path.join(directory, file));
  }
  const parents = new Set(files.map((file) => path.dirname(file)).filter((parent) => parent !== '.'));
  for (const parent of parents) {
    await rmdir(path.join(directory, parent));
  }
  await rmdir(directory);
};

/** Puts `staging` at `out`. An earlier candidate steps aside first, so that nothing found there late is lost. */
const publish = async (staging: string, out: string): Promise<void> => {
  const earlier = (await exists(out)) ? await candidateFilesIn(out) : [];
  if (earlier.length === 0) {
    // Over an empty directory too. One that is not empty any more makes this fail.
    await rename(staging, out);
    return;
  }
  const aside = await mkdtemp(`${out}.previous-`);
  await rename(out, aside);
  await rename(staging, out);
  await removeOwned(aside, earlier);
};

export const buildCandidate = async (
  root: string,
  { isVerification, out }: { readonly isVerification: boolean; readonly out: string },
): Promise<void> => {
  if (await exists(out)) {
    await candidateFilesIn(out);
  }
  const commitBefore = await checkedOutCommit(root, [out]);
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
    if (isVerification) {
      await bundlePlot(root, path.join(staging, path.dirname(PLOT)));
    }
    const commitAfter = await checkedOutCommit(root, [out, staging]);
    const manifest: CandidateManifest = {
      version: 1,
      commit: commitBefore === commitAfter ? commitBefore : null,
      profile: 'release',
      verification: isVerification,
      binaries: [...executables.keys()],
    };
    await writeFile(path.join(staging, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
    await publish(staging, out);
  } finally {
    await rm(staging, { force: true, recursive: true });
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
