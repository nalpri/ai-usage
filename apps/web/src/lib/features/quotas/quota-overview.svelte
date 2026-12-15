<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import { ProviderMark, stableSeriesColor } from '@ai-usage/design-system/svelte';
  import { isHarnessKey } from '@ai-usage/report-core/harness-metadata';
  import { limitWindowUsedPercent } from '@ai-usage/report-core/provider-status';
  import { freshHead } from '../report/provider-quota-history-model';
  import { pct, planName, readingAge, resetLabel } from './display';
  import { accountKey, type quotaCatalogue } from './overview';
  import { muted, tone } from './styles';

  let {
    providers,
    provider,
    account,
    windowId,
    now,
    choose,
  }: {
    providers: ReturnType<typeof quotaCatalogue>['providers'];
    provider: string;
    account: string | undefined;
    windowId: string | undefined;
    now: Date;
    choose: (provider: string, id?: string, account?: string) => void;
  } = $props();
  const grid = css({
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))',
    gap: { base: '4', md: '6' },
    minW: 0,
    alignItems: 'start',
  });
  const group = css({ minW: 0, display: 'grid', gap: '0.5' });
  const button = css({
    cursor: 'pointer',
    textAlign: 'left',
    borderRadius: 'sm',
    py: '0.5',
    minH: '30px',
    px: '2',
    maxW: 'full',
    _hover: { bg: 'surfaceMuted' },
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '1px' },
  });
  const name = css({
    display: 'flex',
    alignItems: 'center',
    gap: '2',
    fontWeight: 'semibold',
    fontSize: 'title',
    w: 'fit-content',
  });
  const meter = css({
    display: 'grid',
    gridTemplateColumns: 'minmax(0,1fr) 114px',
    gap: '0.5',
    columnGap: '3',
    alignItems: 'center',
    fontSize: 'body',
    lineHeight: 1.3,
    w: 'full',
    '&[aria-pressed=true]': { bg: 'surfaceMuted' },
  });
  const track = css({ height: '4px', bg: 'track', borderRadius: 'full', overflow: 'hidden' });
  const fill = css({ h: 'full', bg: 'currentColor', borderRadius: 'full' });
  const when = css({ color: 'muted', fontSize: 'label', textAlign: 'right' });
  const value = css({ fontSize: 'title', fontWeight: 'semibold', textAlign: 'right' });
  const rank: Record<string, number> = { '5h': 1, weekly: 0, monthly: 2 };
  const measured = $derived(providers.filter((item) => item.accounts.length || item.key === provider));
  const absent = $derived(providers.filter((item) => !measured.includes(item)));
</script>

<section aria-label="Current quotas" data-quota-overview>
  <div class={grid}>
    {#each measured as item (item.key)}
      <div class={group} data-quota-provider={item.key} style:--quota-color={stableSeriesColor(item.key)}>
        <button
          aria-pressed={provider === item.key}
          class={cx(button, name, tone(item.key))}
          onclick={() => choose(item.key)}
          type="button"
        >
          {#if isHarnessKey(item.key)}
            <ProviderMark name={item.key} size={18} />
          {/if}
          {item.label}
          {#if item.accounts.length === 1 && item.accounts[0]?.plan}
            <span class={muted}>{planName(item.accounts[0].plan)}</span>
          {/if}
        </button>
        {#each item.accounts as head, i (accountKey(head))}
          {@const fresh = freshHead(head)}
          {#if item.accounts.length > 1}
            <span class={muted}>{i + 1} · {head.machineLabel ?? 'Local'} {head.plan ?? ''}</span>
          {/if}
          {#if !fresh}
            <span class={muted}>Last seen {readingAge(head.generatedAt, now)}</span>
          {/if}
          {#each head.windows.toSorted(
            (a, b) =>
              Number(b.label === 'Weekly') - Number(a.label === 'Weekly') ||
              (rank[a.group ?? ''] ?? 3) - (rank[b.group ?? ''] ?? 3),
          ) as window (window.id)}
            {@const used = limitWindowUsedPercent(window)}
            {@const deadline = resetLabel(
              {
                nextResetAt: fresh ? window.resetsAt : null,
                estimated: used === 0 && (item.key === 'codex' || window.group === '5h'),
              },
              now,
            )}
            <button
              aria-pressed={provider === item.key && account === accountKey(head) && windowId === window.id}
              class={cx(button, meter)}
              onclick={() => choose(item.key, window.id, accountKey(head))}
              type="button"
            >
              <span><span class={css({ srOnly: true })}>{item.label} · </span>{window.label}</span>
              <strong class={cx(value, tone(item.key))}>{used === null ? '—' : pct(used)}</strong>
              <div class={track}>
                {#if used !== null}
                  <div class={cx(fill, tone(item.key))} style:width={`${used}%`}></div>
                {/if}
              </div>
              <span class={css({ srOnly: true })}
                >{fresh ? 'used' : 'last seen'}
                · {deadline ? 'Reset' : 'No reset time'}</span
              >
              <span class={when} title={deadline?.label}>{deadline?.short ?? '—'}</span>
            </button>
          {:else}
            <span class={muted}>No measured window</span>
          {/each}
        {:else}
          <span class={muted}>No current reading</span>
        {/each}
      </div>
    {/each}
  </div>
  {#if absent.length}
    <div class={cx(muted, css({ mt: '2', px: '2' }))}>
      No current reading
      {#each absent as item (item.key)}
        <button
          class={cx(button, css({ textDecoration: 'underline', textUnderlineOffset: '3px' }))}
          onclick={() => choose(item.key)}
          type="button"
        >
          {item.label}
        </button>
      {/each}
    </div>
  {/if}
</section>
