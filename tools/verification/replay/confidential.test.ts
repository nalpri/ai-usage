import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Sandbox, StepResult } from '../sandbox/sandbox';
import { captureManifest } from '../sandbox/world';
import { listenFor } from './confidential';

const PLACES = { enginePort: 1, home: '/work/home', logs: '/work/logs', product: '/product', webPort: 2 };
const TOLD = 'synthetic-private-value';
const REQUEST = { command: ['application'], timeoutMs: 1 };

/** Runs an application that ends well after saying this. */
const saying = (said: Partial<StepResult>): Pick<Sandbox, 'run' | 'start'> => {
  const result: StepResult = { durationMs: 0, ending: 'exited', exitCode: 0, stderr: '', stdout: '', ...said };
  return {
    run: () => Promise.resolve(result),
    start: () => ({
      finished: Promise.resolve(result),
      pid: () => Promise.resolve(1),
      signal: () => Promise.resolve(),
      startedAtMs: 0,
    }),
  };
};

describe('what nobody may be told', () => {
  let work: string;
  beforeEach(async () => {
    work = await mkdtemp(path.join(tmpdir(), 'confidential-'));
    await mkdir(path.join(work, 'logs'));
    await writeFile(path.join(work, 'source'), TOLD);
  });
  afterEach(() => rm(work, { force: true, recursive: true }));

  const betrayedBy = async (said: Partial<StepResult>, write: () => Promise<void> = () => Promise.resolve()) => {
    const before = await captureManifest(work);
    const { betrayed, sandbox } = listenFor(saying(said), [TOLD]);
    await sandbox.run(REQUEST);
    await sandbox.start(REQUEST).finished;
    await write();
    return await betrayed(work, { after: await captureManifest(work), before }, PLACES);
  };

  test('is heard in what a program says, telemetry included', async () => {
    const telemetry = `${JSON.stringify({ event: 'wide-event', value: TOLD })}\n`;
    expect(await betrayedBy({ stderr: telemetry })).toEqual({ betrays: ['output'] });
    expect(await betrayedBy({ stdout: `${TOLD}\n` })).toEqual({ betrays: ['output'] });
    expect(await betrayedBy({ stderr: 'The file cannot be used.' })).toEqual({});
  });

  test('is found in a log, and not in the file it was read from', async () => {
    const log = path.join(work, 'logs/today.ndjson');
    expect(await betrayedBy({}, () => writeFile(log, `{"read":"${TOLD}"}\n`))).toEqual({
      betrays: ['<logs>/today.ndjson'],
    });
    expect(await betrayedBy({}, () => writeFile(log, 'Something else.\n'))).toEqual({});
  });
});
