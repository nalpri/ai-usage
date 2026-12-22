<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import { buildFocusedDateDomain } from '@ai-usage/report-core/focused-report-query';
  import { earliestResetCreditExpiry } from '@ai-usage/report-core/provider-status';
  import { createQueries, createQuery } from '@tanstack/svelte-query';
  import { onMount } from 'svelte';
  import { browser } from '$app/env';
  import { page } from '$app/state';
  import { startOfDay } from '../../foundation/date-range';
  import { parseDashboardSearchUrl } from '../../foundation/navigation/svelte/dashboard-url';
  import { fmtCount, fmtDate } from '../../foundation/presentation/format';
  import type { RuntimeMode } from '../../foundation/runtime-mode';
  import { type QuotaQueryClient, quotaRailQueryOptions } from '../../query/options/quota';
  import { announcementOptions, quotaBounds, quotaPageOptions } from '../../query/options/quota-page';
  import { useOptionalWebQueryRpcContext } from '../../query/rpc-context.svelte';
  import { createReportClient } from '../../rpc/report-client';
  import { button } from '../report/breakdown/styles';
  import { freshHead, quotaEvents, quotaStreams } from '../report/provider-quota-history-model';
  import { dashboardSearchCodec, quotaFocus } from '../shell/navigation';
  import { useShellNavigationOwner } from '../shell/navigation-owner-context';
  import { type ComparisonItem, comparisonItem, comparisonWindow, peerItem, primaryWindow } from './comparison';
  import { readingAge, zone } from './display';
  import ForecastChart from './forecast-chart.svelte';
  import { accountKey, matchesMachine, providerName, quotaCatalogue } from './overview';
  import QuotaChart from './quota-chart.svelte';
  import QuotaEvents from './quota-events.svelte';
  import QuotaFilters from './quota-filters.svelte';
  import QuotaOverview from './quota-overview.svelte';
  import QuotaStats from './quota-stats.svelte';
  import Readings from './readings.svelte';
  import { heading, link, muted, row, section, switcher, toggle, warn } from './styles';

  let { runtimeMode }: { runtimeMode: RuntimeMode } = $props();
  const url = $derived(new URL(page.url.href));
  const search = $derived(parseDashboardSearchUrl(url, dashboardSearchCodec));
  const provider = $derived(quotaFocus(url));
  const navigation = useShellNavigationOwner();
  let focus = $state<{ provider: string; machines: string; account?: string | undefined; streamKey?: string }>();
  const machineKey = $derived(JSON.stringify(search.machine));
  const target = $derived(focus?.provider === provider && focus.machines === machineKey ? focus : undefined);
  const requestedWindow = $derived(url.searchParams.get('window'));
  let selection = $state('');
  let cursor = $state<number | null>(null);
  let match = $state(false);
  let clock = $state(Date.now());
  onMount(() => {
    const timer = setInterval(() => (clock = Date.now()), 30_000);
    return () => clearInterval(timer);
  });
  const rpc = useOptionalWebQueryRpcContext()?.rpc;
  const client: QuotaQueryClient = {
    getProviderQuotaHistory: async (...parameters) => {
      if (!rpc) {
        throw new Error('The shared browser RPC context is unavailable.');
      }
      return await createReportClient(rpc).getProviderQuotaHistory(...parameters);
    },
  };
  const rail = createQuery(() => quotaRailQueryOptions(client, { browser, enabled: false }));
  const enabled = $derived(browser && runtimeMode !== 'demo');
  const history = createQuery(() => quotaPageOptions(client, provider, search.range, search.machine, enabled));
  const result = $derived(history.data);
  const stamp = $derived(result?.generatedAt ?? rail.data?.generatedAt ?? new Date(clock).toISOString());
  const now = $derived(new Date(runtimeMode === 'e2e' ? stamp : Math.max(clock, Date.parse(stamp))));
  const catalogue = $derived(quotaCatalogue(rail.data, result, provider, search, now));
  const providerLabel = $derived(
    catalogue.providers.find((item) => item.key === provider)?.label ?? providerName(provider),
  );
  const scoped = $derived(
    result
      ? {
          ...result,
          points: result.points.filter((p) => p.providerKey === provider && matchesMachine(p.machineId, search)),
          latest: result.latest.filter((head) => matchesMachine(head.machineId, search)),
        }
      : undefined,
  );
  const bounds = $derived(quotaBounds(search.range, new Date(stamp)));
  const streams = $derived(scoped ? quotaStreams(scoped, provider, now, bounds) : []);
  const stream = $derived.by(() => {
    if (target?.streamKey) {
      return streams.find((item) => item.key === target?.streamKey);
    }
    if (target?.account) {
      return streams.find((item) => item.head && accountKey(item.head) === target?.account);
    }
    return streams[0];
  });
  const series = $derived(
    requestedWindow
      ? stream?.series.find((item) => item.windowId === requestedWindow)
      : stream && (primaryWindow(stream, 'weekly') ?? stream.series[0]),
  );
  // An archive and a live account can start months apart. An open range
  // belongs to the selected series, not the earliest unrelated account.
  const domain = $derived(
    buildFocusedDateDomain(
      (series?.points ?? scoped?.points ?? []).flatMap((point) => [
        Date.parse(point.firstObservedAt),
        Date.parse(point.lastObservedAt),
      ]),
    ),
  );
  const window = $derived.by(() => {
    if (Date.parse(bounds.from) !== 0) {
      return bounds;
    }
    const first = domain?.first ?? bounds.to;
    const from = startOfDay(new Date(first)).toISOString();
    return { from, to: bounds.to > from ? bounds.to : new Date(Date.parse(from) + 1).toISOString() };
  });
  const current = $derived(freshHead(stream?.head));
  const count = $derived(current?.resetCreditsAvailable);
  const expiry = $derived(earliestResetCreditExpiry(current?.resetCredits ?? []));
  const incomplete = $derived(Boolean(result?.truncated || result?.skipped));
  const canAnalyse = $derived(!incomplete && stream?.confidence === 'authoritative' && Boolean(series));
  let historyOnly = $state(false);
  const canCompare = $derived(
    stream?.confidence === 'authoritative' && series?.currentPercent != null && bounds.to === stamp,
  );
  const forecast = $derived(canCompare && !historyOnly);
  const group = $derived(series?.last.group);
  const peers = $derived(
    forecast && group
      ? catalogue.providers.filter(
          (item) =>
            item.key !== provider &&
            item.accounts.some((head) => freshHead(head)?.windows.some((w) => w.group === group)),
        )
      : [],
  );
  const otherHistory = createQueries(() => ({
    queries: peers.map((item) => quotaPageOptions(client, item.key, search.range, search.machine, enabled)),
  }));
  const comparison = $derived.by(() => {
    if (!(stream && series && forecast)) {
      return [];
    }
    const items = [comparisonItem(stream, series, incomplete || history.isError)];
    if (group) {
      for (const [i, peer] of peers.entries()) {
        const data = otherHistory[i];
        const item = peerItem(data?.data, peer.key, group, search, now, bounds.from);
        if (item) {
          items.push({ ...item, partial: item.partial || Boolean(data?.isError) });
        }
      }
    }
    return items.map((item) => {
      const accounts = catalogue.providers.find((p) => p.key === item.provider)?.accounts ?? [];
      const index = accounts.findIndex((head) => accountKey(head) === item.account);
      if (index < 0 || accounts.length < 2) {
        return item;
      }
      return { ...item, label: `${item.label} · ${index + 1} · ${accounts[index]?.machineLabel ?? 'Local'}` };
    });
  });
  const chartWindow = $derived(comparisonWindow(comparison, bounds, now));
  const showPublic = $derived(match && provider === 'codex');
  const announcements = createQuery(() => announcementOptions(rpc, enabled && showPublic));
  const timeline = $derived(
    showPublic && announcements.data
      ? {
          ...announcements.data,
          events: announcements.data.events.filter(
            (entry) => entry.announcedAt >= window.from && entry.announcedAt <= window.to,
          ),
        }
      : undefined,
  );
  const events = $derived(
    quotaEvents(stream?.series ?? [], timeline).filter((event) =>
      event.changes.some((item) => item.change.after.windowId === series?.windowId),
    ),
  );
  const selected = $derived(events.find((event) => event.at === selection) ?? events[0]);
  function pick(at: string) {
    selection = at;
    cursor = null;
  }
  function selectLine(item: ComparisonItem, at?: string) {
    if (item.series.key === series?.key) {
      pick(at ?? '');
      return;
    }
    return choose(item.provider, item.series.windowId, item.account, at);
  }
  function choose(key: string, id?: string, scope?: string, at?: string) {
    historyOnly = false;
    pick(at ?? '');
    focus = { provider: key, machines: machineKey, account: scope };
    const next = new URL(url);
    next.searchParams.set('provider', key);
    next.searchParams.delete('period');
    if (id) {
      next.searchParams.set('window', id);
    } else {
      next.searchParams.delete('window');
    }
    if (next.href !== url.href) {
      return navigation.goto(next, { preserveScroll: true });
    }
  }
  function changeWindow(id: string) {
    const next = new URL(url);
    if (id) {
      next.searchParams.set('window', id);
    } else {
      next.searchParams.delete('window');
    }
    next.searchParams.delete('period');
    pick('');
    return navigation.goto(next, { preserveScroll: true });
  }
  const pageStyle = css({
    px: { base: '4', md: '8', xl: '12' },
    py: '3',
    maxW: '1480px',
    mx: 'auto',
    minW: 0,
    fontSize: 'body',
    color: 'ink',
    fontVariantNumeric: 'tabular-nums',
    overflowWrap: 'anywhere',
  });
  const forecastTitle = $derived.by(() => {
    if (series?.scope === 'model') {
      return series.label;
    }
    if (group === 'weekly') {
      return 'Weekly quotas';
    }
    return series?.label ?? 'Quotas';
  });
