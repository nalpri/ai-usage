<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import type { Snippet } from 'svelte';
  import { afterNavigate, goto, replaceState } from '$app/navigation';
  import { navigating, page } from '$app/state';
  import type { SentNavigation } from '../../foundation/navigation/svelte/navigation';
  import type { RuntimeMode } from '../../foundation/runtime-mode';
  import { type AnalysisToolbar, provideAnalysisToolbar } from './analysis-toolbar';
  import AppNavigation from './app-navigation.svelte';
  import { createDirtyGuardRegistry, provideDirtyGuardRegistry } from './dirty-navigation-context';
  import { destinationHref, PRODUCT_NAME, routedPageUrl, shellLocationFor } from './navigation';
  import {
    createShellNavigationOwner,
    provideDestinationHref,
    provideShellNavigationOwner,
  } from './navigation-owner-context';
  import { createPageStateWriter, providePageStateWriter } from './page-state-writer';
  import ProductMark from './product-mark.svelte';
  import type { ProviderQuotaLinks, ProviderQuotaRailEntry } from './provider-quota-rail';
  import { provideReportPendingIndicator } from './report-pending-context';
  import ReportProgress from './report-progress.svelte';
  import RidgelineSceneQuery from './ridgeline-scene-query.svelte';
  import { createSessionWindowAnchorOwner, provideSessionWindowAnchorOwner } from './session-window-anchor-context';

  let {
    children,
    providerQuota = [],
    quotaRail,
    runtimeMode,
    sourceControlSummary,
  }: {
    children: Snippet;
    providerQuota?: readonly ProviderQuotaRailEntry[];
    quotaRail?: Snippet<[ProviderQuotaLinks]>;
    runtimeMode: RuntimeMode;
    sourceControlSummary?: Snippet;
  } = $props();
  // The page on screen, with the canonical path of the panel the router opened: the heading and
  // every report address are built on it.
  const pageUrl = $derived(routedPageUrl(page));
  let visibleReportPending = $state.raw<(() => boolean) | undefined>();
  provideReportPendingIndicator({
    observe: (read) => {
      visibleReportPending = read;
      return () => {
        if (visibleReportPending === read) {
          visibleReportPending = undefined;
        }
      };
    },
  });
  provideDirtyGuardRegistry(createDirtyGuardRegistry());
  // What the shell sent and has not seen settle, as state: the report's links and requests follow
  // it. Server rendering and hydration have nothing on its way and name the current address.
  let sentNavigation = $state.raw<SentNavigation | null>(null);
  const shellNavigation = createShellNavigationOwner({
    currentUrl: () => pageUrl,
    goto,
    // The owner reads the router's target object itself: the heading tells navigations apart by it.
    navigating,
    sent: {
      get current() {
        return sentNavigation;
      },
      set current(next) {
        sentNavigation = next;
      },
    },
  });
  provideShellNavigationOwner(shellNavigation);
  provideDestinationHref((href) => destinationHref(page, href, shellNavigation.headingUrl() ?? pageUrl));
  afterNavigate(() => shellNavigation.landed());
  const pageState = createPageStateWriter({
    href: () => page.url.href,
    read: () => page.state,
    // These writes only annotate the current history entry, sometimes from inside a navigation.
    // SvelteKit 3's deprecated `replaceState` does that without running navigation hooks; a
    // shallow `goto` would run every hook and abort the navigation in progress.
    write: (href, state) => replaceState(href, state),
  });
  providePageStateWriter(pageState);
  // The anchor annotation is written from the report, outside the rail; a rejected write still
  // surfaces through the rail's navigation failure status.
  let pageStateFailure = $state(false);
  provideSessionWindowAnchorOwner(
    createSessionWindowAnchorOwner({
      onFailure: () => {
        pageStateFailure = true;
      },
      replace: pageState.replace,
      state: pageState.current,
    }),
  );

  const breadcrumb = $derived(shellLocationFor(page).breadcrumb);
  // An address no destination owns is named by the product alone; it is not repeated after itself.
  const breadcrumbParents = $derived(breadcrumb.slice(0, -1));
  const breadcrumbCurrent = $derived(breadcrumb.at(-1) ?? PRODUCT_NAME);
  const topbar = css({
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    minH: '54px',
    px: { base: '20px', md: '36px' },
    gap: '16px',
    borderBottom: '1px solid token(colors.line)',
    bg: 'canvas',
    // The ridgeline scene shows through in the dark scheme; the bar scrolls with the page, so no
    // content ever runs under it. Where the scene is not drawn (forced colours) it keeps the canvas.
    _darkScheme: { bg: 'transparent', borderBottomColor: 'transparent', _highContrast: { bg: 'canvas' } },
    color: 'muted',
    fontSize: 'body',
    _print: { display: 'none' },
  });
  const topbarLocation = css({ display: 'flex', alignItems: 'center', gap: '10px', minW: 0 });
  const mobileMark = css({ display: { base: 'flex', md: 'none' }, color: 'accent' });
  const locationRoot = css({ display: { base: 'none', md: 'inline' } });
  const locationCurrent = css({ color: 'ink', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' });
  const workspaceLabel = css({ whiteSpace: 'nowrap', fontSize: '12px', letterSpacing: '0.04em' });

  // Mirrors the floating dock in `app-navigation.svelte`: its 14px inset, its 56px width and the
  // same 14px again before the content starts.
  const content = css({
    '--ai-usage-shell-header-height': '54px',
    minW: 0,
    ml: { base: 0, md: '84px' },
    pb: { base: '72px', md: 0 },
    _print: { '--ai-usage-shell-header-height': '0px', ml: 0, pb: 0 },
    // Every route's page paints the canvas; in the dark scheme the ridgeline scene stands behind it.
    // Where the scene is not drawn (forced colours, print) the page keeps its canvas.
    '& main': { _darkScheme: { bg: 'transparent', _highContrast: { bg: 'canvas' }, _print: { bg: 'canvas' } } },
  });
  let analysis = $state.raw<AnalysisToolbar>();
  provideAnalysisToolbar((toolbar) => {
    analysis = toolbar;
    return () => {
      if (analysis === toolbar) {
        analysis = undefined;
      }
    };
  });
  let contentElement = $state<HTMLDivElement>();
</script>

<AppNavigation {pageStateFailure} {providerQuota} {...quotaRail === undefined ? {} : { quotaRail }} {runtimeMode} />
<RidgelineSceneQuery
  {analysis}
  content={contentElement}
  pending={Boolean(sentNavigation || navigating.to)}
  {runtimeMode}
/>
<div class={content} data-app-shell-content bind:this={contentElement}>
  <header class={topbar} data-workspace-topbar style:view-transition-name="workspace-topbar">
    <ReportProgress pending={visibleReportPending?.() ?? false} />
    <div class={topbarLocation} data-shell-breadcrumb>
      <span class={mobileMark}><ProductMark size={18} /></span>
      {#if breadcrumbCurrent !== PRODUCT_NAME}
        <span class={locationRoot}>{PRODUCT_NAME}</span>
        <span aria-hidden="true" class={locationRoot}>/</span>
      {/if}
      {#each breadcrumbParents as segment (segment)}
        <span class={locationRoot}>{segment}</span>
        <span aria-hidden="true" class={locationRoot}>/</span>
      {/each}
      <span class={locationCurrent}>{breadcrumbCurrent}</span>
    </div>
    <div class="analysis-slot">{@render analysis?.controls()}</div>
    {#if runtimeMode !== 'demo' && sourceControlSummary}
      {@render sourceControlSummary()}
    {:else if runtimeMode === 'demo'}
      <span class={workspaceLabel}>Demo data</span>
    {/if}
  </header>
  {@render children()}
</div>

<style>
  [data-app-shell-content]:has(:global([data-dashboard-filter-stack])) [data-workspace-topbar] {
    z-index: 22;
  }
  /* The server renders the destination's markup after its parent. Reserve the exact header
     slot before hydration so the heading and the first result do not move on mount. */
  [data-app-shell-content] {
    --analysis-slot-height: 42px;
  }
  .analysis-slot {
    anchor-name: --analysis-toolbar;
    min-height: var(--analysis-slot-height);
    flex: 1 1 0;
    min-width: 0;
    max-width: 940px;
    margin-inline: auto;
  }
  [data-app-shell-content]:not(:has(:global([data-dashboard-filter-stack]))) .analysis-slot {
    display: none;
  }
  /* The non-modal desktop drawer leaves the left side of the report interactive.
     Keep the period trigger there and let the open menu clear the drawer. */
  @media screen and (min-width: 1041px) {
    [data-app-shell-content]:has(:global([data-session-detail-slot][data-selected-row-id])) .analysis-slot {
      order: -1;
      margin-inline-start: 0;
    }
  }
  @media screen and (min-width: 48rem) {
    [data-app-shell-content]:has(:global([data-session-detail-slot][data-selected-row-id]))
      [data-workspace-topbar]:has(:global([data-dashboard-filter-stack] details[open])) {
      z-index: 61;
    }
  }
  @media screen and (max-width: 1040px) {
    [data-app-shell-content]:has(:global([data-dashboard-filter-stack])) {
      --breadcrumb-height: 48px;
      /* Both rows and the bottom border count towards the page's available height. */
      --ai-usage-shell-header-height: calc(var(--breadcrumb-height) + var(--analysis-slot-height) + 1px);
    }
    [data-app-shell-content]:has(:global([data-dashboard-filter-stack])) [data-workspace-topbar] {
      flex-wrap: wrap;
      row-gap: 0;
    }
    .analysis-slot {
      flex-basis: 100%;
      order: 3;
      max-width: none;
    }
    [data-app-shell-content]:has(:global([data-dashboard-filter-stack]))
      [data-workspace-topbar]
      [data-shell-breadcrumb] {
      min-height: var(--breadcrumb-height);
    }
  }
  @media screen and (max-width: 980px) {
    [data-app-shell-content] {
      --analysis-slot-height: 91px;
    }
  }
  @font-face {
    font-family: Manrope;
    src: url("./fonts/Manrope500.ttf") format("truetype");
    font-weight: 400 500;
    font-display: swap;
  }
  @font-face {
    font-family: Manrope;
    src: url("./fonts/Manrope600.ttf") format("truetype");
    font-weight: 550 700;
    font-display: swap;
  }
</style>
