/**
 * A runner that dies without closing its sandbox: `bun abandoned-runner.ts <bun> <product directory> <root>`.
 * It prints the host PIDs of the processes it leaves inside, then waits to be killed.
 */
import { openSandbox } from './sandbox';

const HOLD_MS = 60_000;
const START_TIMEOUT_MS = 10_000;

const [bun = '', directory = '', root = ''] = process.argv.slice(2);
const fixture = {
  files: {},
  id: 'abandoned',
  tools: { daemon: { kind: 'detach', megabytes: 1, port: 4173 }, hang: { kind: 'hang' } },
  version: 1,
};
const sandbox = await openSandbox({ fixture, root, tree: { bun, directory } });
const { ending, exitCode } = await sandbox.run({ command: ['daemon'], timeoutMs: START_TIMEOUT_MS });
sandbox.start({ command: ['hang'], timeoutMs: HOLD_MS });
const deadline = performance.now() + START_TIMEOUT_MS;
while (sandbox.calls().length < 2) {
  if (ending !== 'exited' || exitCode !== 0 || performance.now() > deadline) {
    throw new Error('The processes to abandon did not start.');
  }
  await Bun.sleep(10);
}
process.stdout.write(`${JSON.stringify(sandbox.members())}\n`);
await Bun.sleep(HOLD_MS);
