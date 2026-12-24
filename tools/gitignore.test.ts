import { expect, test } from 'bun:test';
import path from 'node:path';
import { fixtureEnvironment } from './git-fixture.test-helper';

const repositoryRoot = path.resolve(import.meta.dir, '..');

/** By the rules of the repository alone, whatever the machine ignores. */
const isIgnored = (file: string): boolean =>
  Bun.spawnSync(['git', '-c', 'core.excludesFile=/dev/null', 'check-ignore', '--no-index', '--quiet', file], {
    cwd: repositoryRoot,
    env: fixtureEnvironment(),
  }).exitCode === 0;

test.each([
  'ai-usage-reports/report.html',
  // Exports of the retired HTML report can hold private history, wherever they were written.
  'docs/archive/ai-usage-reports/report.html',
  'crates/ai-usage-domain/ai-usage-reports/report.html',
  'target/release/ai-usage',
  'packages/api-client/generated/quota.ts',
])('%s stays out of Git', (file) => {
  expect(isIgnored(file)).toBe(true);
});

test.each(['Cargo.lock', 'crates/ai-usage-reports/src/lib.rs'])('%s can be committed', (file) => {
  expect(isIgnored(file)).toBe(false);
});
