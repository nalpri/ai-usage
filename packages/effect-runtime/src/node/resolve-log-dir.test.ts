import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LogEnvironmentError } from './log-environment';
import { DISTINCT_REFUSED_VALUES, differencesBetweenRefusals } from './log-refusal.test-helper';
import { resolveWideEventLogDirectory } from './resolve-log-dir';

const withWorkspace = async (run: (root: string) => Promise<void>): Promise<void> => {
  const root = mkdtempSync(path.join(tmpdir(), 'resolve-log-dir-'));
  try {
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'ai-usage' }));
    mkdirSync(path.join(root, 'packages', 'nested'), { recursive: true });
    await run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

describe('wide-event log directory', () => {
  test('uses an absolute AI_USAGE_LOG_DIR as given', async () => {
    await withWorkspace(async (root) => {
      const absolute = path.join(root, 'elsewhere', 'logs');
      expect(await resolveWideEventLogDirectory({ AI_USAGE_LOG_DIR: absolute }, root)).toBe(absolute);
    });
  });

  test('uses logs/ of the enclosing workspace when AI_USAGE_LOG_DIR is unset', async () => {
    await withWorkspace(async (root) => {
      expect(await resolveWideEventLogDirectory({}, path.join(root, 'packages', 'nested'))).toBe(
        path.join(root, 'logs'),
      );
    });
  });

  test('refuses a relative or empty AI_USAGE_LOG_DIR with a typed error naming the variable, never the value', async () => {
    await withWorkspace(async (root) => {
      const texts: string[] = [];
      const sentinel = 'sentinel-7f3a';
      for (const value of ['relative/logs', 'logs', './logs', '', sentinel]) {
        const refused = await resolveWideEventLogDirectory({ AI_USAGE_LOG_DIR: value }, root).then(
          () => undefined,
          (failure: unknown) => failure,
        );
        expect(refused).toBeInstanceOf(LogEnvironmentError);
        const error = refused as LogEnvironmentError;
        expect(error.variable).toBe('AI_USAGE_LOG_DIR');
        expect(error.message).toBe('AI_USAGE_LOG_DIR must be unset or an absolute path.');
        expect(error.issues.length).toBeGreaterThan(0);
        texts.push(JSON.stringify({ issues: error.issues, message: error.message }));
      }
      // The refusal is the same whatever the value, so it cannot carry it.
      expect(new Set(texts).size).toBe(1);
      expect(texts[0]).not.toContain('sentinel');
      expect(texts[0]).not.toContain('relative');
      const [first, second] = await Promise.all(
        DISTINCT_REFUSED_VALUES.map((value) =>
          resolveWideEventLogDirectory({ AI_USAGE_LOG_DIR: value }, root).then(
            () => undefined,
            (failure: unknown) => failure,
          ),
        ),
      );
      expect(differencesBetweenRefusals(first, second)).toEqual([]);
    });
  });
});
