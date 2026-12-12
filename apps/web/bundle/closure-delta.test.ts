import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  acceptedGrowthReason,
  type BaseNotMeasured,
  CLOSURE_JUMP_TRIPWIRE_GZIP_BYTES,
  chooseComparisonBase,
  closureDeltaExitCode,
  compareInitialClosures,
  renderClosureDeltaSummary,
  UnsupportedComparisonEvent,
} from './closure-delta';
import { closureAssetGroup, type InitialClosureMeasurement, measureInitialClosure } from './initial-closure';
import { writeSyntheticBuild } from './synthetic-build.fixture';

const CLI_PATH = path.join(import.meta.dir, 'closure-delta.ts');
const PARENT = 'a'.repeat(40);
const BEFORE = 'b'.repeat(40);

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { force: true, recursive: true })));
});

/** A measurement whose assets are named by file; each file's group drops its hash, as the walk does. */
const measurement = (assets: Readonly<Record<string, number>>): InitialClosureMeasurement => {
  const list = Object.entries(assets).map(([file, gzipBytes]) => ({
    brotliBytes: Math.round(gzipBytes * 0.9),
    file,
    group: closureAssetGroup(file, undefined),
    gzipBytes,
    rawBytes: gzipBytes * 3,
  }));
  return {
    assetCount: list.length,
    assets: list,
    brotliBytes: list.reduce((total, asset) => total + asset.brotliBytes, 0),
    gzipBytes: list.reduce((total, asset) => total + asset.gzipBytes, 0),
    rawBytes: list.reduce((total, asset) => total + asset.rawBytes, 0),
  };
};

const BASE = measurement({ '_index.AbCd1234.js': 200_000, 'nodes/2.js': 100_000 });
const grownBy = (bytes: number): InitialClosureMeasurement =>
  measurement({ '_index.AbCd1234.js': 200_000, 'nodes/2.js': 100_000 + bytes });

const SQUASH_BODY = [
  'feat(web): show the lazy chart on the overview (#200)',
  '',
  '* feat(web): add the chart',
  '',
  'Bundle-Growth: lazy chart joins the overview',
  '',
  '* test(web): cover the chart',
  '',
].join('\n');

const runCli = (args: readonly string[], cwd: string) => {
  const result = Bun.spawnSync(['bun', CLI_PATH, ...args], { cwd, stderr: 'pipe', stdout: 'pipe' });
  return { exitCode: result.exitCode, stderr: result.stderr.toString(), stdout: result.stdout.toString() };
};

const syntheticRoot = async (): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), 'ai-usage-closure-delta-'));
  temporaryDirectories.push(root);
  await writeSyntheticBuild(path.join(root, 'web'));
  return root;
};

