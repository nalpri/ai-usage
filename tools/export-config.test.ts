import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import settingsModule from '../ai-usage.config';
import settings from '../ai-usage.config.json';
import schema from '../crates/ai-usage-config/ai-usage.config.schema.json';
import { exportConfig, publish } from './export-config';
import { createProductionEnvironment } from './start-production';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

/** An installation whose module exports `expression`. */
const installationOf = async (expression: string): Promise<string> => {
  const home = await mkdtemp(path.join(tmpdir(), 'ai-usage-export-config-'));
  temporaryDirectories.push(home);
  const directory = path.join(home, 'installation');
  await mkdir(directory);
  await writeFile(path.join(directory, 'ai-usage.config.ts'), `export default ${expression};\n`);
  return directory;
};
/** What the application would give the module of `directory`, with nothing of whoever runs the tests. */
const environmentOf = (directory: string): Record<string, string> =>
  createProductionEnvironment(directory, { HOME: path.dirname(directory), TMPDIR: path.dirname(directory) });
const modeOf = async (directory: string): Promise<number> =>
  (await stat(path.join(directory, 'ai-usage.config.json'))).mode % 0o1000;
const exported = async (directory: string): Promise<string> =>
  await readFile(path.join(directory, 'ai-usage.config.json'), 'utf8');
const refusal = async (directory: string, longestMs?: number): Promise<string> =>
  await exportConfig(environmentOf(directory), longestMs).then(
    () => 'exported',
    (error: Error) => error.message,
  );

test('the two files of this checkout say the same', () => {
  const { $schema, ...said } = settings;
  expect<unknown>(said).toEqual(settingsModule);
  expect(path.resolve(import.meta.dir, '..', $schema)).toBe(
    path.resolve(import.meta.dir, '../crates/ai-usage-config/ai-usage.config.schema.json'),
  );
});

