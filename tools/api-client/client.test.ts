import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { clientOf } from './client';
import { DESCRIPTION_PATH, readDescription } from './description';
import { documentOf, objectOf } from './description.test-helper';
import { generateClient } from './generate';

const repository = path.resolve(import.meta.dir, '../..');
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

const approved = (): Promise<string> => readFile(path.join(repository, DESCRIPTION_PATH), 'utf8');

describe('the client', () => {
  test('is the same for the same description', async () => {
    const text = await approved();
    const [one, other] = [text, text].map((document) => [...clientOf(readDescription(JSON.parse(document)))]);
    expect(one).toEqual(other as typeof one);
    // Nothing of the machine or of the day that made it.
    expect(JSON.stringify(one)).not.toContain(repository);
  });

  test('has an export for each of its modules', async () => {
    const modules = clientOf(readDescription(JSON.parse(await approved())));
    const manifest = await Bun.file(path.join(repository, 'packages/api-client/package.json')).json();
    expect(Object.values(manifest.exports).toSorted()).toEqual(
      [...modules.keys()].map((name) => `./generated/${name}`).toSorted(),
    );
  });

  test('keeps a description from ending the comment or the text it stands in', () => {
    const modules = clientOf(
      readDescription(
        documentOf({
          schemas: {
            Quoted: { description: 'It ends */ here.\nNo.', enum: ["it's", '"\\', '\u2028'], type: 'string' },
            Slashed: { pattern: '^/a/$', type: 'string' },
          },
        }),
      ),
    );
    const text = modules.get('schemas.ts') ?? '';
    expect(text).toContain('/** It ends *\\/ here.\n * No. */');
    expect(text).toContain(`export type Quoted = 'it\\'s' | '"\\\\' | '\u2028';`);
    expect(text).toContain('/^\\/a\\/$/u');
    expect(() => new Bun.Transpiler({ loader: 'ts' }).transformSync(text)).not.toThrow();
  });

  test('imports the check of a schema that is no more than a boolean or null', () => {
    const schemas = { Flag: { type: 'boolean' }, Nothing: { type: 'null' } };
    const text = clientOf(readDescription(documentOf({ schemas }))).get('schemas.ts') ?? '';
    expect(text).toContain("import { type Check, boolean, none, object, text } from '../src/check';");
    expect(text).toContain('export const checkFlag: Check<Flag> = boolean;');
    expect(text).toContain('export const checkNothing: Check<Nothing> = none;');
  });

  test('is written whole, and only where it changed', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-api-client-'));
    directories.push(root);
    const generated = path.join(root, 'packages/api-client/generated');
    await mkdir(generated, { recursive: true });
    await writeFile(path.join(generated, 'former.ts'), '');
    const description = documentOf({ answer: { $ref: '#/components/schemas/One' }, schemas: { One: objectOf({}) } });
    await writeFile(path.join(root, DESCRIPTION_PATH), JSON.stringify(description));
    await generateClient(root);
    expect((await readdir(generated)).toSorted()).toEqual(['schemas.ts', 'thing.ts']);
    const written = await Bun.file(path.join(generated, 'thing.ts')).stat();
    await generateClient(root);
    expect((await Bun.file(path.join(generated, 'thing.ts')).stat()).ino).toBe(written.ino);
  });
});