describe('compareInitialClosures', () => {
  test('reports equal builds with a zero delta', () => {
    const delta = compareInitialClosures(BASE, grownBy(0), undefined);

    expect(delta.deltaGzipBytes).toBe(0);
    expect(delta.verdict).toBe('reported');
    expect(delta.groups).toEqual([]);
    expect(closureDeltaExitCode(delta)).toBe(0);
  });

  test('trips only on growth strictly above the tripwire', () => {
    const atTripwire = compareInitialClosures(BASE, grownBy(CLOSURE_JUMP_TRIPWIRE_GZIP_BYTES), undefined);
    const overTripwire = compareInitialClosures(BASE, grownBy(CLOSURE_JUMP_TRIPWIRE_GZIP_BYTES + 1), undefined);

    expect(CLOSURE_JUMP_TRIPWIRE_GZIP_BYTES).toBe(10_000);
    expect(atTripwire.verdict).toBe('reported');
    expect(closureDeltaExitCode(atTripwire)).toBe(0);
    expect(overTripwire.deltaGzipBytes).toBe(10_001);
    expect(overTripwire.verdict).toBe('tripped');
    expect(closureDeltaExitCode(overTripwire)).toBe(1);
    expect(renderClosureDeltaSummary(overTripwire)).toContain('Tripped');
  });

  test('accepts a jump named by a Bundle-Growth line inside a squash body', () => {
    const delta = compareInitialClosures(BASE, grownBy(10_001), acceptedGrowthReason(SQUASH_BODY));
    const summary = renderClosureDeltaSummary(delta);

    expect(delta.verdict).toBe('accepted');
    expect(closureDeltaExitCode(delta)).toBe(0);
    expect(summary).toContain('Accepted');
    expect(summary).toContain('lazy chart joins the overview');
  });

  test('lists a group present only in head with a zero base, and a hash-only rename as unchanged', () => {
    const head = measurement({
      '_index.ZyXw9876.js': 200_000,
      'nodes/2.js': 100_000,
      'session-table.svelte': 19_700,
    });
    const delta = compareInitialClosures(BASE, head, undefined);

    expect(delta.groups).toEqual([
      { baseGzipBytes: 0, deltaGzipBytes: 19_700, group: 'session-table.svelte', headGzipBytes: 19_700 },
    ]);
    expect(delta.changedGroupCount).toBe(1);
    expect(renderClosureDeltaSummary(delta)).toContain('session-table.svelte');
  });

  test('lists at most ten groups, largest absolute change first', () => {
    const base = measurement(Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`g${index}.js`, 1000])));
    const head = measurement(
      Object.fromEntries(Array.from({ length: 12 }, (_, index) => [`g${index}.js`, 1000 + (index - 6) * 10])),
    );
    const delta = compareInitialClosures(base, head, undefined);

    expect(delta.changedGroupCount).toBe(11);
    expect(delta.groups).toHaveLength(10);
    expect(delta.groups[0]).toEqual({ baseGzipBytes: 1000, deltaGzipBytes: -60, group: 'g0.js', headGzipBytes: 940 });
    expect(delta.groups.map(({ group }) => group)).not.toContain('g6.js');
  });

  test('reports a shrinking change as a negative delta', () => {
    const delta = compareInitialClosures(BASE, grownBy(-4092), undefined);

    expect(delta.deltaGzipBytes).toBe(-4092);
    expect(delta.verdict).toBe('reported');
    expect(closureDeltaExitCode(delta)).toBe(0);
    expect(renderClosureDeltaSummary(delta)).toContain('-4,092 B');
  });

  test('fails on an unmeasured base unless a commit accepts it, and never reads it as zero', () => {
    const base: BaseNotMeasured = {
      _tag: 'BaseNotMeasured',
      reason: 'Expected the generated SvelteKit route manifest at /base/manifest-full.js',
    };
    const refused = compareInitialClosures(base, BASE, undefined);
    const accepted = compareInitialClosures(base, BASE, 'SvelteKit 4 moves the route manifest');
    const summary = renderClosureDeltaSummary(refused);

    expect(refused.verdict).toBe('base-not-measured');
    expect(refused.deltaGzipBytes).toBeUndefined();
    expect(closureDeltaExitCode(refused)).toBe(1);
    expect(summary).toContain('Base not measured');
    expect(summary).toContain('/base/manifest-full.js');
    expect(summary).not.toContain('| 0 B |');
    expect(accepted.verdict).toBe('base-not-measured');
    expect(closureDeltaExitCode(accepted)).toBe(0);
    expect(renderClosureDeltaSummary(accepted)).toContain('SvelteKit 4 moves the route manifest');
  });

  test('closes every summary with the tripwire and the record of when the check fails, not a partial rule', () => {
    const base: BaseNotMeasured = { _tag: 'BaseNotMeasured', reason: 'Expected the route manifest' };
    const summaries = [
      compareInitialClosures(BASE, grownBy(10), undefined),
      compareInitialClosures(BASE, grownBy(CLOSURE_JUMP_TRIPWIRE_GZIP_BYTES + 1), undefined),
      compareInitialClosures(base, BASE, undefined),
    ].map(renderClosureDeltaSummary);

    for (const summary of summaries) {
      const footer = summary.trimEnd().split('\n').at(-1);
      expect(footer).toBe(
        'Tripwire: 10,000 B gzip against the base. When the check fails: ADR 0105, "No silent fallback".',
      );
    }
  });

  test('renders the comparison base note under the verdict', () => {
    const delta = compareInitialClosures(BASE, grownBy(10), undefined, 'the parent commit, because of a force push.');

    expect(renderClosureDeltaSummary(delta)).toContain('Comparison base: the parent commit, because of a force push.');
  });
});

