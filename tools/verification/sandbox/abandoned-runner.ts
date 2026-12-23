/**
 * A runner that dies without closing its sandbox: `bun abandoned-runner.ts <bun> <product directory> <root>`.
 * It prints the host PIDs of the processes it leaves inside, then waits to be killed.
 */
import { openSandbox } from './sandbox';

const HOLD_MS = 60_000;

const [bun = '', directory = '', root = ''] = process.argv.slice(2);
const fixture = {
  files: {},
  id: 'abandoned',
  tools: { daemon: { kind: 'detach', megabytes: 1, port: 4173 }, hang: { kind: 'hang' } },
  version: 1,
};
const sandbox = await openSandbox({ fixture, root, tree: { bun, directory } });
await sandbox.run({ command: ['daemon'], timeoutMs: HOLD_MS });
sandbox.start({ command: ['hang'], timeoutMs: HOLD_MS });
while (sandbox.calls().length < 2) {
  await Bun.sleep(10);
}
process.stdout.write(`${JSON.stringify(sandbox.members())}\n`);
await Bun.sleep(HOLD_MS);
