import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import schema from '../crates/ai-usage-config/ai-usage.config.schema.json';
import { exportConfig } from './export-config';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

/** An installation whose module exports `expression`. */
const installationOf = async (expression: string): Promise<string> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'ai-usage-export-config-'));
  temporaryDirectories.push(directory);
  await writeFile(path.join(directory, 'ai-usage.config.ts'), `export default ${expression};\n`);
  return directory;
};
const exported = async (directory: string): Promise<string> =>
  await readFile(path.join(directory, 'ai-usage.config.json'), 'utf8');
const refusal = async (directory: string): Promise<string> =>
  await exportConfig(directory).then(
    () => 'exported',
    (error: Error) => error.message,
  );

describe('export of ai-usage.config.ts', () => {
  test('writes every setting the schema describes, and leaves the module alone', async () => {
    // The Rust candidate is tested with the same example.
    const [example] = schema.examples;
    const directory = await installationOf(JSON.stringify(example));
    await chmod(path.join(directory, 'ai-usage.config.ts'), 0o600);

    const told = await exportConfig(directory);

    const file = path.join(directory, 'ai-usage.config.json');
    expect(told).toBe(`Wrote ${file}. ai-usage.config.ts stays as it is.`);
    expect(await exported(directory)).toBe(`${JSON.stringify(example, null, 2)}\n`);
    expect((await stat(file)).mode % 0o1000).toBe(0o600);
    expect((await readdir(directory)).sort()).toEqual(['ai-usage.config.json', 'ai-usage.config.ts']);
  });

  test('names the schema when the installation has it', async () => {
    const directory = await installationOf('{ cursor: { clusterGapMs: 5 * 60 * 1000 } }');
    await mkdir(path.join(directory, 'crates/ai-usage-config'), { recursive: true });
    await writeFile(path.join(directory, 'crates/ai-usage-config/ai-usage.config.schema.json'), '{}');

    await exportConfig(directory);

    expect(JSON.parse(await exported(directory))).toEqual({
      $schema: './crates/ai-usage-config/ai-usage.config.schema.json',
      cursor: { clusterGapMs: 300_000 },
    });
  });

  test('reads the export named config when there is no default one', async () => {
    const directory = await installationOf('undefined');
    await writeFile(path.join(directory, 'ai-usage.config.ts'), "export const config = { cursor: { user: 'u' } };\n");

    await exportConfig(directory);

    expect(JSON.parse(await exported(directory))).toEqual({ cursor: { user: 'u' } });
  });

  test('refuses what JSON cannot say or the candidate would refuse, with every place', async () => {
    const directory = await installationOf(`{
      cursor: { user: undefined, usageExportsDir: 'private', usageExportDir: 'private-\\ud800' },
      later: 'private',
      projectAliases: [{ match: [], name: 'a', color: 'private' }, new (class { match = []; name = 'private'; })()],
      projectGroups: [{ id: 'g', name: 'G', get sources() { return [{ project: 'private' }]; } }],
      skills: undefined,
      [Symbol('mark')]: 1,
    }`);

    expect(await refusal(directory)).toBe(
      [
        `${path.join(directory, 'ai-usage.config.ts')} cannot be written as JSON:`,
        '  cursor.user is undefined',
        '  cursor.usageExportsDir is not a setting of an installation',
        '  cursor.usageExportDir has half of a character',
        '  later is not a setting of an installation',
        '  projectAliases[0].color is not a setting of an installation',
        '  projectAliases[1] is not a plain object',
        '  projectGroups[0].sources is computed each time it is read',
        '  skills is undefined',
        '  Symbol(mark) is not a setting of an installation',
      ].join('\n'),
    );
    expect(await readdir(directory)).toEqual(['ai-usage.config.ts']);
  });

  test('refuses what the application refuses, in its words', async () => {
    const homeOnly = await installationOf('{ github: {} }');
    expect(await refusal(homeOnly)).toContain('github may only be configured in the user home config');

    const invalid = await installationOf("{ cursor: { clusterGapMs: 'private' } }");
    expect(await refusal(invalid)).toContain('Invalid ai-usage config: ');
    expect(await refusal(invalid)).not.toContain('private');

    const broken = await installationOf('{');
    expect(await refusal(broken)).toContain('importAiUsageConfig');

    const absent = await installationOf('{}');
    await rm(path.join(absent, 'ai-usage.config.ts'));
    expect(await refusal(absent)).toContain('nothing to export');
  });

  test('keeps a copy of a file that says something else, and none of one that says the same', async () => {
    const directory = await installationOf("{ cursor: { user: 'u' } }");
    const edited = '{ "cursor": { "user": "edited by hand" } }\n';
    await writeFile(path.join(directory, 'ai-usage.config.json'), edited);

    const told = await exportConfig(directory);

    const copies = (await readdir(directory)).filter((name) => name.endsWith('.bak'));
    expect(copies).toHaveLength(1);
    const [copy = ''] = copies;
    expect(await readFile(path.join(directory, copy), 'utf8')).toBe(edited);
    expect(told).toEndWith(`The previous file is now ${path.join(directory, copy)}.`);
    expect(JSON.parse(await exported(directory))).toEqual({ cursor: { user: 'u' } });

    expect(await exportConfig(directory)).toEndWith(' already says what ai-usage.config.ts says.');
    expect(await readdir(directory)).toHaveLength(3);
  });

  test('writes through no link', async () => {
    const directory = await installationOf('{}');
    const elsewhere = path.join(directory, 'elsewhere.json');
    await writeFile(elsewhere, 'kept');
    await symlink(elsewhere, path.join(directory, 'ai-usage.config.json'));

    expect(await refusal(directory)).toEndWith('ai-usage.config.json is not a regular file.');
    expect(await readFile(elsewhere, 'utf8')).toBe('kept');
  });

  test('the command says what it did, or fails with the reason', async () => {
    const directory = await installationOf('{ cursor: { usageExportDir: "./exports" } }');
    const run = async (root: string, ...args: readonly string[]) => {
      const child = Bun.spawn([process.execPath, path.join(import.meta.dir, 'export-config.ts'), ...args], {
        env: { AI_USAGE_ROOT_DIR: root, HOME: directory, PATH: process.env.PATH ?? '' },
        stderr: 'pipe',
        stdout: 'pipe',
      });
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      return { code, stderr, stdout };
    };

    expect(await run(directory)).toMatchObject({ code: 0, stderr: '', stdout: expect.stringContaining('Wrote ') });
    expect(JSON.parse(await exported(directory))).toEqual({ cursor: { usageExportDir: './exports' } });
    expect(await run('.')).toEqual({ code: 1, stderr: 'AI_USAGE_ROOT_DIR must be an absolute path.\n', stdout: '' });
    expect(await run(directory, directory)).toMatchObject({ code: 1, stdout: '' });
  });
});
