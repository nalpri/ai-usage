<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import { fmtDate } from '../../foundation/presentation/format';
  import { button, table, tableCell } from '../report/breakdown/styles';
  import type { QuotaSeries } from '../report/provider-quota-history-model';
  import { pct, planName } from './display';
  import { muted, row, section } from './styles';

  let { series, from }: { series: QuotaSeries; from: string } = $props();
  let page = $state(0);
  const size = 25;
  const readings = $derived(series.points.filter((point) => point.lastObservedAt >= from).reverse());
  const offset = $derived(Math.min(page, Math.max(0, Math.ceil(readings.length / size) - 1)) * size);
</script>
<details class={section}>
  <summary class={css({ cursor: 'pointer', fontWeight: 'semibold' })}>View readings</summary>
  <div class={cx(row, css({ py: '3' }))}>
    <span class={muted}>{readings.length} readings · {series.label} · {series.last.source.key}</span>
    <button class={button} disabled={offset === 0} onclick={() => (page = offset / size - 1)} type="button">
      Newer
    </button>
    <button
      class={button}
      disabled={offset + size >= readings.length}
      onclick={() => (page = offset / size + 1)}
      type="button"
    >
      Older
    </button>
  </div>
  <table class={table}>
    <caption class={css({ srOnly: true })}>
      Quota observations, newest first
    </caption>
    <thead>
      <tr>
        {#each ['Observed', 'Last confirmed', 'Used', 'Expected reset'] as label}
          <th class={tableCell}>{label}</th>
        {/each}
      </tr>
    </thead>
    <tbody>
      {#each readings.slice(offset, offset + size) as reading}
        <tr>
          <td class={tableCell}>
            {fmtDate(reading.firstObservedAt)}
            {#if reading.plan}
              <div class={muted}>{planName(reading.plan)}</div>
            {/if}
          </td>
          <td class={tableCell}>{fmtDate(reading.lastObservedAt)}</td>
          <td class={tableCell}>{pct(reading.usedPercent)}</td>
          <td class={tableCell}>{fmtDate(reading.resetAt)}</td>
        </tr>
      {/each}
    </tbody>
  </table>
</details>
