import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { RunningStep, Sandbox, StepRequest, StepResult } from '../sandbox/sandbox';
import { type Manifest, manifestChanges } from '../sandbox/world';
import type { ActionRecord } from './action';
import type { Places } from './adapter';
import { placeOf } from './files';

/** The files that changed and hold one of these values now, logs and caches included. */
const filesHolding = async (
  work: string,
  { after, before }: { readonly after: Manifest; readonly before: Manifest },
  values: readonly string[],
): Promise<string[]> => {
  const changed = manifestChanges(before, after)
    .map((change) => change.path)
    .filter((file) => after.get(file)?.startsWith('file ') === true);
  const holding: string[] = [];
  for (const file of changed) {
    const content = await readFile(path.join(work, file));
    if (values.some((value) => content.includes(value))) {
      holding.push(file);
    }
  }
  return holding;
};

/** The same sandbox, with all that any program says handed to `hear` before anything of it is set aside. */
export const overheard = <Listened extends Pick<Sandbox, 'run' | 'start'>>(
  sandbox: Listened,
  hear: (said: StepResult, asked: StepRequest) => void,
): Listened => {
  const listen = (request: StepRequest, result: StepResult): StepResult => {
    hear(result, request);
    return result;
  };
  return {
    ...sandbox,
    run: async (request: StepRequest): Promise<StepResult> => listen(request, await sandbox.run(request)),
    start: (request: StepRequest): RunningStep => {
      const running = sandbox.start(request);
      return { ...running, finished: running.finished.then((result) => listen(request, result)) };
    },
  };
};

/**
 * Listens to all that a program says for values nobody may be told, before anything of it is set aside as telemetry,
 * and then looks for them in what it wrote. It tells where one was repeated and never which: observations are published.
 */
export const listenFor = <Listened extends Pick<Sandbox, 'run' | 'start'>>(
  sandbox: Listened,
  values: readonly string[] = [],
) => {
  let isSaid = false;
  return {
    betrayed: async (
      work: string,
      states: { readonly after: Manifest; readonly before: Manifest },
      places: Places,
    ): Promise<Pick<ActionRecord, 'betrays'>> => {
      const files = values.length === 0 ? [] : await filesHolding(work, states, values);
      const betrays = [...(isSaid ? ['output'] : []), ...files.map((file) => placeOf(file, places))];
      return betrays.length === 0 ? {} : { betrays };
    },
    sandbox: overheard(sandbox, ({ stderr, stdout }) => {
      isSaid ||= values.some((value) => stderr.includes(value) || stdout.includes(value));
    }),
  };
};