describe('acceptedGrowthReason', () => {
  test('ignores a Bundle-Growth line with no reason', () => {
    expect(acceptedGrowthReason('fix(web): something\n\nBundle-Growth:\n')).toBeUndefined();
    expect(acceptedGrowthReason('fix(web): something\n\nBundle-Growth:   \n')).toBeUndefined();
    expect(acceptedGrowthReason('fix(web): Bundle-Growth: not at the start of a line')).toBeUndefined();
  });

  test('accepts only one space after the colon, as the frozen pattern says', () => {
    expect(acceptedGrowthReason('fix(web): something\n\nBundle-Growth:\tlazy chart\n')).toBeUndefined();
    expect(acceptedGrowthReason('fix(web): something\n\nBundle-Growth:   lazy chart\n')).toBeUndefined();
    expect(acceptedGrowthReason('fix(web): something\n\nBundle-Growth: lazy chart\n')).toBe('lazy chart');
  });

  test('reads the whole push range, where only the first of three commits carries the line', () => {
    const pushRange = [
      'feat(web): third commit\n',
      'feat(web): second commit\n',
      'feat(web): first commit\n\nBundle-Growth: route node for the work view joins the report\n',
    ].join('\n');
    const delta = compareInitialClosures(BASE, grownBy(12_000), acceptedGrowthReason(pushRange));

    expect(acceptedGrowthReason(pushRange)).toBe('route node for the work view joins the report');
    expect(delta.verdict).toBe('accepted');
  });
});

describe('chooseComparisonBase', () => {
  const facts = { before: undefined, beforeIsAncestor: false, beforeKnown: false, parent: PARENT };

  test('uses the parent for a pull request and a manual run', () => {
    expect(chooseComparisonBase({ ...facts, event: 'pull_request' })).toEqual({ base: PARENT, note: undefined });
    expect(chooseComparisonBase({ ...facts, event: 'workflow_dispatch' })).toEqual({ base: PARENT, note: undefined });
  });

  test('uses the previous tip for a push that extends it', () => {
    expect(
      chooseComparisonBase({
        before: BEFORE,
        beforeIsAncestor: true,
        beforeKnown: true,
        event: 'push',
        parent: PARENT,
      }),
    ).toEqual({ base: BEFORE, note: undefined });
  });

  test('falls back to the parent, with a note, on a first push', () => {
    const choice = chooseComparisonBase({ ...facts, before: '0'.repeat(40), event: 'push' });

    expect(choice.base).toBe(PARENT);
    expect(choice.note).toContain('first push');
  });

  test('falls back to the parent, with a note, when the previous tip was not fetched', () => {
    const choice = chooseComparisonBase({ ...facts, before: BEFORE, event: 'push' });

    expect(choice.base).toBe(PARENT);
    expect(choice.note).toContain('not fetched');
  });

  test('falls back to the parent, with a note, after a force push', () => {
    const choice = chooseComparisonBase({ ...facts, before: BEFORE, beforeKnown: true, event: 'push' });

    expect(choice.base).toBe(PARENT);
    expect(choice.note).toContain('force push');
  });

  test('refuses any other event instead of guessing', () => {
    expect(() => chooseComparisonBase({ ...facts, event: 'schedule' })).toThrow(UnsupportedComparisonEvent);
  });
});

