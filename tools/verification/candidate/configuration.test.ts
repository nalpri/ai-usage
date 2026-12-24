import { afterEach, beforeEach, expect, test } from 'bun:test';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exportConfig } from '../../export-config';
import { asData } from '../replay/installation';

const READER = path.join(import.meta.dir, '..', 'sandbox', 'read-configuration.ts');
const OF_THIS_CHECKOUT = path.join(import.meta.dir, '..', '..', '..', 'ai-usage.config.ts');

let directory: string;
let module: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'configuration-'));
  module = path.join(directory, 'ai-usage.config.ts');
});
afterEach(async () => {
  await rm(directory, { force: true, recursive: true });
});

const read = async () => {
  const reader = Bun.spawn([process.execPath, '--no-env-file', READER, module], { stderr: 'ignore' });
  const text = await new Response(reader.stdout).text();
  return { exitCode: await reader.exited, text };
};

// The verifier may not run the exporter itself, which belongs to the tree that it judges.
test('a port is given the file that the exporter of the application writes', async () => {
  await copyFile(OF_THIS_CHECKOUT, module);
  await exportConfig({ AI_USAGE_ROOT_DIR: directory, HOME: directory });
  const { text } = await read();
  const { content, file } = asData(JSON.parse(text));
  expect(content).toBe(await readFile(path.join(directory, file), 'utf8'));
  expect(content).toContain('clusterGapMs');
});

test('a configuration that JSON cannot say whole is not read as another one', async () => {
  for (const settings of ['{ cursor: { clusterGapMs: Number.NaN } }', '{ cursor: undefined }', '() => ({})']) {
    await writeFile(module, `export default ${settings};`);
    expect(await read()).toEqual({ exitCode: 1, text: '' });
  }
});
