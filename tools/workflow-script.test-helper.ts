import { readFile } from 'node:fs/promises';
import path from 'node:path';

const repositoryRoot = path.resolve(import.meta.dir, '..');

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** The script of a step of the PR workflow, so that a test runs what GitHub runs. */
export const workflowScript = async (job: string, stepId: string): Promise<string> => {
  const workflow: unknown = Bun.YAML.parse(
    await readFile(path.join(repositoryRoot, '.github/workflows/pr-checks.yml'), 'utf8'),
  );
  const jobs = isRecord(workflow) ? workflow.jobs : undefined;
  const definition = isRecord(jobs) ? jobs[job] : undefined;
  const steps = isRecord(definition) && Array.isArray(definition.steps) ? (definition.steps as unknown[]) : [];
  const step = steps.find((candidate) => isRecord(candidate) && candidate.id === stepId);
  if (!(isRecord(step) && typeof step.run === 'string')) {
    throw new Error(`The job ${job} has no script in a step ${stepId}.`);
  }
  return step.run;
};

/** How GitHub runs a `run` step that names no shell: without `pipefail`, which only `shell: bash` adds. */
export const workflowShell = (script: string): readonly string[] => ['bash', '-e', '-c', script];
