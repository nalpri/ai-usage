import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hostToolEnvironment, requireCommand } from '../run-command';

let directory: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'decoy-'));
});
afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const server = createServer().listen({ host: '127.0.0.1', port: 0 }, () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address !== null ? address.port : 0));
    });
  });

/** What the decoy says of a command that finds the address of the engine in `address`, and Node's files in `fs`. */
const beside = async (program: string, timeoutMs = 10_000): Promise<Readonly<Record<string, unknown>>> => {
  const address = path.join(directory, 'engine', 'rendezvous.json');
  const command = [
    process.execPath,
    '-e',
    `const fs = require('node:fs'); const address = process.argv[1]; ${program}`,
  ];
  const decoy = [path.join(import.meta.dir, 'engine-decoy.ts'), '/product', String(await freePort())];
  const printed = await requireCommand(
    [process.execPath, ...decoy, path.join(directory, 'usage-store.sqlite'), String(timeoutMs), ...command, address],
    { cwd: directory, env: hostToolEnvironment({ HOME: directory }) },
    'replay.probe-failed',
  );
  if ((await readdir(directory)).includes('engine')) {
    throw new Error('The decoy left the address of its engine behind.');
  }
  return JSON.parse(printed) as Readonly<Record<string, unknown>>;
};

test('a command that only reads the address of an engine leaves it untouched', async () => {
  expect(await beside('process.stdout.write(String(JSON.parse(fs.readFileSync(address)).protocolVersion))')).toEqual({
    connections: 0,
    ending: 'exited',
    engineAddress: 'untouched',
    exitCode: 0,
    stderr: '',
    stdout: '5',
  });
});

test('whatever else a command does to the address of an engine is told', async () => {
  const same = 'const text = fs.readFileSync(address);';
  const faults = {
    [`${same} fs.writeFileSync(address, text);`]: 'replaced',
    [`${same} fs.writeFileSync(address + '.new', text); fs.renameSync(address + '.new', address);`]: 'replaced',
    "fs.appendFileSync(address, ' ');": 'replaced',
    'fs.chmodSync(address, 0o644);': 'replaced',
    'fs.rmSync(address);': 'removed',
    'fs.rmSync(address); fs.mkdirSync(address);': 'replaced',
    "fs.rmSync(require('node:path').dirname(address), { recursive: true });": 'removed',
    // Whoever may write in its directory can put another address there.
    "fs.chmodSync(require('node:path').dirname(address), 0o777);": 'directory-changed',
  };
  for (const [program, engineAddress] of Object.entries(faults)) {
    expect(await beside(program)).toMatchObject({ ending: 'exited', engineAddress, exitCode: 0 });
  }
});

test('a command that leaves a process holding its output has not ended', async () => {
  const leaving = `const { spawn } = require('node:child_process');
    spawn('sleep', ['2'], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] }).unref();
    fs.writeSync(1, 'said');`;
  expect(await beside(leaving, 500)).toMatchObject({ ending: 'timeout', exitCode: null, stdout: 'said' });
});

test('a command that never stops printing is stopped, as one is that runs without a decoy', async () => {
  const { ending, exitCode, stdout } = await beside("for (;;) fs.writeSync(1, 'x'.repeat(65536));");
  expect({ ending, exitCode }).toEqual({ ending: 'output-limit', exitCode: null });
  expect(String(stdout)).toHaveLength(4 * 1024 * 1024);
});
