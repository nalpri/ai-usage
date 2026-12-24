/**
 * Drives an engine with the TypeScript client, for `tests/live.rs`, and prints what the client understood as one line of
 * JSON. The arguments are the rendezvous file and the target of the engine.
 */
import { createUsageEngineControlClient } from '../../../../packages/usage-engine-control/src/client';
import { executeUsageEngineCommandToCompletion } from '../../../../packages/usage-engine-control/src/completion';
import {
  assertUsageEngineRendezvousTarget,
  loadUsageEngineRendezvous,
  parseUsageEngineTargetId,
} from '../../../../packages/usage-engine-control/src/rendezvous';

const [rendezvousPath, target] = process.argv.slice(2);
const client = createUsageEngineControlClient({
  resolveRendezvous: async () => {
    const rendezvous = await loadUsageEngineRendezvous(rendezvousPath);
    assertUsageEngineRendezvousTarget(rendezvous, parseUsageEngineTargetId(target));
    return rendezvous;
  },
});

const status = await client.getStatus();
const completion = await executeUsageEngineCommandToCompletion(
  client,
  { command: 'set-machine-label', label: 'Desk é😀' },
  { commandId: 'command-1', expectedStoreSchemaVersion: 1 },
);
const cancellation = await client.cancelCommand('command-1');
const rejected = await client.execute({ command: 'publish' }, { commandId: 'command-2' });
const failure = await client.getStatus().catch((error) => ({ code: error.code, name: error.name }));
process.stdout.write(`${JSON.stringify({ cancellation, completion, failure, rejected, status })}\n`);
