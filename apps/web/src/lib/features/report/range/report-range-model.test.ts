import { describe, expect, test } from 'bun:test';
import {
  brushAxisTicks,
  customRangeFromIndexes,
  decideReportBrushAddress,
  decideReportBrushLanding,
  type ReportBrushAddressDecision,
  type ReportBrushHolding,
  rangeBounds,
  reportBrushPendingAfter,
  reportBrushRangeKey,
  reportRangeEditKey,
  reportRangePointerFinishType,
  reportRangeProjection,
  resolveTimelineGranularity,
  validateCustomRangeInputs,
  widerReportRange,
} from './report-range-model';

const generatedAt = new Date('2026-06-11T12:00:00.000Z');
const domain = { first: '2026-05-01', last: '2026-06-11' } as const;

describe('report range projection', () => {
  test('uses one edit key regardless of producer property order', () => {
    expect(reportRangeEditKey({ mode: 'custom', from: '2026-05-20', to: '2026-06-08' })).toBe(
      reportRangeEditKey({ from: '2026-05-20', mode: 'custom', to: '2026-06-08' }),
    );
  });

  test('projects the shared 30-day report range onto the chart domain', () => {
    const projection = reportRangeProjection({ mode: '30d' }, generatedAt, domain);

    expect(projection.displayFrom).toBe('May 12, 2026');
    expect(projection.displayTo).toBe('Jun 11, 2026');
    expect(projection.summary).toBe('May 12 → Jun 11, 2026 · 31 days');
    expect(projection.selectionIndexes).toEqual([11, 41]);
    expect(projection.dayCount).toBe(projection.selectionIndexes[1] - projection.selectionIndexes[0] + 1);
  });

  test('projects the 90-day preset without changing the 30-day default', () => {
    const projection = reportRangeProjection({ mode: '90d' }, generatedAt, domain);

    expect(projection.displayFrom).toBe('Mar 13, 2026');
    expect(projection.displayTo).toBe('Jun 11, 2026');
    expect(projection.summary).toBe('Mar 13 → Jun 11, 2026 · 91 days');
    expect(projection.selectionIndexes).toEqual([0, 90]);
  });

  test('preserves the unpadded Solid start-day summary', () => {
    const projection = reportRangeProjection({ mode: '30d' }, new Date('2026-07-03T12:00:00.000Z'), {
      first: '2026-06-01',
      last: '2026-07-03',
    });

    expect(projection.summary).toBe('Jun 3 → Jul 03, 2026 · 31 days');
  });

  test('counts every selected calendar day inclusively', () => {
    const today = reportRangeProjection({ mode: 'today' }, generatedAt, domain);
    const sameDay = reportRangeProjection(
      { from: '2026-06-11', mode: 'custom', to: '2026-06-11' },
      generatedAt,
      domain,
    );
    const twelveDays = reportRangeProjection(
      { from: '2026-05-25', mode: 'custom', to: '2026-06-05' },
      generatedAt,
      domain,
    );

    expect(today.summary).toEndWith('· 1 day');
    expect(today.dayCount).toBe(1);
    expect(sameDay.summary).toEndWith('· 1 day');
    expect(twelveDays.summary).toEndWith('· 12 days');
  });

  test('keeps open bounds ordered when their explicit endpoint falls outside the data domain', () => {
    const untilBeforeDomain = reportRangeProjection({ mode: 'custom', to: '2025-01-01' }, generatedAt, domain);
    const fromAfterGeneration = reportRangeProjection({ from: '2027-01-01', mode: 'custom' }, generatedAt, domain);

    expect(untilBeforeDomain.summary).toBe('Jan 1 → Jan 01, 2025 · 1 day');
    expect(fromAfterGeneration.summary).toBe('Jan 1 → Jan 01, 2027 · 1 day');
    for (const projection of [untilBeforeDomain, fromAfterGeneration]) {
      expect(projection.dayCount).toBe(1);
      expect(projection.dayCount).toBe(projection.selectionIndexes[1] - projection.selectionIndexes[0] + 1);
    }
  });

  test('resolves automatic timeline intervals from the inclusive day count', () => {
    expect(resolveTimelineGranularity('day', 731)).toBe('day');
    expect(resolveTimelineGranularity('week', 1)).toBe('week');
    expect(resolveTimelineGranularity('month', 1)).toBe('month');
    for (const days of [1, 91, 120]) {
      expect(resolveTimelineGranularity('auto', days)).toBe('day');
    }
    for (const days of [121, 439, 730]) {
      expect(resolveTimelineGranularity('auto', days)).toBe('week');
    }
    expect(resolveTimelineGranularity('auto', 731)).toBe('month');
  });

  test('keeps a canonical preset range when filtered data has a sparse domain', () => {
    const projection = reportRangeProjection({ mode: '7d' }, generatedAt, {
      first: '2026-06-11T09:42:00.000Z',
      last: '2026-06-11T09:42:00.000Z',
    });

    expect(projection.maxIndex).toBe(7);
    expect(projection.selectionIndexes).toEqual([0, 7]);
    expect(projection.displayFrom).toBe('Jun 04, 2026');
    expect(projection.displayTo).toBe('Jun 11, 2026');
  });

  test('labels short brush domains by day and longer domains at month boundaries', () => {
    const monthTicks = brushAxisTicks(new Date(2026, 3, 12), 60);
    expect(monthTicks.map(({ index, label }) => ({ index, label }))).toEqual([
      { index: 19, label: 'May' },
      { index: 50, label: 'Jun' },
    ]);
    expect(monthTicks[0]?.pct).toBeCloseTo((19 / 60) * 100);

    const dayTicks = brushAxisTicks(new Date(2026, 5, 4), 7);
    expect(dayTicks).toHaveLength(8);
    expect(dayTicks.map((tick) => tick.label)).toEqual(['Jun 4', '5', '6', '7', '8', '9', '10', '11']);
    const fortnightTicks = brushAxisTicks(new Date(2026, 5, 26), 13);
    expect(fortnightTicks.length).toBeGreaterThan(0);
    expect(fortnightTicks.some((tick) => tick.label === 'Jul 1')).toBeTrue();
    expect(brushAxisTicks(new Date(2026, 5, 4), 8).length).toBeGreaterThan(0);
    expect(brushAxisTicks(new Date(2026, 5, 4), 0)).toEqual([]);
  });

  test('thins long brush axes and keeps the year on January', () => {
    const ticks = brushAxisTicks(new Date(2025, 5, 10), 439);
    expect(ticks.length).toBeLessThanOrEqual(8);
    expect(ticks.some((tick) => tick.label === 'Jan ’26')).toBeTrue();
  });

  test('normalizes report query bounds to the calendar days shown by the control', () => {
    const bounds = rangeBounds({ mode: '30d' }, generatedAt);

    expect(bounds.from?.getHours()).toBe(0);
    expect(bounds.from?.getMinutes()).toBe(0);
    expect(bounds.from?.getDate()).toBe(12);
  });

  test('accepts the focused report ISO date domain for the all-time range', () => {
    const projection = reportRangeProjection({ mode: 'all' }, generatedAt, {
      first: '2026-04-12T10:05:00.000Z',
      last: '2026-06-11T09:42:00.000Z',
    });

    expect(projection.displayFrom).toBe('Apr 12, 2026');
    expect(projection.displayTo).toBe('Jun 11, 2026');
  });

  test('falls back safely for invalid canonical and timestamp domain dates', () => {
    const projection = reportRangeProjection({ mode: 'all' }, generatedAt, {
      first: '2026-02-31',
      last: 'not-a-date',
    });

    expect(projection.displayFrom).toBe('May 12, 2026');
    expect(projection.displayTo).toBe('Jun 11, 2026');
  });

  test('rejects invalid or reversed text ranges without mutating state', () => {
    expect(validateCustomRangeInputs('not-a-date', '2026-06-11')).toEqual({
      invalidField: 'from',
      message: 'Enter a valid From date (YYYY-MM-DD).',
      status: 'invalid',
    });
    expect(validateCustomRangeInputs('2026-06-10', 'not-a-date')).toEqual({
      invalidField: 'to',
      message: 'Enter a valid To date (YYYY-MM-DD).',
      status: 'invalid',
    });
    expect(validateCustomRangeInputs('2026-06-12', '2026-06-11')).toEqual({
      invalidField: 'range',
      message: 'From date must be on or before To date.',
      status: 'invalid',
    });
    expect(validateCustomRangeInputs('2026-06-10', '2026-06-11')).toEqual({
      range: { from: '2026-06-10', mode: 'custom', to: '2026-06-11' },
      status: 'valid',
    });
  });

  test('turns chart selection indexes into one canonical report range', () => {
    const projection = reportRangeProjection({ mode: 'all' }, generatedAt, domain);
    expect(customRangeFromIndexes(projection, [4, 9])).toEqual({
      from: '2026-05-05',
      mode: 'custom',
      to: '2026-05-10',
    });
  });
});

