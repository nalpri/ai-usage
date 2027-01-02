import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseWebClientModuleManifest } from '../../../tools/check-web-client-manifest';

/** What `vite.static.config.ts` writes beside the pages of the tests: which file each module is in. */
const MODULES = path.resolve(import.meta.dirname, '../.svelte-kit/static-e2e/private/client-modules.json');

/** What `page.route` takes the file by that holds a module, named from `apps/web` on. A part that a page loads late has one. */
export const builtModuleRoute = async (module: string): Promise<string> => {
  const { chunks } = parseWebClientModuleManifest(await readFile(MODULES, 'utf8'));
  const chunk = chunks.find(({ moduleIds }) => moduleIds.includes(`./${module}`));
  if (chunk === undefined) {
    throw new Error(`The pages of the tests have no ${module}.`);
  }
  return `**/${chunk.fileName}`;
};
