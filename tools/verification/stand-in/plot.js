/** The drawing of the Quotas chart, as the reference computes it, for the stand-in of a candidate. */
import path from 'node:path';

const { buildPlot } = await import(
  path.join(import.meta.dir, '..', 'application/apps/web/src/lib/features/quotas/plot.ts')
);
const { partial, points, window } = JSON.parse(await Bun.stdin.text());
process.stdout.write(`${JSON.stringify(buildPlot(points, window, partial))}\n`);