describe('report range DOM adapter cleanup', () => {
  test('maps every pointer termination to the shared state transition', () => {
    expect(reportRangePointerFinishType('pointerup')).toBe('pointerEnd');
    expect(reportRangePointerFinishType('pointercancel')).toBe('pointerCancel');
    expect(reportRangePointerFinishType('lostpointercapture')).toBe('pointerCaptureLost');
  });
});

describe('the address decision of a range brush', () => {
  // Range keys: R0 is the address the brush last synchronized; R1 and R2 are ranges it stands on
  // (committed by it or adopted from the other brush) whose navigation has not landed yet.
  const R0 = 'R0';
  const R1 = 'R1';
  const R2 = 'R2';
  const RX = 'RX';
  const WEEK = 'week';
  const DAY = 'day';
  const acknowledge = (pendingRangeKeys: readonly string[]): ReportBrushAddressDecision => ({
    pendingRangeKeys,
    type: 'acknowledge',
  });
  const rows: readonly {
    readonly address: { readonly optionsKey: string; readonly rangeKey: string };
    readonly decision: ReportBrushAddressDecision;
    readonly held: Omit<ReportBrushHolding, 'gesture' | 'superseded'> & { readonly superseded?: boolean };
    readonly name: string;
  }[] = [
    {
      address: { optionsKey: WEEK, rangeKey: R0 },
      decision: { type: 'none' },
      held: { optionsKey: WEEK, pendingRangeKeys: [], rangeKey: R0 },
      name: 'address unchanged',
    },
    {
      address: { optionsKey: WEEK, rangeKey: R0 },
      decision: { type: 'none' },
      held: { optionsKey: WEEK, pendingRangeKeys: [R1], rangeKey: R0 },
      name: 'address unchanged while an adopted range is on its way',
    },
    {
      address: { optionsKey: DAY, rangeKey: R0 },
      decision: { type: 'apply-options' },
      held: { optionsKey: WEEK, pendingRangeKeys: [], rangeKey: R0 },
      name: 'options changed only',
    },
    {
      address: { optionsKey: DAY, rangeKey: R0 },
      decision: { type: 'apply-options' },
      held: { optionsKey: WEEK, pendingRangeKeys: [R1], rangeKey: R0 },
      name: 'options changed only while an adopted range is on its way',
    },
    {
      address: { optionsKey: WEEK, rangeKey: RX },
      decision: { type: 'replace' },
      held: { optionsKey: WEEK, pendingRangeKeys: [], rangeKey: R0 },
      name: 'range changed only (Back, a link)',
    },
    {
      address: { optionsKey: DAY, rangeKey: RX },
      decision: { type: 'replace' },
      held: { optionsKey: WEEK, pendingRangeKeys: [], rangeKey: R0 },
      name: 'range and options changed',
    },
    {
      address: { optionsKey: WEEK, rangeKey: R1 },
      decision: acknowledge([]),
      held: { optionsKey: WEEK, pendingRangeKeys: [R1], rangeKey: R0 },
      name: 'the adopted range lands with the same options',
    },
    {
      address: { optionsKey: DAY, rangeKey: R1 },
      decision: acknowledge([]),
      held: { optionsKey: WEEK, pendingRangeKeys: [R1], rangeKey: R0 },
      name: 'the adopted range lands with other options (Auto recomputed the interval)',
    },
    {
      address: { optionsKey: DAY, rangeKey: R1 },
      decision: acknowledge([R2]),
      held: { optionsKey: WEEK, pendingRangeKeys: [R1, R2], rangeKey: R0 },
      name: 'the adopted range lands with other options after a later gesture of this brush',
    },
    {
      address: { optionsKey: WEEK, rangeKey: R1 },
      decision: acknowledge([R2]),
      held: { optionsKey: WEEK, pendingRangeKeys: [R1, R2], rangeKey: R0 },
      name: 'an earlier commit of this brush lands while its later one is on its way',
    },
    {
      address: { optionsKey: WEEK, rangeKey: R2 },
      decision: acknowledge([]),
      held: { optionsKey: WEEK, pendingRangeKeys: [R1, R2], rangeKey: R0 },
      name: 'the latest range lands after an earlier one was superseded',
    },
    {
      address: { optionsKey: WEEK, rangeKey: RX },
      decision: { type: 'replace' },
      held: { optionsKey: WEEK, pendingRangeKeys: [R1, R2], rangeKey: R0 },
      name: 'the address lands on a range neither held nor adopted',
    },
    {
      address: { optionsKey: WEEK, rangeKey: R0 },
      decision: { type: 'replace' },
      held: { optionsKey: WEEK, pendingRangeKeys: [], rangeKey: R0, superseded: true },
      name: 'a history traversal lands on the range held before an aborted commit or adoption',
    },
    {
      address: { optionsKey: DAY, rangeKey: R0 },
      decision: { type: 'replace' },
      held: { optionsKey: WEEK, pendingRangeKeys: [], rangeKey: R0, superseded: true },
      name: 'a history traversal lands on the held range with other options',
    },
    {
      address: { optionsKey: WEEK, rangeKey: R1 },
      decision: { type: 'replace' },
      held: { optionsKey: WEEK, pendingRangeKeys: [R1], rangeKey: R0, superseded: true },
      name: 'a history traversal lands on a range still listed as on its way',
    },
  ];

  for (const row of rows) {
    test(`idle: ${row.name}`, () => {
      expect(decideReportBrushAddress({ superseded: false, ...row.held, gesture: false }, row.address)).toEqual(
        row.decision,
      );
    });

    test(`during a gesture: ${row.name}`, () => {
      const expected: ReportBrushAddressDecision = row.decision.type === 'none' ? row.decision : { type: 'wait' };
      expect(decideReportBrushAddress({ superseded: false, ...row.held, gesture: true }, row.address)).toEqual(
        expected,
      );
    });
  }

  test('idle: a pending list that holds the same range twice lands on its last entry', () => {
    // Committed R1, then R2, then R1 again: the address reaching R1 supersedes everything before the
    // last R1, so nothing is left on its way.
    expect(
      decideReportBrushAddress(
        { gesture: false, optionsKey: WEEK, pendingRangeKeys: [R1, R2, R1], rangeKey: R0, superseded: false },
        { optionsKey: WEEK, rangeKey: R1 },
      ),
    ).toEqual(acknowledge([]));
  });

  test('idle: a pending range equal to the held one lands with other options', () => {
    // A range back to R0 was sent while R1 was on its way: R0 landing is that range, not an options change.
    expect(
      decideReportBrushAddress(
        { gesture: false, optionsKey: WEEK, pendingRangeKeys: [R1, R0], rangeKey: R0, superseded: false },
        { optionsKey: DAY, rangeKey: R0 },
      ),
    ).toEqual(acknowledge([]));
  });

  test('a range key changes when the first day of the domain moves and the number of days does not', () => {
    // All time selects the whole domain, so its selection indexes stay [0, last] on both domains.
    const allTime = { mode: 'all' } as const;
    const moved = { first: '2026-05-04', last: '2026-06-14' } as const;
    const before = reportRangeProjection(allTime, generatedAt, domain);
    const after = reportRangeProjection(allTime, generatedAt, moved);
    expect(after.maxIndex).toBe(before.maxIndex);
    expect(after.selectionIndexes).toEqual(before.selectionIndexes);
    expect(reportBrushRangeKey(allTime, after)).not.toBe(reportBrushRangeKey(allTime, before));
  });

  test('a range key changes when the selection moves on the same domain scale', () => {
    // Given the range, the first day and the number of days, a domain change fixes the selection
    // indexes; a relative preset read at a later generation day moves them on the same scale.
    const lastWeek = { mode: '7d' } as const;
    const before = reportRangeProjection(lastWeek, new Date('2026-06-10T12:00:00.000Z'), domain);
    const after = reportRangeProjection(lastWeek, generatedAt, domain);
    expect(after.domainFirst).toEqual(before.domainFirst);
    expect(after.maxIndex).toBe(before.maxIndex);
    expect(after.selectionIndexes).not.toEqual(before.selectionIndexes);
    expect(reportBrushRangeKey(lastWeek, after)).not.toBe(reportBrushRangeKey(lastWeek, before));
  });

  describe('a pending entry stands for a navigation that was sent', () => {
    const addressRange = { from: '2026-05-10', mode: 'custom', to: '2026-05-31' } as const;
    const committedRange = { from: '2026-05-10', mode: 'custom', to: '2026-06-03' } as const;
    const keyOf = (range: Parameters<typeof reportRangeEditKey>[0]): string =>
      reportBrushRangeKey(range, reportRangeProjection(range, generatedAt, domain));
    const sent = { range: committedRange, rangeKey: keyOf(committedRange), sent: true };
    const backToTheAddress = { range: addressRange, rangeKey: keyOf(addressRange), sent: false };

    test('a commit to another range than the address is waited for', () => {
      expect(reportBrushPendingAfter([], sent, addressRange)).toEqual([sent.rangeKey]);
    });

    test('a commit the navigation layer did not send is not waited for, whatever range it names', () => {
      expect(reportBrushPendingAfter([], { ...sent, sent: false }, addressRange)).toEqual([]);
    });

    test('a commit back to the address range that was sent supersedes every range before it', () => {
      // The page is heading to the committed range, so the commit back to the address range is sent
      // and aborts the one on its way. Its landing changes no range key, so the brush waits for nothing.
      const pendingRangeKeys = reportBrushPendingAfter(
        reportBrushPendingAfter([], sent, addressRange),
        { ...backToTheAddress, sent: true },
        addressRange,
      );
      expect(pendingRangeKeys).toEqual([]);
      // A later range on its way is waited for alone, and the aborted one landing is a replace.
      const later = { from: '2026-05-10', mode: 'custom', to: '2026-06-06' } as const;
      const afterLater = reportBrushPendingAfter(
        pendingRangeKeys,
        { range: later, rangeKey: keyOf(later), sent: true },
        addressRange,
      );
      expect(afterLater).toEqual([keyOf(later)]);
      expect(
        decideReportBrushAddress(
          {
            gesture: false,
            optionsKey: '',
            pendingRangeKeys: afterLater,
            rangeKey: keyOf(addressRange),
            superseded: false,
          },
          { optionsKey: '', rangeKey: sent.rangeKey },
        ),
      ).toEqual({ type: 'replace' });
    });

    test('a commit that was not sent with nothing pending leaves nothing pending', () => {
      expect(reportBrushPendingAfter([], backToTheAddress, addressRange)).toEqual([]);
    });

    test('a commit that was not sent while another is pending: that other landing shows the address', () => {
      const pendingRangeKeys = reportBrushPendingAfter(
        reportBrushPendingAfter([], sent, addressRange),
        backToTheAddress,
        addressRange,
      );
      expect(pendingRangeKeys).toEqual([sent.rangeKey]);
      // Acknowledged with nothing left on its way: the brush draws the address range.
      expect(
        decideReportBrushAddress(
          { gesture: false, optionsKey: '', pendingRangeKeys, rangeKey: keyOf(addressRange), superseded: false },
          { optionsKey: '', rangeKey: sent.rangeKey },
        ),
      ).toEqual(acknowledge([]));
    });
  });

  describe('a landing aborts every pending range it does not name', () => {
    // Any navigation that lands was the last one started: a link, a sort or a filter built from the
    // address before a brush range landed aborted that range, and lands on a range none of them names.
    const holding = (overrides: Partial<ReportBrushHolding>): ReportBrushHolding => ({
      gesture: false,
      optionsKey: WEEK,
      pendingRangeKeys: [R1],
      rangeKey: R0,
      superseded: false,
      ...overrides,
    });

    test('nothing pending: nothing to abort', () => {
      expect(decideReportBrushLanding(holding({ pendingRangeKeys: [] }), { optionsKey: WEEK, rangeKey: R0 })).toEqual({
        type: 'none',
      });
    });

    test('the landing names a pending range: the address decision acknowledges it', () => {
      expect(
        decideReportBrushLanding(holding({ pendingRangeKeys: [R1, R2] }), { optionsKey: WEEK, rangeKey: R2 }),
      ).toEqual({ type: 'none' });
      expect(
        decideReportBrushLanding(holding({ gesture: true, pendingRangeKeys: [R1, R2] }), {
          optionsKey: WEEK,
          rangeKey: R1,
        }),
      ).toEqual({ type: 'none' });
    });

    test('idle: a landing on the synchronized range and options shows the address', () => {
      expect(decideReportBrushLanding(holding({}), { optionsKey: WEEK, rangeKey: R0 })).toEqual({ type: 'replace' });
    });

    test('idle: a landing on the synchronized range with other options shows the address', () => {
      expect(decideReportBrushLanding(holding({}), { optionsKey: DAY, rangeKey: R0 })).toEqual({ type: 'replace' });
    });

    test('idle: a landing on a range neither synchronized nor pending shows the address', () => {
      expect(
        decideReportBrushLanding(holding({ pendingRangeKeys: [R1, R2] }), { optionsKey: WEEK, rangeKey: RX }),
      ).toEqual({ type: 'replace' });
    });

    test('during a gesture: the aborted ranges are no longer waited for and the gesture goes on', () => {
      expect(decideReportBrushLanding(holding({ gesture: true }), { optionsKey: WEEK, rangeKey: R0 })).toEqual({
        type: 'drop-pending',
      });
    });

    test('during a gesture: a history traversal that aborted what was on its way lands like a link', () => {
      // The traversal emptied the pending list when it started; its landing still supersedes what the
      // brush draws, so the gesture goes on over the address it lands on.
      expect(
        decideReportBrushLanding(holding({ gesture: true, pendingRangeKeys: [], superseded: true }), {
          optionsKey: WEEK,
          rangeKey: RX,
        }),
      ).toEqual({ type: 'drop-pending' });
    });

    test('idle: a history traversal lands on the address decision, which already showed the address', () => {
      expect(
        decideReportBrushLanding(holding({ pendingRangeKeys: [], superseded: true }), {
          optionsKey: WEEK,
          rangeKey: RX,
        }),
      ).toEqual({ type: 'none' });
    });

    test('after a drop, a gesture that sends a range waits for it alone', () => {
      // The gesture's own commit is then the only range on its way, and it clears `superseded`: the
      // address it left behind is not a change.
      expect(decideReportBrushAddress(holding({ pendingRangeKeys: [R2] }), { optionsKey: WEEK, rangeKey: R0 })).toEqual(
        { type: 'none' },
      );
    });

    test('after a drop, a gesture that ends without sending shows the address', () => {
      // A drop leaves the address owed (`superseded`): a release with no move, or on the address
      // range itself, sends nothing, and the brush then draws the address, whatever it says.
      expect(
        decideReportBrushAddress(holding({ pendingRangeKeys: [], superseded: true }), {
          optionsKey: WEEK,
          rangeKey: R0,
        }),
      ).toEqual({ type: 'replace' });
    });
  });

  test('a range key names the range as projected, whatever the order of its properties', () => {
    const forward = { from: '2026-05-20', mode: 'custom', to: '2026-06-08' } as const;
    const backward = { mode: 'custom', to: '2026-06-08', from: '2026-05-20' } as const;
    expect(reportBrushRangeKey(forward, reportRangeProjection(forward, generatedAt, domain))).toBe(
      reportBrushRangeKey(backward, reportRangeProjection(backward, generatedAt, domain)),
    );
  });

  test('a range key changes when the same range is projected onto another domain', () => {
    const range = { from: '2026-05-20', mode: 'custom', to: '2026-06-08' } as const;
    const wider = { first: '2026-04-01', last: '2026-06-11' } as const;
    expect(reportBrushRangeKey(range, reportRangeProjection(range, generatedAt, domain))).not.toBe(
      reportBrushRangeKey(range, reportRangeProjection(range, generatedAt, wider)),
    );
  });
});

