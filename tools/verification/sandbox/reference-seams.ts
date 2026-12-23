/**
 * Two functions of the reference that no process, protocol or page exposes on its own, called directly:
 * `bun reference-seams.ts <product directory> <operation>` with the input as JSON on standard input.
 * Prints what the function returns, or `{ failure }` when it fails. Failing to reach it ends the program instead.
 * Another implementation needs an equivalent of each. The adapter that owns it says how it is reached.
 */
import path from 'node:path';

const [product = '', operation = ''] = process.argv.slice(2);
const load = (file: string): Promise<Record<string, unknown>> => import(path.join(product, file));
const input = JSON.parse(await Bun.stdin.text()) as Record<string, unknown>;

/** Each one loads what it calls, then answers how to call it. */
const operations: Record<string, () => Promise<() => unknown>> = {
  /** The only writer that takes the event key a replay is recognised by. */
  'import-quota': async () => {
    const [{ importProviderQuotaBatch }, { runPromise }] = (await Promise.all([
      load('packages/usage-store/src/testing.ts'),
      load('node_modules/effect/dist/Effect.js'),
    ])) as [Record<string, (batch: unknown) => unknown>, Record<string, (effect: unknown) => Promise<unknown>>];
    const importedAt = new Date(String(input.importedAt));
    return () => runPromise?.(importProviderQuotaBatch?.({ ...input, checkpointUpdates: [], importedAt }));
  },
  /** What the Quotas page draws from a history answer. */
  plot: async () => {
    const { buildPlot } = (await load('apps/web/src/lib/features/quotas/plot.ts')) as Record<
      string,
      (points: unknown, window: unknown, partial: unknown) => unknown
    >;
    return () => buildPlot?.(input.points, input.window, input.partial);
  },
};

const prepare = operations[operation];
if (prepare === undefined) {
  throw new Error(`Unknown seam ${JSON.stringify(operation)}.`);
}
const call = await prepare();
let outcome: unknown;
try {
  outcome = await call();
} catch (error) {
  outcome = { failure: String(error) };
}
process.stdout.write(`${JSON.stringify(outcome)}\n`);
