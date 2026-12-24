import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DESCRIPTION_PATH } from './description';
import { generateClient } from './generate';

/** `bun run generate:api`: writes the description that the Rust types make, then the client made from it. */

const repository = path.resolve(import.meta.dir, '../..');

const outputOf = async (command: readonly string[]): Promise<string> => {
  const child = Bun.spawn([...command], { cwd: repository, stderr: 'inherit', stdout: 'pipe' });
  const [status, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  if (status !== 0) {
    throw new Error(`${command.join(' ')} exited ${status}.`);
  }
  return output;
};

const document = await outputOf([
  'cargo',
  'run',
  '--quiet',
  '--locked',
  '--package',
  'ai-usage-contract',
  '--example',
  'openapi',
]);
await writeFile(path.join(repository, DESCRIPTION_PATH), document);
await outputOf(['bun', 'x', '--no-install', 'biome', 'format', '--write', DESCRIPTION_PATH]);
await generateClient(repository);
