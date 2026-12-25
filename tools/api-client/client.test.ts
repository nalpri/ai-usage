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

  describe('has a type and a check', () => {
    const text = (schemas: Readonly<Record<string, unknown>>): string =>
      clientOf(readDescription(documentOf({ schemas }))).get('schemas.ts') ?? '';
    const count = { maximum: 9, minimum: 0, type: 'integer' };

    test('of a union that a boolean tells apart', () => {
      const variant = (ok: boolean) => objectOf({ ok: { enum: [ok], type: 'boolean' } });
      const written = text({
        Given: variant(true),
        Refused: variant(false),
        Result: {
          discriminator: {
            mapping: { true: '#/components/schemas/Given', false: '#/components/schemas/Refused' },
            propertyName: 'ok',
          },
          oneOf: [{ $ref: '#/components/schemas/Given' }, { $ref: '#/components/schemas/Refused' }],
        },
      });
      expect(written).toContain('export interface Given {\n  readonly ok: true;\n}');
      expect(written).toContain(`export type Result = Given | Refused;
export const checkResult: Check<Result> = /* @__PURE__ */ flagged('ok', {
  true: checkGiven,
  false: checkRefused,
});`);
      expect(written).toContain("import { type Check, flagged, literal, object, text } from '../src/check';");
    });

    test('of a choice that the type of a value tells apart', () => {
      const written = text({
        Count: { ...count, description: 'How many.' },
        Limit: {
          oneOf: [{ enum: ['none'], type: 'string' }, { $ref: '#/components/schemas/Count' }, { type: 'null' }],
        },
        Whole: objectOf({ names: { oneOf: [{ type: 'string' }, { items: { type: 'string' }, type: 'array' }] } }),
      });
      expect(written).toContain(`export type Limit = 'none' | Count | null;
export const checkLimit: Check<Limit> = /* @__PURE__ */ nullable(/* @__PURE__ */ choice({
  text: /* @__PURE__ */ literal('none'),
  number: checkCount,
}));`);
      expect(written).toContain('  readonly names: string | ReadonlyArray<string>;');
      expect(written).toContain(`  names: /* @__PURE__ */ choice({
    text: /* @__PURE__ */ text(),
    array: /* @__PURE__ */ array(/* @__PURE__ */ text()),
  }),`);
      expect(written).toContain(
        "import { type Check, array, choice, integer, literal, nullable, object, text } from '../src/check';",
      );
    });

    test('of a list with the least and the most items', () => {
      const list = { items: count, type: 'array' };
      const written = text({
        Any: list,
        Both: { ...list, maxItems: 4, minItems: 1 },
        Least: { ...list, minItems: 2 },
      });
      const items = '/* @__PURE__ */ integer({ maximum: 9, minimum: 0 })';
      expect(written).toContain(`Check<Any> = /* @__PURE__ */ array(${items});`);
      expect(written).toContain(`Check<Both> = /* @__PURE__ */ array(${items}, { maximumItems: 4, minimumItems: 1 });`);
      expect(written).toContain(`Check<Least> = /* @__PURE__ */ array(${items}, { minimumItems: 2 });`);
    });

    test('of an object with a list of others like it', () => {
      const children = { items: { $ref: '#/components/schemas/Node' }, maxItems: 1, type: 'array' };
      const written = text({ Node: objectOf({ children, name: { type: 'string' } }) });
      expect(written).toContain('  readonly children: ReadonlyArray<Node>;');
      expect(written).toContain(`export const checkNode: Check<Node> = /* @__PURE__ */ object<Node>({
  children: /* @__PURE__ */ array(/* @__PURE__ */ later(() => checkNode), { maximumItems: 1 }),
  name: /* @__PURE__ */ text(),
});`);
      expect(written).toContain("import { type Check, array, later, object, text } from '../src/check';");
    });

    test('of an object whose names are data', () => {
      const written = text({
        Counts: { additionalProperties: count, propertyNames: { type: 'string' }, type: 'object' },
      });
      expect(written).toContain('export type Counts = Readonly<Record<string, number>>;');
      expect(written).toContain(
        'Check<Counts> = /* @__PURE__ */ table(/* @__PURE__ */ integer({ maximum: 9, minimum: 0 }));',
      );
      expect(written).toContain("import { type Check, integer, object, table, text } from '../src/check';");
    });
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
