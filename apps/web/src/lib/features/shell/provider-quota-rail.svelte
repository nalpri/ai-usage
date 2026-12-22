<script lang="ts" module>
  import { css } from '@ai-usage/design-system/css';
  import type { HarnessKey } from '@ai-usage/report-core/harness-metadata';
  import type { ProviderQuotaSeverity } from './provider-quota-rail';

  // The rail lives only in the desktop dock (`app-navigation.svelte`), so it is drawn in the dock's
  // 56px column at every width it renders: each ring with its percentage under it, the provider
  // names and the "Quota used" heading left to the flyout, which is the labelled detail surface. On
  // short viewports the dock's compact tier draws the rings alone and tightens the separator; those
  // rules live on the dock (`app-navigation.svelte`), so the rail switches exactly with it.
  const panel = css({
    mb: '10px',
    pt: '12px',
    borderTop: '1px solid token(colors.line)',
    display: 'grid',
    gap: '6px',
  });
  const providerItem = css({ position: 'relative' });
  const providerRow = css({
    display: 'flex',
    alignItems: 'center',
    flexDirection: 'column',
    justifyContent: 'center',
    gap: '2px',
    minH: '44px',
    borderRadius: 'sm',
    textDecoration: 'none',
    _hover: { bg: 'surfaceMuted' },
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
  });
  // The product's most glanceable number, kept beside its ring where the dock has no room for names.
  const providerValueCompact = css.raw({
    display: 'block',
    color: 'ink',
    fontSize: '12px',
    lineHeight: '14px',
    fontWeight: 700,
    fontVariantNumeric: 'tabular-nums',
    textAlign: 'center',
  });
  const providerValueAbsent = css.raw({ color: 'faint', fontWeight: 600 });
  // Identity lives on the mark; the ring around it is then free to carry pressure without the two
  // encodings colliding. Claude and Codex wear the colour their own vendor publishes. Cursor and
  // OpenCode publish monochrome marks, so there is no brand hue to be faithful to and they keep the
  // report's curated one — their shapes are what separate them anyway.
  const markTones: Record<HarnessKey, string> = {
    claude: css({ color: 'brand.claude' }),
    codex: css({ color: 'brand.codex' }),
    cursor: css({ color: 'harness.cursor.fg' }),
    opencode: css({ color: 'harness.opencode.fg' }),
  };
  // Identity survives a missing measurement — a provider does not stop being Cursor because nothing
  // reads its quota. The hue is kept and only its emphasis drops, so the colour code stays legible
  // across the whole column while the dashed track carries "not measured" on its own.
  const markUnmeasured = css({ opacity: 0.5 });

  // The padding bridges the space between ring and preview so a pointer can cross it and scroll.
  const flyoutWrapper = css({
    position: 'absolute',
    insetInlineStart: '100%',
    bottom: 0,
    zIndex: 60,
    paddingInlineStart: '16px',
  });
  const flyout = css({
    display: 'grid',
    gap: '10px',
    w: '286px',
    maxH: '50dvh',
    overflowY: 'auto',
    overflowWrap: 'anywhere',
    p: '14px',
    border: '1px solid token(colors.lineStrong)',
    borderRadius: 'md',
    bg: 'surface',
    boxShadow: 'overlay',
    _print: { display: 'none' },
  });
  const flyoutTitle = css({
    color: 'muted',
    fontSize: '11px',
    fontWeight: 700,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
  });
  const flyoutProvider = css({ display: 'grid', gap: '5px' });
  const flyoutTop = css({ display: 'flex', alignItems: 'center', gap: '8px' });
  const flyoutName = css({ flex: 1, color: 'ink', fontSize: '13px', fontWeight: 700 });
  const flyoutHeadline = css({ color: 'ink', fontSize: '13px', fontWeight: 700, fontVariantNumeric: 'tabular-nums' });
  const flyoutReason = css({ color: 'muted', fontSize: '12px' });
  // Window labels run long — a per-model weekly cap is named after the model. Pinning the percentage
  // on the label's own line and dropping the reset time beneath it lets the name wrap without ever
  // colliding with its value, which is the same two-line shape the Overview panel uses.
  const windowRow = css({ display: 'grid', gap: '3px' });
  // One meter per window, so a barely-touched 5h and an almost-spent weekly read as two different
  // lengths before either number is read. Same construction as the ring above it: the fill carries
  // pressure, the track is the same hue a few steps lighter.
  const windowBar = css({
    appearance: 'none',
    display: 'block',
    w: 'full',
    h: '5px',
    border: 0,
    borderRadius: 'full',
    overflow: 'hidden',
    '&::-moz-progress-bar': { borderRadius: 'full' },
    '&::-webkit-progress-value': { borderRadius: 'full' },
  });
  const windowBarTones: Record<ProviderQuotaSeverity, string> = {
    danger: css({
      bg: 'status.dangerSoft',
      '&::-moz-progress-bar': { bg: 'status.danger' },
      '&::-webkit-progress-bar': { bg: 'status.dangerSoft' },
      '&::-webkit-progress-value': { bg: 'status.danger' },
    }),
    ok: css({
      bg: 'status.okSoft',
      '&::-moz-progress-bar': { bg: 'status.ok' },
      '&::-webkit-progress-bar': { bg: 'status.okSoft' },
      '&::-webkit-progress-value': { bg: 'status.ok' },
    }),
    unknown: css({
      bg: 'track',
      '&::-moz-progress-bar': { bg: 'muted' },
      '&::-webkit-progress-bar': { bg: 'track' },
      '&::-webkit-progress-value': { bg: 'muted' },
    }),
    warning: css({
      bg: 'status.warnSoft',
      '&::-moz-progress-bar': { bg: 'status.warn' },
      '&::-webkit-progress-bar': { bg: 'status.warnSoft' },
      '&::-webkit-progress-value': { bg: 'status.warn' },
    }),
  };
  const windowTop = css({
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: '10px',
    color: 'muted',
    fontSize: '12px',
  });
  const windowLabel = css({ minW: 0, overflowWrap: 'anywhere' });
  const windowValue = css({
    color: 'ink',
    flexShrink: 0,
    fontWeight: 600,
    fontVariantNumeric: 'tabular-nums',
    whiteSpace: 'nowrap',
  });
  const windowMeta = css({ color: 'faint', fontSize: '12px' });
