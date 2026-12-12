import { describe, expect, test } from 'bun:test';
import { canonicalInstantFromDate } from '@ai-usage/report-core/canonical-instant';
import type { WorkAttentionCoverage } from '@ai-usage/report-core/work-attention';
import { workCoverageItems, workCoverageSummary } from './work-coverage-model';

const READ_AT = canonicalInstantFromDate(new Date('2026-06-05T10:00:00.000Z'));

const nominal: WorkAttentionCoverage = {
  checkouts: { failed: 0, lastRunAt: READ_AT, observed: 2 },
  codexSessions: { campaignsInWindow: 3, campaignsRead: 3 },
  desktopSessions: {
    collectedAt: READ_AT,
    filesParsed: 10,
    filesSeen: 10,
    refusedRows: 0,
    sessionsRead: 4,
    sessionsStored: 4,
    truncated: false,
    unsupported: 0,
  },
  jira: { disabled: false, failed: 0, lastRunAt: READ_AT, observed: 1, reason: null },
  pullRequests: { disabled: false, failed: 0, lastRunAt: READ_AT, observed: 2 },
  sessions: { joined: 4, revision: 'revision-1', unmatched: 0 },
  window: { excludedRoots: 0, sinceDays: 30 },
};

// The nominal read shows every Codex campaign in its window.
const NOMINAL_CODEX_ROOTS_SHOWN = 3;

const attentionKeys = (
  coverage: WorkAttentionCoverage,
  checkoutsUnread: string | null = null,
  codexRootsShown = NOMINAL_CODEX_ROOTS_SHOWN,
): readonly string[] =>
  workCoverageItems(coverage, checkoutsUnread, codexRootsShown)
    .filter(({ attention }) => attention)
    .map(({ key }) => key);

describe('Work coverage items', () => {
  test('lists every source in a stable order and needs no attention when each one read normally', () => {
    const items = workCoverageItems(nominal, null, NOMINAL_CODEX_ROOTS_SHOWN);
    expect(items.map(({ key }) => key)).toEqual([
      'claude-desktop',
      'codex',
      'other',
      'pull-requests',
      'checkouts',
      'jira',
    ]);
    expect(attentionKeys(nominal)).toEqual([]);
    expect(workCoverageSummary(items)).toBe('Coverage · 5 sources read normally');
  });

  test('a Jira failure is the only item that needs attention', () => {
    const coverage = { ...nominal, jira: { ...nominal.jira, failed: 1 } };
    expect(attentionKeys(coverage)).toEqual(['jira']);
    expect(workCoverageSummary(workCoverageItems(coverage, null, NOMINAL_CODEX_ROOTS_SHOWN))).toBe(
      'Coverage · 4 sources read normally',
    );
  });

  test('an unobserved or partly read Desktop registry needs attention', () => {
    const desktop = nominal.desktopSessions;
    for (const desktopSessions of [
      { ...desktop, collectedAt: null },
      { ...desktop, sessionsRead: 3 },
      { ...desktop, truncated: true },
      { ...desktop, refusedRows: 1 },
      { ...desktop, unsupported: 1 },
      { ...desktop, filesParsed: 9 },
    ]) {
      expect(attentionKeys({ ...nominal, desktopSessions })).toEqual(['claude-desktop']);
    }
  });

  test('disabled observations need attention, with or without a recorded reason', () => {
    expect(attentionKeys({ ...nominal, pullRequests: { ...nominal.pullRequests, disabled: true } })).toEqual([
      'pull-requests',
    ]);
    expect(attentionKeys({ ...nominal, jira: { ...nominal.jira, disabled: true, reason: null } })).toEqual(['jira']);
    expect(
      attentionKeys({ ...nominal, jira: { ...nominal.jira, disabled: true, reason: 'acli not installed' } }),
    ).toEqual(['jira']);
  });

  test('an unobserved producer, a failed read or an unread checkout needs attention', () => {
    expect(attentionKeys({ ...nominal, pullRequests: { ...nominal.pullRequests, lastRunAt: null } })).toEqual([
      'pull-requests',
    ]);
    expect(attentionKeys({ ...nominal, pullRequests: { ...nominal.pullRequests, failed: 2 } })).toEqual([
      'pull-requests',
    ]);
    expect(attentionKeys({ ...nominal, checkouts: { ...nominal.checkouts, failed: 1 } })).toEqual(['checkouts']);
    expect(attentionKeys({ ...nominal, checkouts: { ...nominal.checkouts, lastRunAt: null } })).toEqual(['checkouts']);
    expect(attentionKeys(nominal, 'of the checkouts the roots shown name: 1 gone')).toEqual(['checkouts']);
    expect(attentionKeys({ ...nominal, jira: { ...nominal.jira, lastRunAt: null } })).toEqual(['jira']);
  });

  test('Codex needs attention without a served revision or when the read bound left campaigns out', () => {
    expect(attentionKeys({ ...nominal, sessions: { ...nominal.sessions, revision: null } })).toEqual(['codex']);
    expect(attentionKeys({ ...nominal, codexSessions: { campaignsInWindow: 5, campaignsRead: 3 } })).toEqual(['codex']);
  });

  test('Codex needs attention when the page limit left read campaigns off the page', () => {
    // Every campaign in the window was read, but the page shows none or only some of them.
    expect(attentionKeys(nominal, null, 0)).toEqual(['codex']);
    expect(attentionKeys(nominal, null, 2)).toEqual(['codex']);
    // No campaign in the window: nothing is missing from the page.
    expect(attentionKeys({ ...nominal, codexSessions: { campaignsInWindow: 0, campaignsRead: 0 } }, null, 0)).toEqual(
      [],
    );
  });

  test('counts one source in the singular, and never the harnesses it does not read', () => {
    const coverage: WorkAttentionCoverage = {
      ...nominal,
      checkouts: { ...nominal.checkouts, failed: 1 },
      desktopSessions: { ...nominal.desktopSessions, collectedAt: null },
      jira: { ...nominal.jira, failed: 1 },
      pullRequests: { ...nominal.pullRequests, failed: 1 },
    };
    expect(workCoverageSummary(workCoverageItems(coverage, null, NOMINAL_CODEX_ROOTS_SHOWN))).toBe(
      'Coverage · 1 source read normally',
    );
  });
});
