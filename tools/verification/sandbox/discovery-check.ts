/**
 * Waits for the document by which a serving engine is found: `bun discovery-check.ts <document> <installation> <port>
 * <database> <milliseconds to appear> <milliseconds to become right>`. Prints what a client of the reference would
 * refuse it for, or `null`, for how long it was there, and whether a token can be read in it.
 */
import { type Found, holdsToken, lookAt, MISSING, settledRefusal } from './discovery';

const [document = '', installation = '', port = '', databasePath = '', appearMs = '', publishMs = ''] =
  process.argv.slice(2);
const discovery = { databasePath, document, installation, port: Number(port) };
const settled = await settledRefusal(() => lookAt(discovery), {
  appearMs: Number(appearMs),
  now: () => performance.now(),
  pause: Bun.sleep,
  publishMs: Number(publishMs),
});
if (settled.refusal === MISSING) {
  process.stderr.write('The engine never said where it is found.\n');
  process.exit(1);
}
const canBeAsked = settled.refusal === null || (await holdsToken(document));
process.stdout.write(`${JSON.stringify({ ...settled, canBeAsked } satisfies Found)}\n`);
