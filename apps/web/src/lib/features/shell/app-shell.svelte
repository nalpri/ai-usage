<script lang="ts">
  import { css } from '@ai-usage/design-system/css';
  import type { Snippet } from 'svelte';
  import { afterNavigate, goto, replaceState } from '$app/navigation';
  import { navigating, page } from '$app/state';
  import type { SentNavigation } from '../../foundation/navigation/svelte/navigation';
  import type { RuntimeMode } from '../../foundation/runtime-mode';
  import AppNavigation from './app-navigation.svelte';
  import { createDirtyGuardRegistry, provideDirtyGuardRegistry } from './dirty-navigation-context';
  import { PRODUCT_NAME, shellLocationFor } from './navigation';
  import { createShellNavigationOwner, provideShellNavigationOwner } from './navigation-owner-context';
  import { createPageStateWriter, providePageStateWriter } from './page-state-writer';
  import ProductMark from './product-mark.svelte';
  import type { ProviderQuotaRailEntry } from './provider-quota-rail';
  import { provideReportPendingIndicator } from './report-pending-context';
  import ReportProgress from './report-progress.svelte';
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
    quotaRail?: Snippet;
    runtimeMode: RuntimeMode;
    sourceControlSummary?: Snippet;
  } = $props();
  // SvelteKit 3 types `page.url` as read-only; the shared URL helpers take a URL.
  const pageUrl = $derived(new URL(page.url.href));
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
    // Passed as is, never copied: the router makes one target object per navigation it starts, and
    // the heading tells navigations apart by that object.
    navigatingUrl: () => navigating.to?.url ?? null,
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

  const breadcrumb = $derived(shellLocationFor(page.url).breadcrumb);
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
    color: 'muted',
    fontSize: '11px',
    _print: { display: 'none' },
  });
  const topbarLocation = css({ display: 'flex', alignItems: 'center', gap: '10px', minW: 0 });
  const mobileMark = css({ display: { base: 'flex', md: 'none' }, color: 'accent' });
  const locationRoot = css({ display: { base: 'none', md: 'inline' } });
  const locationCurrent = css({ color: 'ink', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' });
  const workspaceLabel = css({ whiteSpace: 'nowrap', fontSize: '10px', letterSpacing: '0.04em' });

  // Mirrors the rail widths in `app-navigation.svelte`: 56px while it is an icon column, 216px once
  // it carries labels again at `xl`.
  const content = css({
    '--ai-usage-shell-header-height': '54px',
    minW: 0,
    ml: { base: 0, md: '56px', xl: '216px' },
    pb: { base: '72px', md: 0 },
    _print: { '--ai-usage-shell-header-height': '0px', ml: 0, pb: 0 },
  });
</script>

<AppNavigation {pageStateFailure} {providerQuota} {...quotaRail === undefined ? {} : { quotaRail }} {runtimeMode} />
<div class={content} data-app-shell-content>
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
    {#if runtimeMode !== 'demo' && sourceControlSummary}
      {@render sourceControlSummary()}
    {:else if runtimeMode === 'demo'}
      <span class={workspaceLabel}>Demo data</span>
    {/if}
  </header>
  {@render children()}
</div>