</script>

<script lang="ts">
  import { cx } from '@ai-usage/design-system/css';
  import { ProviderMark } from '@ai-usage/design-system/svelte';
  import type { Snippet } from 'svelte';
  import { fmtDate, fmtDuration, fmtPct } from '../../foundation/presentation/format';
  import { quotasDestination } from './navigation';
  import { useDestinationHref } from './navigation-owner-context';
  import type { ProviderQuotaRailEntry } from './provider-quota-rail';
  import QuotaRing from './quota-ring.svelte';

  let {
    activeProvider,
    children,
    entries,
  }: {
    activeProvider: string | null;
    children?: Snippet;
    entries: readonly ProviderQuotaRailEntry[];
  } = $props();

  const hrefFor = useDestinationHref();
  const flyoutId = 'app-provider-quota';
  let hovered = $state<HarnessKey | null>(null);
  let focused = $state<HarnessKey | null>(null);
  const preview = $derived(hovered ?? focused);
  const dismiss = (): void => {
    hovered = null;
    focused = null;
  };
  const worthShowing = $derived(entries.some((entry) => entry.measured || entry.severity === 'danger'));
  const headline = (entry: ProviderQuotaRailEntry): string =>
    entry.usedPercent === null ? '—' : fmtPct(entry.usedPercent);
  // A concrete age beats "out of date": two hours is a different problem from twenty minutes, and
  // quota moves fast enough that the reader needs to know which one they are looking at.
  // Only when it is bad news. A fresh reading already says so through its source label, and repeating
  // "live" beside "Live quota" spends a line to say nothing.
  const freshness = (entry: ProviderQuotaRailEntry): string | null =>
    entry.stale && entry.ageMs !== null ? `read ${fmtDuration(entry.ageMs)} ago` : null;
  const context = (entry: ProviderQuotaRailEntry): string =>
    [entry.stale ? null : entry.reason, freshness(entry), entry.planLabel, entry.machineLabel]
      .filter((value) => value !== null)
      .join(' · ');

  const linkLabel = (entry: ProviderQuotaRailEntry): string => {
    if (entry.usedPercent === null) {
      return `${entry.label} quotas, ${entry.reason}`;
    }
    return `${entry.label} quotas, ${headline(entry)} used${entry.stale ? ', stale reading' : ''}`;
  };