describe('export of ai-usage.config.ts', () => {
  test('writes every setting the schema describes, and leaves the module alone', async () => {
    // The Rust candidate is tested with the same example.
    const [example] = schema.examples;
    const directory = await installationOf(JSON.stringify(example));
    await chmod(path.join(directory, 'ai-usage.config.ts'), 0o600);

    const told = await exportConfig(environmentOf(directory));

    const file = path.join(directory, 'ai-usage.config.json');
    expect(told).toBe(`Wrote ${file}. ai-usage.config.ts stays as it is.`);
    expect(await exported(directory)).toBe(`${JSON.stringify(example, null, 2)}\n`);
    expect(await modeOf(directory)).toBe(0o600);
    expect((await readdir(directory)).sort()).toEqual(['ai-usage.config.json', 'ai-usage.config.ts']);
  });

  test('names the schema when the installation has it', async () => {
    const directory = await installationOf('{ cursor: { clusterGapMs: 5 * 60 * 1000 } }');
    await mkdir(path.join(directory, 'crates/ai-usage-config'), { recursive: true });
    await writeFile(path.join(directory, 'crates/ai-usage-config/ai-usage.config.schema.json'), '{}');

    await exportConfig(environmentOf(directory));

    expect(JSON.parse(await exported(directory))).toEqual({
      $schema: './crates/ai-usage-config/ai-usage.config.schema.json',
      cursor: { clusterGapMs: 300_000 },
    });
  });

  test('keeps the schema that the module names', async () => {
    const directory = await installationOf("{ cursor: {}, $schema: './own.json' }");

    await exportConfig(environmentOf(directory));

    expect(await exported(directory)).toBe('{\n  "cursor": {},\n  "$schema": "./own.json"\n}\n');
  });

  test('reads the export named config when there is no default one', async () => {
    const directory = await installationOf('undefined');
    await writeFile(path.join(directory, 'ai-usage.config.ts'), "export const config = { cursor: { user: 'u' } };\n");

    await exportConfig(environmentOf(directory));

    expect(JSON.parse(await exported(directory))).toEqual({ cursor: { user: 'u' } });
  });

  test('refuses what JSON cannot say or the candidate would refuse, with every place', async () => {
    const directory = await installationOf(`{
      cursor: { user: undefined, usageExportsDir: 'private', usageExportDir: 'private-\\ud800' },
      later: 'private',
      projectAliases: [{ match: [], name: 'a' }, new (class { match = []; name = 'private'; })()],
      projectGroups: [{ id: 'g', name: 'G', get sources() { return [{ project: 'private' }]; } }],
      skills: undefined,
      [Symbol('private')]: 1,
      'private 1': Number.NaN,
      withJson: Object.assign(['private'], { toJSON: () => undefined }),
      withHole: [, 'private'],
      call: () => 'private',
      large: 1n,
    }`);

    expect(await refusal(directory)).toBe(
      [
        `${path.join(directory, 'ai-usage.config.ts')} cannot be written as JSON:`,
        '  cursor.user is undefined',
        '  cursor.usageExportDir has half of a character',
        '  projectAliases[1] is not a plain object or list',
        '  projectGroups[0].sources is computed or hidden',
        '  skills is undefined',
        '  [5] is not a finite number',
        '  withJson is not a plain object or list',
        '  withHole[0] is undefined',
        '  call is a function',
        '  large is a bigint',
        '  [10] is computed or hidden',
      ].join('\n'),
    );
    expect(await readdir(directory)).toEqual(['ai-usage.config.ts']);
  });

  test('refuses what the candidate would refuse, with every place and no value', async () => {
    const directory = await installationOf(`{
      cursor: { clusterGapMs: 'private', usageExportsDir: 'private', 'https://user:private@host': 1 },
      github: {},
      projectAliases: [{ match: [], name: 'a', color: 'private' }, { name: 'private' }, 'private'],
      projectGroups: [{ id: 'g', name: 'G', sources: [{ project: 'p' }, {}] }],
      skills: { targets: { 'Private Target': { enabled: true, kind: 'private', path: 'p', scope: 'user' } } },
    }`);

    expect(await refusal(directory)).toBe(
      [
        `${path.join(directory, 'ai-usage.config.ts')} cannot be written as JSON:`,
        '  cursor.clusterGapMs has a value that is not accepted',
        '  cursor.usageExportsDir is not a setting of an installation',
        '  cursor[2] is not a setting of an installation',
        '  github is not a setting of an installation',
        '  projectAliases[0].color is not a setting of an installation',
        '  projectAliases[1].match is missing',
        '  projectAliases[2] has a value that is not accepted',
        '  projectGroups[0].sources[1] has a value that is not accepted',
        '  skills.targets[0] is not a setting of an installation',
      ].join('\n'),
    );
    const sharing = [
      "[{ id: 'one', name: 'One', sources: [{ project: 'a' }] }, { id: 'one', name: 'One', sources: [{ project: 'b' }] }]",
      "[{ id: 'one', name: 'One', sources: [{ project: 'a' }] }, { id: 'two', name: 'Two', sources: [{ project: 'A' }] }]",
      "[{ id: 'one', name: 'One', sources: [{ project: 'a' }] }, { id: 'two', name: 'Two', sources: [{ sourcePath: '/a' }] }]",
    ];
    for (const groups of sharing) {
      expect(await refusal(await installationOf(`{ projectGroups: ${groups} }`))).toEndWith(
        '\n  projectGroups has two groups with the same id or with a source in common',
      );
    }
    for (const expression of ['() => ({})', '[]', 'null', '"private"']) {
      const other = await installationOf(expression);
      expect(await refusal(other)).toContain('\n  The configuration ');
      expect(await refusal(other)).not.toContain('private');
    }
  });

  test('says of a module that fails only its place and kind', async () => {
    const failureOf = async (source: string): Promise<string> => {
      const directory = await installationOf('{}');
      const module = path.join(directory, 'ai-usage.config.ts');
      await writeFile(module, source);
      const told = await refusal(directory);
      expect(await readdir(directory)).toEqual(['ai-usage.config.ts']);
      return told.replace(`${module} cannot be loaded: `, '');
    };

    expect(await failureOf('const a = 1;\nthrow new RangeError("private");')).toBe('RangeError at line 2.');
    expect(await failureOf('export default {\n  private private };')).toBe('BuildMessage at line 2.');
    expect(await failureOf('import "./private";')).toBe('ResolveMessage.');
    expect(await failureOf('throw "private";')).toBe('a value was thrown.');
    expect(await failureOf('throw Object.assign(new Error(), { position: { line: "private" }, stack: "" });')).toBe(
      'Error.',
    );
    expect(await failureOf('process.exit(0);')).toBe('it ended the process.');
    // The answer is written then, by a process that failed.
    expect(await failureOf('process.on("exit", () => process.exit(3));\nexport default {};')).toBe(
      'it ended the process.',
    );
  });

  test('stops a module that does not end, and needs no more of one that answered', async () => {
    const waiting = await installationOf('await new Promise((resolve) => setTimeout(resolve, 60_000))');
    expect(await refusal(waiting, 1500)).toEndWith('cannot be loaded: it did not end within 1.5 s.');

    const busy = await installationOf('{}');
    await writeFile(
      path.join(busy, 'ai-usage.config.ts'),
      'setInterval(() => {}, 1000);\nprocess.exitCode = 9;\nexport default {};\n',
    );
    expect(await exportConfig(environmentOf(busy))).toStartWith('Wrote ');
  });

  test('gives the module the environment of the application', async () => {
    const directory = await installationOf(
      '{ cursor: { usageExportDir: process.env.HOME + "/exports", user: process.env.NODE_ENV } }',
    );
    const home = path.dirname(directory);
    const inherited = { AI_USAGE_HOME: home, HOME: '/shell', TMPDIR: home };

    await exportConfig(createProductionEnvironment(directory, inherited));

    expect(JSON.parse(await exported(directory))).toEqual({
      cursor: { usageExportDir: `${home}/exports`, user: 'production' },
    });
  });

  test('is no more open to other people than the module and the file it replaces', async () => {
    const directory = await installationOf('{}');
    const module = path.join(directory, 'ai-usage.config.ts');
    const target = path.join(directory, 'elsewhere.ts');
    await rename(module, target);
    await symlink(target, module);
    await chmod(target, 0o700);
    await exportConfig(environmentOf(directory));
    expect(await modeOf(directory)).toBe(0o600);

    // The module is open now, and the file stays closed whether it says the same or not.
    await chmod(target, 0o755);
    await exportConfig(environmentOf(directory));
    expect(await modeOf(directory)).toBe(0o600);
    await writeFile(target, 'export default { cursor: {} };');
    await exportConfig(environmentOf(directory));
    expect(await modeOf(directory)).toBe(0o600);

    await rm(path.join(directory, 'ai-usage.config.json'));
    await exportConfig(environmentOf(directory));
    expect(await modeOf(directory)).toBe(0o644);
    await chmod(target, 0o600);
    await exportConfig(environmentOf(directory));
    expect(await modeOf(directory)).toBe(0o600);
  });

  test('leaves what came to its place meanwhile', async () => {
    const directory = await installationOf('{}');
    const file = path.join(directory, 'ai-usage.config.json');
    await writeFile(file, 'saved meanwhile');
    const bytes = Buffer.from('{}\n');
    const module = path.join(directory, 'ai-usage.config.ts');

    await expect(publish(file, bytes, module, undefined)).rejects.toThrow('EEXIST');
    await expect(publish(file, bytes, module, Buffer.from('before'))).rejects.toThrow('was changed meanwhile');

    expect(await exported(directory)).toBe('saved meanwhile');
    expect((await readdir(directory)).sort()).toEqual(['ai-usage.config.json', 'ai-usage.config.ts']);
  });

  test('tells an absent module from one that cannot be reached', async () => {
    const directory = await installationOf('{}');
    const module = path.join(directory, 'ai-usage.config.ts');
    await rm(module);
    expect(await refusal(directory)).toEndWith('so there is nothing to export.');
    await symlink(path.join(directory, 'nowhere.ts'), module);
    expect(await refusal(directory)).toEndWith('is a link that leads nowhere.');
    await rm(module);
    await writeFile(module, '');
    expect(await refusal(module)).toStartWith('ENOTDIR');
  });

  test('keeps a copy of a file that says something else, and none of one that says the same', async () => {
    const directory = await installationOf("{ cursor: { user: 'u' } }");
    const edited = '{ "cursor": { "user": "edited by hand" } }\n';
    await writeFile(path.join(directory, 'ai-usage.config.json'), edited);

    const told = await exportConfig(environmentOf(directory));

    const copies = (await readdir(directory)).filter((name) => name.endsWith('.bak'));
    expect(copies).toHaveLength(1);
    const [copy = ''] = copies;
    expect(await readFile(path.join(directory, copy), 'utf8')).toBe(edited);
    expect(told).toEndWith(`The previous file is now ${path.join(directory, copy)}.`);
    expect(JSON.parse(await exported(directory))).toEqual({ cursor: { user: 'u' } });

    expect(await exportConfig(environmentOf(directory))).toEndWith(' already says what ai-usage.config.ts says.');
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
    const directory = await installationOf(
      '{ cursor: { usageExportDir: "./exports", user: process.env.PRIVATE ?? "nobody" } }',
    );
    await writeFile(path.join(directory, 'ai-usage.config.ts'), '\nconsole.log("private");console.error("private");', {
      flag: 'a',
    });
    await writeFile(path.join(directory, '.env'), 'PRIVATE=private\n');
    const tool = path.join(import.meta.dir, 'export-config.ts');
    const run = async (root: string, flags = ['--no-env-file'], args: readonly string[] = []) => {
      const child = Bun.spawn([process.execPath, ...flags, tool, ...args], {
        cwd: directory,
        env: { AI_USAGE_ROOT_DIR: root, HOME: path.dirname(directory), PATH: process.env.PATH ?? '' },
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

    const file = path.join(directory, 'ai-usage.config.json');
    const stdout = `Wrote ${file}. ai-usage.config.ts stays as it is.\n`;
    expect(await run(directory)).toEqual({ code: 0, stderr: '', stdout });
    expect(JSON.parse(await exported(directory))).toEqual({ cursor: { usageExportDir: './exports', user: 'nobody' } });
    expect(await run('.')).toEqual({ code: 1, stderr: 'Production config root must be absolute.\n', stdout: '' });
    expect(await run(directory, [])).toMatchObject({ code: 1, stderr: expect.stringContaining('Usage: ') });
    expect(await run(directory, ['--no-env-file'], [directory])).toMatchObject({ code: 1, stdout: '' });
  });
});
