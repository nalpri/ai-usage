import { sourceLabel } from '@ai-usage/report-core/snapshot';
import type { Row } from '@ai-usage/report-core/types';
import {
  usageRowActiveDate,
  usageRowApiPriceMeasurement,
  usageRowLineDelta,
  usageRowSessionLabel,
} from '@ai-usage/report-core/usage-row';
import { clr, costStyle, harnessColor, id, provColor } from './colors';
import { fmtDate, fmtDur, fmtNum, pad, trunc } from './format';

interface Col {
  c: (r: Row) => (s: string) => string;
  f: (r: Row) => string;
  h: string;
  r: boolean;
  w: number;
}

/**
 * One session's API value in the analytics notation (`analytics.ts`): exact, a known subtotal
 * marked `≥` when one of its models has no price, `?` when nothing of it is priced.
 */
const fmtCost = (r: Row) => {
  if (r.usageUnavailable) {
    return 'n/a';
  }
  const measurement = usageRowApiPriceMeasurement(r);
  if (measurement.state !== 'partially measured') {
    return `$${measurement.knownCost.toFixed(2)}`;
  }
  return measurement.knownCost > 0 ? `≥ $${measurement.knownCost.toFixed(2)}` : '?';
};

const fmtTokens = (r: Row, value: number) => (r.usageUnavailable ? 'n/a' : fmtNum(value));

const fmtDelta = (r: Row) => {
  const delta = usageRowLineDelta(r);
  if (!delta.present || delta.total === 0) {
    return '';
  }
  return `+${fmtNum(delta.added)}/-${fmtNum(delta.deleted)}`;
};

const fmtRtkSaved = (r: Row) => {
  if (!(r.rtkSavedTokens && r.rtkInputTokens)) {
    return '';
  }
  const pct = (r.rtkSavedTokens / r.rtkInputTokens) * 100;
  return `${pct.toFixed(pct >= 10 ? 0 : 1)}%`;
};

/** Narrowest `$API` column; it grows to the widest cell so no dollar figure loses a digit. */
const MIN_COST_WIDTH = 10;

export const renderTable = (rows: Row[], wide = false) => {
  const costWidth = rows.reduce((width, r) => Math.max(width, fmtCost(r).length), MIN_COST_WIDTH);
  const cols: Col[] = [
    {
      h: 'Date',
      f: (r) => fmtDate(usageRowActiveDate(r)),
      w: 16,
      r: false,
      c: () => clr.grey,
    },
    {
      h: 'Harness',
      f: (r) => r.harness,
      w: 11,
      r: false,
      c: (r) => harnessColor(r.harness),
    },
    {
      h: 'Provider',
      f: (r) => r.provider,
      w: 16,
      r: false,
      c: (r) => provColor(r.provider),
    },
    { h: 'Model', f: (r) => (r.models?.length ? r.models.join('+') : r.model), w: 20, r: false, c: () => clr.cyan },
    { h: 'Project', f: (r) => r.project, w: 14, r: false, c: () => clr.dim },
    { h: 'In', f: (r) => fmtTokens(r, r.tokIn), w: 7, r: true, c: () => id },
    { h: 'Out', f: (r) => fmtTokens(r, r.tokOut), w: 7, r: true, c: () => id },
    { h: 'CacheR', f: (r) => fmtTokens(r, r.tokCr), w: 8, r: true, c: () => clr.dim },
    ...(wide
      ? []
      : [
          {
            h: 'CacheW',
            f: (r: Row) => fmtTokens(r, r.tokCw),
            w: 7,
            r: true,
            c: () => clr.dim,
          },
        ]),
    ...(wide
      ? [
          {
            h: 'Machine',
            f: (r: Row) => sourceLabel(r),
            w: 12,
            r: false,
            c: () => clr.dim,
          },
        ]
      : []),
    { h: '$API', f: fmtCost, w: costWidth, r: true, c: (r) => costStyle(r) },
    { h: 'RTK', f: fmtRtkSaved, w: 8, r: true, c: () => clr.green },
    ...(wide
      ? ([
          {
            h: 'Dur',
            f: (r: Row) => fmtDur(r.durationMs),
            w: 6,
            r: true,
            c: () => clr.grey,
          },
          {
            h: 'Trn',
            f: (r: Row) => (r.turns ? String(r.turns) : ''),
            w: 4,
            r: true,
            c: () => clr.dim,
          },
          {
            h: 'Tool',
            f: (r: Row) => (r.tools ? String(r.tools) : ''),
            w: 5,
            r: true,
            c: () => clr.dim,
          },
          { h: '±Lines', f: fmtDelta, w: 15, r: true, c: () => clr.green },
        ] as Col[])
      : []),
    {
      h: 'Session',
      f: usageRowSessionLabel,
      w: 34,
      r: false,
      c: (r) => (r.partial || r.subagent || r.usageUnavailable || r.ambiguous ? clr.dim : id),
    },
  ];
  const header = clr.bold(cols.map((col) => pad(col.h, col.w, col.r)).join('  '));
  const sep = clr.grey('─'.repeat(cols.reduce((a, col) => a + col.w + 2, -2)));
  const lines = rows.map((r) => cols.map((col) => col.c(r)(pad(trunc(col.f(r), col.w), col.w, col.r))).join('  '));
  return [header, sep, ...lines].join('\n');
};