</script>

<svelte:window
  onkeydown={(event) => {
    if (event.key === 'Escape') {
      dismiss();
    }
  }}
/>

{#snippet providerRing(
  _entry: ProviderQuotaRailEntry,
  _size: number,
)}
  {#snippet centerMark()}
    <span class={cx(markTones[_entry.key], _entry.measured ? undefined : markUnmeasured)}>
      <ProviderMark name={_entry.key} size={_size <= 26 ? 12 : 13} />
    </span>
  {/snippet}
  <QuotaRing
    center={centerMark}
    severity={_entry.severity}
    size={_size}
    stale={_entry.stale}
    usedPercent={_entry.usedPercent}
  />
{/snippet}

{#snippet providerPreview(
  entry: ProviderQuotaRailEntry,
)}
  <div class={flyoutWrapper}>
    <div class={flyout} data-quota-flyout id={flyoutId} role="tooltip">
      <div class={flyoutTitle}>Quota used</div>
      <div class={flyoutProvider}>
        <div class={flyoutTop}>
          {@render providerRing(entry, 28)}
          <span class={flyoutName}>{entry.label}</span>
          <span class={flyoutHeadline}>{headline(entry)}</span>
        </div>
        <div class={flyoutReason}>{context(entry)}</div>
        {#each entry.windows as window (window.id)}
          <div class={windowRow}>
            <div class={windowTop}>
              <span class={windowLabel}>{window.label}{window.blocked ? ' · blocked' : ''}</span>
              <span class={windowValue}>{window.usedPercent === null ? '—' : fmtPct(window.usedPercent)}</span>
            </div>
            {#if window.usedPercent !== null}
              <!-- Decorative: the label, the used figure and the remaining figure around it already
                     say everything the bar shows, so announcing it again would only add noise. An
                     unmeasured window draws no bar at all — an indeterminate one would animate, which
                     reads as "working on it" rather than "nothing is being read". -->
              <progress
                aria-hidden="true"
                class={cx(windowBar, windowBarTones[window.severity])}
                max={100}
                value={window.usedPercent}
              ></progress>
            {/if}
            <!-- Both directions, stated together: "how much is left" is the question a quota
                   readout is actually asked, and spelling it out removes any doubt about which way
                   the headline percentage runs. -->
            <div class={windowMeta}>
              {window.remainingPercent === null ? 'Remaining unknown' : `${fmtPct(window.remainingPercent)} left`}
              · {window.resetsAt ? `resets ${fmtDate(window.resetsAt)}` : 'reset time unknown'}
            </div>
          </div>
        {/each}
      </div>
    </div>
  </div>
{/snippet}

{#if worthShowing}
  <div class={panel} data-provider-quota-rail>
    {#each entries as entry (entry.key)}
      <div class={providerItem} onpointerleave={() => (hovered = null)} role="presentation">
        <a
          aria-current={activeProvider === entry.key ? 'page' : undefined}
          aria-describedby={preview === entry.key ? flyoutId : undefined}
          aria-label={linkLabel(entry)}
          class={cx(providerRow, activeProvider === entry.key && css({ bg: 'accentSoft' }))}
          data-provider-quota={entry.key}
          href={hrefFor(`${quotasDestination.href}?provider=${entry.key}`)}
          onblur={() => (focused = null)}
          onclick={dismiss}
          onfocus={() => {
            hovered = null;
            focused = entry.key;
          }}
          onpointerenter={() => (hovered = entry.key)}
        >
          {@render providerRing(entry, 26)}
          <span
            aria-hidden="true"
            class={css(providerValueCompact, entry.usedPercent === null ? providerValueAbsent : undefined)}
            data-provider-quota-compact-value
          >
            {headline(entry)}
          </span>
        </a>
        {#if preview === entry.key}
          {@render providerPreview(entry)}
        {/if}
      </div>
    {/each}
  </div>
{:else}
  {@render children?.()}
{/if}
