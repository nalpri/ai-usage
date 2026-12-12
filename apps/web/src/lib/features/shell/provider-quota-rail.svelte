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
    // A pointer reveals the detail by hovering; the trigger below reveals it by click or keyboard.
    // The native `title` this replaces waits about a second, which is unusable when the ring is the
    // only affordance at icon width — and the navigation links in this dock already label themselves
    // the same way, in CSS, with no tooltip machine mounted on every route.
    //
    // Both openings are descendant selectors rather than a toggled utility class: `display: none` and
    // `display: grid` are two atomic rules of equal specificity, so a class swap would be decided by
    // stylesheet order instead of by state.
    '&:hover [data-quota-flyout], &[data-quota-open="true"] [data-quota-flyout]': { display: 'grid' },
  });
  const trigger = css({
    display: 'grid',
    gap: '6px',
    w: 'full',
    p: 0,
    border: 0,
    borderRadius: 'md',
    bg: 'transparent',
    cursor: 'pointer',
    textAlign: 'start',
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
  });
  const providerRow = css({
    display: 'flex',
    alignItems: 'center',
    flexDirection: 'column',
    justifyContent: 'center',
    gap: '2px',
    minH: '30px',
  });
  // The product's most glanceable number, kept beside its ring where the dock has no room for names.
  const providerValueCompact = css.raw({
    display: 'block',
    color: 'ink',
    fontSize: '12px',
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

  // The panel is deliberately not positioned, so the flyout is placed against the dock itself: beside
  // it, bottom-aligned with it (just under the rings, so a pointer crosses straight over), and never
  // taller than the space from the dock's bottom up to 14px under the viewport's top. While the dock
  // is fixed and vertically centred that space is half the viewport plus half the dock, so the whole
  // flyout opens inside the viewport. When a short viewport lays the dock out in the document, the
  // flyout is capped at the viewport minus its margins and the page scroll reaches the rest of the
  // dock; a longer flyout scrolls inside itself.
  const flyout = css({
    position: 'absolute',
    insetInlineStart: '100%',
    bottom: 0,
    zIndex: 60,
    display: 'none',
    gap: '13px',
    w: '286px',
    maxH: 'min(50dvh + 50% - 14px, 100dvh - 28px)',
    overflowY: 'auto',
    ml: '10px',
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
  // The providers nothing measures are stated once, together. Three identical "No quota source"
  // blocks would spend the flyout's height repeating an absence the rings above already show.
  const unmeasuredGroup = css({
    display: 'grid',
    gap: '6px',
    pt: '10px',
    borderTop: '1px solid token(colors.line)',
  });
  const unmeasuredMarks = css({ display: 'flex', alignItems: 'center', gap: '7px' });
  const unmeasuredNote = css({ color: 'muted', fontSize: '12px' });
</script>

<script lang="ts">
  import { cx } from '@ai-usage/design-system/css';
  import { ProviderMark } from '@ai-usage/design-system/svelte';
  import { fmtDate, fmtDuration, fmtPct } from '../../foundation/presentation/format';
  import type { ProviderQuotaRailEntry } from './provider-quota-rail';
  import QuotaRing from './quota-ring.svelte';

  let { entries }: { entries: readonly ProviderQuotaRailEntry[] } = $props();

  const flyoutId = 'app-provider-quota';
  let detailsOpen = $state(false);

  // A column of four dashes is not worth a permanent slot in the rail. It earns its place once one
  // provider reports a number, or one of them needs an action taken.
  // A provider earns a full block in the flyout when it has something to say — a measurement, or a
  // failure the reader can act on. Everything else is collapsed into the single closing note.
  const reported = $derived(entries.filter((entry) => entry.measured || entry.severity === 'danger'));
  const unreported = $derived(entries.filter((entry) => !(entry.measured || entry.severity === 'danger')));
  const worthShowing = $derived(reported.length > 0);
  // Named rather than counted, and with no claim about who *does* publish one — that sentence went
  // stale the moment a second provider was wired.
  const unmeasuredNoteText = $derived(`No quota source for ${unreported.map((entry) => entry.label).join(', ')}.`);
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

  $effect(() => {
    if (!detailsOpen) {
      return;
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        detailsOpen = false;
      }
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  });
</script>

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

{#snippet triggerBody()}
  {#each entries as entry (entry.key)}
    <span aria-hidden="true" class={providerRow} data-provider-quota={entry.key}>
      {@render providerRing(entry, 26)}
      <span
        class={css(providerValueCompact, entry.usedPercent === null ? providerValueAbsent : undefined)}
        data-provider-quota-compact-value
      >
        {headline(entry)}
      </span>
    </span>
  {/each}
{/snippet}

{#if worthShowing}
  <div class={panel} data-provider-quota-rail data-quota-open={detailsOpen ? 'true' : 'false'}>
    <!-- Duplicated per `aria-expanded` state to keep the value a literal, the same shape
         `manage-button.svelte` uses; the body itself stays single-sourced in the snippet above. -->
    {#if detailsOpen}
      <button
        aria-controls={flyoutId}
        aria-expanded="true"
        aria-label="Provider quota"
        class={trigger}
        onclick={() => {
          detailsOpen = false;
        }}
        type="button"
      >
        {@render triggerBody()}
      </button>
    {:else}
      <button
        aria-controls={flyoutId}
        aria-expanded="false"
        aria-label="Provider quota"
        class={trigger}
        onclick={() => {
          detailsOpen = true;
        }}
        type="button"
      >
        {@render triggerBody()}
      </button>
    {/if}

    <div class={flyout} data-quota-flyout id={flyoutId}>
      <!-- The direction belongs in the heading. Providers publish quota in both directions, and
           Codex's own CLI shows what is left, so a bare percentage beside a ring is ambiguous. -->
      <div class={flyoutTitle}>Quota used</div>
      {#each reported as entry (entry.key)}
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
      {/each}
      {#if unreported.length > 0}
        <div class={unmeasuredGroup}>
          <div class={unmeasuredMarks}>
            {#each unreported as entry (entry.key)}
              <span class={cx(markTones[entry.key], markUnmeasured)}>
                <ProviderMark name={entry.key} size={14} />
              </span>
            {/each}
          </div>
          <div class={unmeasuredNote}>{unmeasuredNoteText}</div>
        </div>
      {/if}
    </div>
  </div>
{/if}
