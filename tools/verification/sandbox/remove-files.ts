/**
 * Removes files from inside the sandbox: `bun remove-files.ts` with their paths as JSON on standard input. One that the
 * product took away itself, with its directory or without, is none of its business. One behind a link that the product
 * put in the way is an error.
 */
import { existsSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';

const ROOT = '/work';

const targets = (JSON.parse(await Bun.stdin.text()) as string[]).map((relativePath) => path.join(ROOT, relativePath));
const refused = targets.filter((target) => {
  const directory = path.dirname(target);
  return existsSync(directory) && realpathSync(directory) !== directory;
});
if (refused.length > 0) {
  throw new Error(`${refused.length} paths go through a link.`);
}
for (const target of targets) {
  rmSync(target, { force: true });
}
