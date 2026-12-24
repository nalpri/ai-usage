import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { asData, asModule, configurationFiles } from './installation';
import { atPlaces, fileBelowWork } from './places';

const SETTINGS = JSON.parse(
  JSON.stringify({
    cursor: { user: 'it\'s "quoted"\u2028' },
    projectAliases: [{ match: ['a'], name: '`b` \\ c' }],
  }).replace('{', '{"__proto__":{"cursor":{"user":"inherited"}},'),
);

describe('a configured installation', () => {
  test('says the same to an implementation that runs its settings and to one that reads them', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'configuration-'));
    try {
      const { content, file } = asModule(SETTINGS);
      await writeFile(path.join(directory, file), content);
      const run = Bun.spawnSync([
        process.execPath,
        '-e',
        `const { default: settings } = await import(${JSON.stringify(path.join(directory, file))});
        process.stdout.write(JSON.stringify(settings));`,
      ]);
      // As text: a key named `__proto__` is one of its own in both, or it changes what the others are.
      expect(run.stdout.toString()).toBe(JSON.stringify(SETTINGS));
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
    expect(JSON.stringify(JSON.parse(asData(SETTINGS).content))).toBe(JSON.stringify(SETTINGS));
    expect(asData(SETTINGS).file).toBe('ai-usage.config.json');
  });

  test('has one directory, whatever the home directory of the implementation', () => {
    const places = ['/work/home', '/work/elsewhere/operator'].map((home) => ({ home }));
    expect(places.map((place) => fileBelowWork('downloads/x.csv', place))).toEqual([
      'home/downloads/x.csv',
      'elsewhere/operator/downloads/x.csv',
    ]);
    for (const place of places) {
      expect(fileBelowWork('<installation>/exports/x.csv', place)).toBe('installation/exports/x.csv');
      expect(fileBelowWork('<work>/repository/.git/HEAD', place)).toBe('repository/.git/HEAD');
      expect(atPlaces('<installation>/a', place)).toBe('/work/installation/a');
    }
    expect(Object.keys(configurationFiles(asData({})))).toEqual(['installation/ai-usage.config.json']);
  });
});
