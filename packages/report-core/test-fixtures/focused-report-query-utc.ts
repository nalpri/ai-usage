import { focusedReportQueryCharacterizationCases } from '../src/focused-report-query.characterization.test-fixture';
import { outcomesOf } from '../src/parser-characterization.test-fixture';

// The projection uses host midnights for buckets, records and range totals. Run only the
// inputs in their recorded calendar, without changing TZ for any other test in this process.
export const focusedReportOutcomesInUtc = (): unknown => {
  const child = Bun.spawnSync([process.execPath, '--no-env-file', import.meta.path], {
    env: { TZ: 'UTC' },
    maxBuffer: 2 * 1024 * 1024,
    stderr: 'pipe',
    timeout: 30_000,
  });
  if (!child.success) {
    throw new Error(`UTC focused report fixture failed (${child.signalCode ?? child.exitCode}): ${child.stderr}`);
  }
  // The parent compares every key and value, including missing and unexpected cases.
  return JSON.parse(child.stdout.toString());
};

if (import.meta.main) {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (zone !== 'UTC') {
    throw new Error(`Expected the UTC reference calendar, received ${zone}`);
  }
  console.log(JSON.stringify(outcomesOf(focusedReportQueryCharacterizationCases())));
}