describe('widening a shared link without a previous wave selection', () => {
  test('keeps historical activity in view across a clock change', () => {
    const day = { mode: 'custom', from: '2026-03-29', to: '2026-03-29' } as const;
    const week = widerReportRange(day, generatedAt);
    expect(week).toEqual({ mode: 'custom', from: '2026-03-26', to: '2026-04-01' });
    const month = widerReportRange(week, generatedAt);
    expect(month).toEqual({ mode: 'custom', from: '2026-03-15', to: '2026-04-13' });
    const quarter = widerReportRange(month, generatedAt);
    expect(quarter).toEqual({ mode: 'custom', from: '2026-02-13', to: '2026-05-13' });
    expect(widerReportRange(quarter, generatedAt)).toEqual({ mode: 'all' });
  });
  test('stops at the report date without losing days', () => {
    expect(widerReportRange({ mode: 'custom', from: '2026-06-11', to: '2026-06-11' }, new Date(2026, 5, 11))).toEqual({
      mode: 'custom',
      from: '2026-06-05',
      to: '2026-06-11',
    });
  });
  test('keeps rolling ranges rolling and expands open ranges to the full history', () => {
    const modes = ['today', '7d', '30d', '90d', 'all'] as const;
    expect(modes.map((mode) => widerReportRange({ mode }, generatedAt).mode)).toEqual([
      '7d',
      '30d',
      '90d',
      'all',
      'all',
    ]);
    expect(widerReportRange({ mode: 'custom', to: '2026-04-11' }, generatedAt)).toEqual({ mode: 'all' });
  });
});
