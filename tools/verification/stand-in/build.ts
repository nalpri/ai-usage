import { chmod, copyFile, mkdir, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { concurrently } from '../concurrently';
import { copyTree } from '../reference/web-build';
import { referenceAdapter } from '../replay/adapter';
import { withAlteration, withInterruption } from '../replay/alterations';
import { CANDIDATE_PROGRAMS } from '../replay/native-adapter';
import { hostToolEnvironment, runCommand } from '../run-command';
import { INNER } from '../sandbox/environment';
import type { ProductTree } from '../sandbox/namespace';
import { withApprovedBehaviours } from '../traceability/approved-behaviours';
import { productionPackages } from './packages';

const EXECUTABLE = 0o755;
/** Where the stand-in keeps the application it is made of. */
export const APPLICATION = 'application';
const APPLICATIONS = ['apps/cli', 'apps/mcp', 'apps/usage-engine', 'apps/web'];
const CONFIGURATION = 'packages/local-machine/src/machine-config.ts';
/** A port reads the configuration of an installation as data, and no module. What is there for editors is none of it. */
const READS_DATA = [
  {
    file: CONFIGURATION,
    from: "path.join(cwd, 'ai-usage.config.ts');",
    to: "path.join(cwd, 'ai-usage.config.json');",
  },
  {
    file: CONFIGURATION,
    from: 'exportedConfig: exported,',
    to: "exportedConfig: Object.fromEntries(Object.entries(exported as object).filter(([name]) => name !== '$schema')),",
  },
];
/** Where its programs find its own packages, which are links to `packages/` in the reference. */
export const RUN_PACKAGES = `${APPLICATION}/node_modules/@ai-usage`;
const PACKAGES_AT_ONCE = 8;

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

/** The reference as a production install without links, each of its own packages once in the source and once as one. */
const installApplication = async (reference: ProductTree, application: string): Promise<void> => {
  const from = await realpath(reference.directory);
  await mkdir(application);
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.isFile()) {
      await copyFile(path.join(from, entry.name), path.join(application, entry.name));
    }
  }
  await linkTree(path.join(from, 'apps'), path.join(application, 'apps'));
  await linkTree(path.join(from, 'packages'), path.join(application, 'packages'));
  let tree = await withApprovedBehaviours({ bun: reference.bun, directory: application });
  for (const alteration of READS_DATA) {
    tree = await withAlteration(tree, alteration);
  }
  for (const interruption of Object.values(referenceAdapter.interruptions)) {
    tree = await withInterruption(tree, interruption);
  }
  for (const [file, content] of Object.entries(tree.replacements ?? {})) {
    // Taken away first: the file itself is one with that of the reference.
    await rm(path.join(application, file));
    await writeFile(path.join(application, file), content);
  }
  const packages = [...(await productionPackages(from, APPLICATIONS))];
  await concurrently(packages, PACKAGES_AT_ONCE, async ([name, located]) => {
    const installed = path.join(application, 'node_modules', name);
    const below = path.relative(from, located);
    await mkdir(path.dirname(installed), { recursive: true });
    // Its own ones as they were just altered.
    await linkTree(below.startsWith('node_modules/') ? located : path.join(application, below), installed);
  });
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
  await installApplication(reference, path.join(directory, APPLICATION));
  const programs: Readonly<Record<string, string>> = {
    [CANDIDATE_PROGRAMS.commandLine]: launcher(`{here}/${APPLICATION}/apps/cli/src/main.ts`),
    [CANDIDATE_PROGRAMS.engine]: launcher(`{here}/${APPLICATION}/apps/usage-engine/src/main.ts`),
    [CANDIDATE_PROGRAMS.seams]: launcher(`${INNER.verifier}/reference-seams.ts`, `{here}/${APPLICATION}`),
    [CANDIDATE_PROGRAMS.tools]: launcher(`{here}/${APPLICATION}/apps/mcp/src/main.ts`),
    [CANDIDATE_PROGRAMS.web]: launcher('{here}/stand-in/web.ts'),
  };
  for (const [file, content] of Object.entries(programs)) {
    await writeFile(path.join(directory, file), content);
    await chmod(path.join(directory, file), EXECUTABLE);
  }
  for (const file of ['question.ts', 'web.ts']) {
    await copyFile(path.join(import.meta.dir, file), path.join(directory, 'stand-in', file));
  }
  await copyFile(path.join(import.meta.dir, 'plot.js'), path.join(directory, 'seams', 'plot.js'));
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
