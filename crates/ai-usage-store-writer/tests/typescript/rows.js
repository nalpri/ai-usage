/**
 * What the TypeScript store does with the rows of collectors, for `../rows.rs` and `../rows_typescript.rs`:
 *
 * - `bun rows.js golden` writes `../golden/rows.jsonl`: a few sequences of operations on an empty store, with the answer
 *   to each and the digest of each table after it.
 * - `bun rows.js compare <directory> <seed> <sequences>` makes stores with such operations, gives a copy of each to its
 *   reader, and goes on with its own. It waits for a line after each operation, so both stores can be compared.
 * - `bun rows.js publish <directory> <instant> <store>...` publishes a report from each store.
 *
 * It needs the dependencies of the application. Its data is synthetic, and it writes in no other place.
 */
import { answerTo, compare, load, nextOf, say, writeGolden } from './steps.js';

const CHOICES = { answerTo, nextOf };

const operations = {
  compare: async (args) => await compare(args, CHOICES),
  golden: async () => await writeGolden({ name: 'rows.jsonl', seed: 'golden', sequences: 16, steps: 20 }, CHOICES),
  publish: async ([directory, at, ...dbPaths]) => {
    const { createDurableReportPublisher } = await load('packages/usage-engine-runtime/src/live.ts');
    const { createLocalHistoryStorage } = await load('packages/local-machine/src/local-history.ts');
    for (const dbPath of dbPaths) {
      const publisher = createDurableReportPublisher({
        configCwd: directory,
        dbPath,
        machine: { id: 'desk', label: 'Desk' },
        now: () => new Date(at),
        revision: () => '00000000-0000-4000-8000-000000000163',
        storage: createLocalHistoryStorage(directory),
      });
      say(await publisher.publish());
    }
  },
};

const [operation = '', ...given] = process.argv.slice(2);
await operations[operation](given);
