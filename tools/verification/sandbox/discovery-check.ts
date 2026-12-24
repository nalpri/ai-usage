/**
 * Waits for the document by which a serving engine is found: `bun discovery-check.ts <document> <installation> <port>
 * <database> <milliseconds to appear> <milliseconds to become right>`. Prints what a client of the reference would
 * refuse it for, or `null`.
 */
import { lookAt, MISSING, settledRefusal } from './discovery';

const [document = '', installation = '', port = '', databasePath = '', appearMs = '', publishMs = ''] =
  process.argv.slice(2);
const discovery = { databasePath, document, installation, port: Number(port) };
const refusal = await settledRefusal(() => lookAt(discovery), {
  appearMs: Number(appearMs),
  now: () => performance.now(),
  pause: Bun.sleep,
  publishMs: Number(publishMs),
});
if (refusal === MISSING) {
  process.stderr.write('The engine never said where it is found.\n');
  process.exit(1);
}
process.stdout.write(`${JSON.stringify(refusal)}\n`);
