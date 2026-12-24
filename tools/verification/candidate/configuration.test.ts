import { afterEach, beforeEach, expect, test } from 'bun:test';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exportConfig } from '../../export-config';
import { configure } from './configuration';

const READER = path.join(import.meta.dir, '..', 'sandbox', 'read-configuration.ts');
const CHECKOUT = path.join(import.meta.dir, '..', '..', '..');
const MODULE = 'ai-usage.config.ts';
/** The exporter names it in the file where it is there, as in every checkout. */
const SCHEMA = 'crates/ai-usage-config/ai-usage.config.schema.json';

let directory: string;
let module: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'configuration-'));
  module = path.join(directory, MODULE);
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
  await mkdir(path.join(directory, path.dirname(SCHEMA)), { recursive: true });
  await Promise.all([MODULE, SCHEMA].map((file) => copyFile(path.join(CHECKOUT, file), path.join(directory, file))));
  await exportConfig({ AI_USAGE_ROOT_DIR: directory, HOME: directory });
  const { text } = await read();
  const candidate = path.join(directory, 'candidate');
  await mkdir(candidate);
  await configure(candidate, JSON.parse(text));
  const [given, exported] = await Promise.all(
    [candidate, directory].map((root) => readFile(path.join(root, 'ai-usage.config.json'), 'utf8')),
  );
  expect(given).toBe(exported as string);
  expect(given).toContain('$schema');
  expect(given).toContain('clusterGapMs');
});

test('a configuration that JSON cannot say whole is not read as another one', async () => {
  for (const settings of ['{ cursor: { clusterGapMs: Number.NaN } }', '{ cursor: undefined }', '() => ({})']) {
    await writeFile(module, `export default ${settings};`);
    expect(await read()).toEqual({ exitCode: 1, text: '' });
  }
});