</script>
<main class={pageStyle} data-quota-history data-quota-window-from={window.from} data-quota-window-to={window.to}>
  <header class={heading}>
    <div class={row}>
      <h1 class={css({ fontSize: 'displaySm', fontWeight: 'semibold', letterSpacing: '-0.04em' })}>Quotas</h1>
      <span class={muted}>Used now · {zone}</span>
    </div>
    <div class={row}>
      {#if stream}
        <span class={muted}>Read {readingAge(stream.head?.generatedAt ?? stream.lastObservedAt, now)}</span>
      {/if}
      <button
        class={button}
        disabled={history.isFetching || rail.isFetching || otherHistory.some((query) => query.isFetching)}
        onclick={() =>
          Promise.all([history.refetch(), rail.refetch(), ...otherHistory.map((query) => query.refetch())])}
        type="button"
      >
        Refresh
      </button>
    </div>
  </header>
  <QuotaOverview
    account={stream?.head ? accountKey(stream.head) : target?.account}
    {choose}
    {now}
    {provider}
    providers={catalogue.providers}
    windowId={series?.windowId ?? requestedWindow ?? undefined}
  />
  <div class={css({ mt: '2' })}>
    <QuotaFilters
      choices={catalogue.choices}
      dateDomain={forecast
        ? buildFocusedDateDomain(
            comparison.flatMap((item) => [
              Date.parse(item.series.points[0]!.firstObservedAt),
              Date.parse(item.series.last.lastObservedAt),
            ]),
          )
        : domain}
      generatedAt={stamp}
      {search}
    />
  </div>
  {#if history.isError}
    <p class={warn} role="status">History unavailable.{result ? ' Showing previous readings.' : ''}</p>
  {/if}
  {#if incomplete}
    <p class={warn} role="status">
      {result?.truncated ? 'Sampled history' : 'Skipped readings'}
      · Statistics unavailable
    </p>
  {/if}
  <section class={cx(section, css({ mt: '3' }))}>
    {#if canCompare && series}
      <header class={cx(heading, css({ mb: '2' }))}>
        <h2 class={css({ fontSize: 'section', fontWeight: 'semibold' })}>
          {forecast ? forecastTitle : `${providerLabel} · ${series.label}`}
        </h2>
        <div class={switcher}>
          <button aria-pressed={forecast} class={toggle} onclick={() => (historyOnly = false)} type="button">
            Forecast
          </button>
          <button aria-pressed={historyOnly} class={toggle} onclick={() => (historyOnly = true)} type="button">
            History
          </button>
        </div>
      </header>
      {#if forecast}
        {#if otherHistory.some((query) => query.isError)}
          <p class={warn} role="status">Some provider histories are unavailable.</p>
        {/if}
        <ForecastChart
          active={series.windowId}
          items={comparison}
          select={selectLine}
          selectedAt={selection}
          window={chartWindow}
        />
      {/if}
    {/if}
    {#if stream && series && !forecast}
      {#if stream.confidence !== 'authoritative'}
        <p class={muted}>Session history · Resets unverified</p>
      {/if}
      {#key series.key + window.from}
        <QuotaChart {events} {now} onSelect={pick} partial={incomplete} {selected} {series} {window} bind:cursor />
      {/key}
    {:else if !series && result}
      <div class={muted}>No quota readings for {providerLabel} in this period.</div>
    {:else if !(result || history.isError)}
      <div class={muted} role="status">Reading quota history…</div>
    {/if}
  </section>
  <section class={section}>
    <header class={heading}>
      <div class={row}>
        <h2 class={css({ fontSize: 'section', fontWeight: 'semibold' })}>{providerLabel} {series?.label ?? ''}</h2>
        {#if !canCompare && stream && (stream.series.length > 1 || (!series && stream.series.length))}
          <div class={switcher}>
            {#each stream.series as item (item.key)}
              <button
                aria-pressed={series?.windowId === item.windowId}
                class={toggle}
                onclick={() => changeWindow(item.windowId)}
                type="button"
              >
                {item.label}
              </button>
            {/each}
          </div>
        {/if}
        {#if streams.length > 1 || (!stream && streams.length)}
          <details class={muted}>
            <summary class={css({ cursor: 'pointer' })}>Sources ({streams.length})</summary>
            <div class={row}>
              {#each streams as item, i (item.key)}
                <button
                  aria-pressed={stream?.key === item.key}
                  class={toggle}
                  onclick={() => {
                    focus = { provider, machines: machineKey, streamKey: item.key };
                    changeWindow('');
                  }}
                  type="button"
                >
                  {i + 1}
                  · {item.label}
                </button>
              {/each}
            </div>
          </details>
        {/if}
      </div>
      {#if provider === 'codex'}
        <div class={row}>
          {#if count != null}
            <span class={muted}
              >{fmtCount(count, 'saved reset')}
              {#if count > 0 && expiry && Date.parse(expiry) > now.getTime()}
                · Expires {fmtDate(expiry)}
              {/if}</span
            >
          {/if}
          <button aria-pressed={match} class={link} onclick={() => (match = !match)} type="button">
            {match ? 'Hide announcements' : 'Match public resets'}
          </button>
          {#if showPublic && announcements.isFetching}
            <span class={muted}>Checking…</span>
          {/if}
          {#if showPublic && (announcements.isError || timeline?.stale)}
            <span class={warn}>{timeline ? 'Cached announcements' : 'Announcements unavailable'}</span>
          {/if}
        </div>
      {/if}
    </header>
    {#if canAnalyse || timeline}
      <QuotaEvents {canAnalyse} {events} onSelect={pick} {selected} {timeline} />
    {/if}
    {#if canAnalyse && series}
      <QuotaStats {series} />
    {/if}
  </section>
  {#if series}
    {#key series.key + window.from}
      <Readings from={window.from} {series} />
    {/key}
  {/if}
</main>
