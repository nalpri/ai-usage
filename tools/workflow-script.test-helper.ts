import { readFile } from 'node:fs/promises';
import path from 'node:path';

const repositoryRoot = path.resolve(import.meta.dir, '..');

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** A job of the PR workflow as it is written there. */
export const workflowJob = async (job: string): Promise<Readonly<Record<string, unknown>>> => {
  const workflow: unknown = Bun.YAML.parse(
    await readFile(path.join(repositoryRoot, '.github/workflows/pr-checks.yml'), 'utf8'),
  );
  const jobs = isRecord(workflow) ? workflow.jobs : undefined;
  const definition = isRecord(jobs) ? jobs[job] : undefined;
  if (!isRecord(definition)) {
    throw new Error(`The PR workflow has no job ${job}.`);
  }
  return definition;
};

/** The script of a step of the PR workflow, so that a test runs what GitHub runs. */
export const workflowScript = async (job: string, stepId: string): Promise<string> => {
  const { steps } = await workflowJob(job);
  const step = Array.isArray(steps)
    ? (steps as unknown[]).find((candidate) => isRecord(candidate) && candidate.id === stepId)
    : undefined;
  if (!(isRecord(step) && typeof step.run === 'string')) {
    throw new Error(`The job ${job} has no script in a step ${stepId}.`);
  }
  return step.run;
};

/** How GitHub runs a `run` step that names no shell: without `pipefail`, which only `shell: bash` adds. */
export const workflowShell = (script: string): readonly string[] => ['bash', '-e', '-c', script];
