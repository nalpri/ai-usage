import { chmod, copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { copyTree } from '../reference/web-build';
import { referenceAdapter } from '../replay/adapter';
import { withInterruption } from '../replay/alterations';
import { CANDIDATE_PROGRAMS } from '../replay/native-adapter';
import { hostToolEnvironment, runCommand } from '../run-command';
import { INNER } from '../sandbox/environment';
import type { ProductTree } from '../sandbox/namespace';
import { withApprovedBehaviours } from '../traceability/approved-behaviours';

const EXECUTABLE = 0o755;
/** Where the stand-in keeps the application it is made of. */
export const APPLICATION = 'application';

/** A program that turns into another one, with the arguments it was given: its number, its end and its signals are one. */
const launcher = (program: string, ...first: readonly string[]): string => `#!${INNER.bun} --no-env-file
const here = require('node:path').join(import.meta.dir, '..');
const program = ${JSON.stringify([program, ...first])}.map((part) => part.replace('{here}', here));
process.execve(process.execPath, ['bun', '--no-env-file', ...program, ...process.argv.slice(2)], process.env);
`;

/** The files of the reference, shared with it where the disk allows that. None of them is ever written to. */
const linkTree = async (from: string, to: string): Promise<void> => {
  const { exitCode } = await runCommand(['cp', '-al', from, to], {
    cwd: path.dirname(to),
    env: hostToolEnvironment(),
  });
  if (exitCode !== 0) {
    await rm(to, { force: true, recursive: true });
    await copyTree(from, to);
  }
};

/**
 * A candidate that is right by construction: the application of the reference, with every decision made in it, behind
 * the programs, the transport and the interruption points that a port is built with. What the harness finds wrong with
 * it is wrong with the harness.
 */
export const buildStandIn = async (reference: ProductTree, directory: string): Promise<void> => {
  await mkdir(path.join(directory, 'bin'), { recursive: true });
  await mkdir(path.join(directory, 'seams'));
  await mkdir(path.join(directory, 'stand-in'));
  const application = path.join(directory, APPLICATION);
  await linkTree(reference.directory, application);
  let tree = await withApprovedBehaviours({ bun: reference.bun, directory: application });
  for (const interruption of Object.values(referenceAdapter.interruptions)) {
    tree = await withInterruption(tree, interruption);
  }
  for (const [file, content] of Object.entries(tree.replacements ?? {})) {
    // Taken away first: the file itself is one with that of the reference.
    await rm(path.join(application, file));
    await writeFile(path.join(application, file), content);
  }
  const programs: Readonly<Record<string, string>> = {
    [CANDIDATE_PROGRAMS.commandLine]: launcher(`{here}/${APPLICATION}/apps/cli/src/main.ts`),
    [CANDIDATE_PROGRAMS.engine]: launcher(`{here}/${APPLICATION}/apps/usage-engine/src/main.ts`),
    [CANDIDATE_PROGRAMS.seams]: launcher(`${INNER.verifier}/reference-seams.ts`, `{here}/${APPLICATION}`),
    [CANDIDATE_PROGRAMS.web]: launcher('{here}/stand-in/web.ts'),
  };
  for (const [file, content] of Object.entries(programs)) {
    await writeFile(path.join(directory, file), content);
    await chmod(path.join(directory, file), EXECUTABLE);
  }
  await copyFile(path.join(import.meta.dir, 'web.ts'), path.join(directory, 'stand-in', 'web.ts'));
  await copyFile(path.join(import.meta.dir, 'plot.js'), path.join(directory, 'seams', 'plot.js'));
  // An installation is configured by the file beside its programs.
  await copyFile(path.join(reference.directory, 'ai-usage.config.ts'), path.join(directory, 'ai-usage.config.ts'));
  await writeFile(
    path.join(directory, 'candidate.json'),
    `${JSON.stringify({
      binaries: Object.values(CANDIDATE_PROGRAMS).map((file) => path.basename(file)),
      commit: null,
      profile: 'release',
      verification: true,
      version: 1,
    })}\n`,
  );
};
