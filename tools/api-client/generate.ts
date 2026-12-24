import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { clientOf } from './client';
import { DESCRIPTION_PATH, readDescription } from './description';

const repository = path.resolve(import.meta.dir, '../..');
const GENERATED = 'packages/api-client/generated';

/** Leaves alone a module that is right, and replaces one whole: a check, a test and a build may run side by side. */
const writeModule = async (file: string, text: string): Promise<void> => {
  const current = await readFile(file, 'utf8').catch(() => null);
  if (current === text) {
    return;
  }
  const next = `${file}.${process.pid}.next`;
  await writeFile(next, text);
  await rename(next, file);
};

/** Writes the TypeScript client of the approved description. */
export const generateClient = async (root: string): Promise<void> => {
  const document: unknown = JSON.parse(await readFile(path.join(root, DESCRIPTION_PATH), 'utf8'));
  const modules = clientOf(readDescription(document));
  const directory = path.join(root, GENERATED);
  await mkdir(directory, { recursive: true });
  for (const [name, text] of modules) {
    await writeModule(path.join(directory, name), text);
  }
  const former = (await readdir(directory)).filter((name) => name.endsWith('.ts') && !modules.has(name));
  await Promise.all(former.map((name) => rm(path.join(directory, name), { force: true })));
};

if (import.meta.main) {
  await generateClient(repository);
}
