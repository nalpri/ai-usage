import { setUsageStoreConnectionsForTesting } from '@ai-usage/usage-store/testing';
import { Effect } from 'effect';

const dbPath = process.env.AI_USAGE_DATABASE_PATH;
if (!dbPath) {
  throw new Error('Expected an isolated CLI test database path');
}

// Deliver Ctrl-C once the CLI is waiting on the reader, before it can return a result.
setUsageStoreConnectionsForTesting(dbPath, {
  withUsageStoreReader: () =>
    Effect.gen(function* () {
      process.kill(process.pid, 'SIGINT');
      return yield* Effect.never;
    }),
});
