/**
 * Drives the engine with the TypeScript client, for `tests/live.rs`, and prints what the client understood as one line of
 * JSON. The arguments are the rendezvous file and the target of the engine.
 */
import { createUsageEngineControlClient } from '@ai-usage/usage-engine-control/client';
import { executeUsageEngineCommandToCompletion } from '@ai-usage/usage-engine-control/completion';
import {
  assertUsageEngineRendezvousTarget,
  loadUsageEngineRendezvous,
  parseUsageEngineTargetId,
} from '@ai-usage/usage-engine-control/node';

const [rendezvousPath, target] = process.argv.slice(2);
const client = createUsageEngineControlClient({
  resolveRendezvous: async () => {
    const rendezvous = await loadUsageEngineRendezvous(rendezvousPath);
    assertUsageEngineRendezvousTarget(rendezvous, parseUsageEngineTargetId(target));
    return rendezvous;
  },
});
const complete = async (command, commandId) =>
  await executeUsageEngineCommandToCompletion(client, command, { commandId, expectedStoreSchemaVersion: 5 });

const status = await client.getStatus();
const ran = await complete({ command: 'run-source', sourceId: 'codex.usage-limits' }, 'command-1');
const published = await complete({ command: 'publish' }, 'command-4');
/** Its client is not on the machine. */
const missing = { command: 'run-source', sourceId: 'claude.usage-limits' };
const refused = await complete(missing, 'command-2').catch(({ code, name }) => ({ code, name }));
const again = await client.execute(missing, { commandId: 'command-2' });
const reused = await client.execute({ command: 'detect-all' }, { commandId: 'command-2' });
const late = await client.cancelCommand('command-1');
const early = await client.cancelCommand('command-3');
process.stdout.write(`${JSON.stringify({ again, early, late, published, ran, refused, reused, status })}\n`);
