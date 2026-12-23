import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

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

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const scopeScript = async (): Promise<string> => {
  const workflow: unknown = Bun.YAML.parse(
    await readFile(path.join(repositoryRoot, '.github/workflows/pr-checks.yml'), 'utf8'),
  );
  const jobs = isRecord(workflow) ? workflow.jobs : undefined;
  const changes = isRecord(jobs) ? jobs.changes : undefined;
  const steps = isRecord(changes) && Array.isArray(changes.steps) ? (changes.steps as unknown[]) : [];
  const scope = steps.find((step) => isRecord(step) && step.id === 'scope');
  if (!(isRecord(scope) && typeof scope.run === 'string')) {
    throw new Error('The Change Scope job has no scope step.');
  }
  return scope.run.replace(EVENT_NAME_EXPRESSION, 'pull_request');
};

const run = async (command: readonly string[], cwd: string, env: Record<string, string> = {}): Promise<void> => {
  const child = Bun.spawn([...command], {
    cwd,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', ...env },
    stderr: 'pipe',
    stdout: 'ignore',
  });
  const [exitCode, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  if (exitCode !== 0) {
    throw new Error(`${command.slice(0, 2).join(' ')} exited ${exitCode}: ${stderr}`);
  }
};

const git = (repository: string, ...args: string[]): Promise<void> =>
  run(['git', '-c', 'user.name=Scope', '-c', 'user.email=scope@example.invalid', ...args], repository);

const commitFiles = async (repository: string, files: readonly string[], message: string): Promise<void> => {
  for (const file of files) {
    await mkdir(path.dirname(path.join(repository, file)), { recursive: true });
    await writeFile(path.join(repository, file), `${message}\n`);
  }
  await git(repository, 'add', '--', ...files);
  await git(repository, 'commit', '--quiet', '--no-gpg-sign', '-m', message);
};

const scopeOf = async (changedFiles: readonly string[]): Promise<Record<string, string>> => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-change-scope-'));
  temporaryDirectories.push(root);
  const repository = path.join(root, 'repository');
  await mkdir(repository);
  await git(repository, 'init', '--quiet');
  await commitFiles(repository, ['base.txt'], 'base');
  await commitFiles(repository, changedFiles, 'change');
  const output = path.join(root, 'github-output');
  await writeFile(output, '');
  // GitHub's default `run` shell.
  await run(['bash', '--noprofile', '--norc', '-eo', 'pipefail', '-c', await scopeScript()], repository, {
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

describe('PR Checks change scope', () => {
  test.each([
    ['documentation only', ['README.md', 'docs/guide.md', 'plans/999-example.md'], 'false', 'false', 'none'],
    ['agent notes and instructions', ['.claude/CLAUDE.md', '.agent-memory/note.md'], 'false', 'false', 'none'],
    // A tools test runs the hook command this file declares.
    ['the Claude Code hook configuration', ['.claude/settings.json'], 'true', 'false', 'none'],
    ['CLI code', ['apps/cli/src/main.ts'], 'true', 'false', 'none'],
    ['workspace code', ['packages/usage-store/src/backup.ts'], 'true', 'true', 'none'],
    ['the verification harness', ['tools/verification/checks.ts'], 'true', 'false', 'complete'],
    ['a text of the verification harness', ['tools/verification/notes.md'], 'true', 'false', 'complete'],
    ['a name that Git would quote', ['tools/verification/né "x".json'], 'true', 'false', 'complete'],
    ['the toolchain', ['bun.lock'], 'true', 'true', 'fast'],
    ['the harness and its toolchain', ['bun.lock', 'tools/verification/checks.ts'], 'true', 'true', 'complete'],
  ] as const)('%s', async (_name, files, code, browser, verification) => {
    expect(await scopeOf(files)).toEqual({ browser, code, verification });
  });
});