describe('closure-delta CLI', () => {
  test('measures a head given as a relative path and prints the gzip total', async () => {
    const root = await syntheticRoot();
    const expected = measureInitialClosure(path.join(root, 'web')).gzipBytes;
    const result = runCli(['--head', 'web'], root);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(`${expected.toLocaleString('en-US')} B gzip`);
  });

  test('compares two builds, appends the summary and reads the acceptance from the commit messages', async () => {
    const root = await syntheticRoot();
    const summaryFile = path.join(root, 'summary.md');
    const messagesFile = path.join(root, 'messages.txt');
    await writeFile(summaryFile, 'previous step\n');
    await writeFile(messagesFile, SQUASH_BODY);
    const result = runCli(
      [
        '--base',
        'web',
        '--head',
        'web',
        '--commit-messages',
        messagesFile,
        '--summary',
        summaryFile,
        '--base-note',
        '',
      ],
      root,
    );
    const summary = await readFile(summaryFile, 'utf8');

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('**Reported**: the first load changed by 0 B gzip');
    expect(summary.startsWith('previous step\n## Report first load')).toBe(true);
    expect(summary).not.toContain('Comparison base:');
  });

  test('fails, naming the missing file, when the base build cannot be measured', async () => {
    const root = await syntheticRoot();
    const result = runCli(['--base', 'missing-base', '--head', 'web'], root);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain('Base not measured');
    expect(result.stdout).toContain(path.join(root, 'missing-base'));
  });

  test('passes on a base it cannot measure when a commit carries a Bundle-Growth line', async () => {
    const root = await syntheticRoot();
    const messagesFile = path.join(root, 'messages.txt');
    await writeFile(messagesFile, SQUASH_BODY);
    const result = runCli(['--base', 'missing-base', '--head', 'web', '--commit-messages', messagesFile], root);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Base not measured');
    expect(result.stdout).toContain('lazy chart joins the overview');
  });

  test('fails without a summary on a head it cannot measure, even when a commit carries a Bundle-Growth line', async () => {
    const root = await syntheticRoot();
    const summaryFile = path.join(root, 'summary.md');
    const messagesFile = path.join(root, 'messages.txt');
    await writeFile(summaryFile, 'previous step\n');
    await writeFile(messagesFile, SQUASH_BODY);
    const result = runCli(
      ['--base', 'web', '--head', 'missing-head', '--commit-messages', messagesFile, '--summary', summaryFile],
      root,
    );

    expect(result.exitCode).not.toBe(0);
    expect(result.exitCode).not.toBe(2);
    expect(result.stderr).toContain(path.join(root, 'missing-head'));
    expect(result.stdout).not.toContain('Report first load');
    expect(await readFile(summaryFile, 'utf8')).toBe('previous step\n');
  });

  test('prints the chosen base in the GITHUB_OUTPUT format', async () => {
    const root = await syntheticRoot();
    const result = runCli(
      [
        'choose-base',
        '--event',
        'push',
        '--before',
        '0'.repeat(40),
        '--parent',
        PARENT,
        '--before-known',
        'false',
        '--before-ancestor',
        'false',
      ],
      root,
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual([
      `base=${PARENT}`,
      'note=the parent commit, because this is the first push of the branch.',
    ]);
  });

  test('exits 2 with the usage on a missing or unknown argument and on an unsupported event', async () => {
    const root = await syntheticRoot();
    const chooseBase = ['choose-base', '--before', '', '--parent', PARENT, '--before-known', 'false'];

    expect(runCli([], root).exitCode).toBe(2);
    expect(runCli(['--head', 'web', '--size-limit', '1'], root).exitCode).toBe(2);
    expect(runCli([...chooseBase, '--before-ancestor', 'false', '--event', 'schedule'], root).exitCode).toBe(2);
    expect(runCli([...chooseBase, '--before-ancestor', 'maybe', '--event', 'push'], root).stderr).toContain('Usage:');
  });

  test('exits 2 instead of measuring the current directory when --base or --head is empty', async () => {
    const root = await syntheticRoot();

    for (const args of [
      ['--head', 'web', '--base', ''],
      ['--head', '', '--base', 'web'],
      ['--head', ''],
    ]) {
      const result = runCli(args, root);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain('must not be empty');
    }
  });
});
