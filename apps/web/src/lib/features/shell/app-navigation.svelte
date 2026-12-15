<script lang="ts">
  import { css, cx } from '@ai-usage/design-system/css';
  import { onMount, type Snippet, tick } from 'svelte';
  import { afterNavigate, beforeNavigate, disableScrollHandling, onNavigate } from '$app/navigation';
  import { page } from '$app/state';
  import {
    createDirtyNavigationController,
    type DirtyBeforeNavigate,
    type DirtyNavigationController,
    installDirtyNavigationBridge,
  } from '../../foundation/navigation/svelte/dirty-navigation';
  import {
    createSvelteNavigationPort,
    installScrollLifecycle,
    type ScrollLifecycle,
    type ScrollLifecycleEvent,
  } from '../../foundation/navigation/svelte/navigation';
  import type { RuntimeMode } from '../../foundation/runtime-mode';
  import { isReportPathname } from '../sessions/detail/session-route';
  import { useDirtyGuardRegistry } from './dirty-navigation-context';
  import DiscardNavigationDialog from './discard-navigation-dialog.svelte';
  import { createFrameworkScrollPreservation } from './framework-scroll-preservation';
  import { createHistoryFocusReset, documentHistoryFocusPort } from './history-focus';
  import ManageButton from './manage-button.svelte';
  import {
    desktopManagementLinks,
    destinationHref,
    ensureHistoryEntryKey,
    isActiveReportTab,
    isActiveShellDestination,
    mobileNavigationFor,
    navigationTypeForScroll,
    quotaFocus,
    quotasDestination,
    reportExtraDestinations,
    reportTabs,
    reportTabUrl,
    shellPageFor,
    shouldPreserveReportScroll,
    workDestination,
  } from './navigation';
  import NavigationLink from './navigation-link.svelte';
  import { useShellNavigationOwner } from './navigation-owner-context';
  import { usePageStateWriter } from './page-state-writer';
  import { reportUnexpectedPrefetchFailure } from './prefetch-errors';
  import ProductMark from './product-mark.svelte';
  import type { ProviderQuotaLinks, ProviderQuotaRailEntry } from './provider-quota-rail';
  import ProviderQuotaRail from './provider-quota-rail.svelte';
  import { useSessionWindowAnchorOwner } from './session-window-anchor-context';
  import ThemeToggle from './theme-toggle.svelte';

  let {
    pageStateFailure = false,
    providerQuota = [],
    quotaRail,
    runtimeMode,
  }: {
    /** A history annotation written outside the rail was rejected. */
    pageStateFailure?: boolean;
    providerQuota?: readonly ProviderQuotaRailEntry[];
    quotaRail?: Snippet<[ProviderQuotaLinks]>;
    runtimeMode: RuntimeMode;
  } = $props();

  // Both navigations render on the server; the viewport breakpoint alone decides which one is
  // visible, so navigation is present in the very first paint instead of waiting for matchMedia
  // after hydration.
  //
  // From `md` up the desktop navigation is a floating icon dock: 56px wide, 14px off the left edge,
  // vertically centred, with the page showing around it. `app-shell.svelte` offsets the content by
  // 14 + 56 + 14 = 84px to match. It is centred by auto margins inside its insets rather than by a
  // transform, which would draw the icons on half pixels whenever the dock's height is odd.
  //
  // A fixed dock is unreachable past the viewport's bottom edge, and an inner scroll region would
  // clip the hover labels and the quota flyout that open beside it. So the dock has three tiers by
  // viewport height, chosen per content variant (the same `:has()` selection for every tier) so a
  // dock that fits in full stays full. Every threshold is a measured dock height (Manage group
  // present) plus the two 14px margins and 4px of slack:
  //
  // | variant                          | full (height) | compact (height) | document below |
  // | single Quotas link              | from 716 (683) | 641-715 (609)   | 641            |
  // | quota rings or retry region     | from 892 (860) | 790-891 (758)   | 790            |
  // | rings + refresh-failure region  | from 936 (902) | 832-935 (800)   | 832            |
  //
  // - compact: still fixed and centred; the brand mark and the rings' percentages are drawn away
  //   (both `aria-hidden` visual repeats: the wordmark, every accessible name and the quota flyout
  //   are unchanged) and the separators tighten. Every compact rule hangs off the dock's own tier
  //   selector as a descendant rule (it outranks the parts' single atomic classes), the quota rail's
  //   included, so every part switches at the dock's threshold and no number is repeated elsewhere.
  // - document: the dock sits at the top of the document and the page's own scroll reaches every
  //   destination, the quota block and the theme toggle, with nothing it opens inside an overflow
  //   container.
  // `shell-dock-short-viewport.spec.ts` pins the plain and quota boundaries from both sides.
  const compactDock = {
    py: '10px',
    '& [data-dock-brand]': { pb: 0 },
    '& [data-dock-mark]': { display: 'none' },
    '& nav': { mb: '6px' },
    '& [data-dock-divider]': { pt: '8px' },
    // Each ring is a separate link, so keep its 44px target even without the percentage.
    '& [data-provider-quota-rail]': { mb: '6px', pt: '8px', gap: '2px' },
    '& [data-provider-quota-compact-value]': { display: 'none' },
  } as const;
  const documentDock = { position: 'absolute', insetBlockEnd: 'auto', my: 0 } as const;
  // A fine edge and a soft glow separate the frosted dock from the ridges. Keep the dock
  // opaque when transparency is reduced or the browser paints in forced colours.
  const opaqueDock = { bg: 'surface', backdropFilter: 'none', borderColor: 'line', boxShadow: 'popover' } as const;
  const desktopRail = css({
    position: 'fixed',
    insetBlock: '14px',
    insetInlineStart: '14px',
    zIndex: 40,
    display: { base: 'none', md: 'flex' },
    flexDirection: 'column',
    w: '56px',
    h: 'fit-content',
    my: 'auto',
    p: '16px 5px',
    border: '1px solid token(colors.line)',
    borderRadius: 'lg',
    bg: 'surface',
    boxShadow: 'popover',
    color: 'ink',
    '@media screen and (max-height: 715.98px)': compactDock,
    '@media screen and (max-height: 891.98px)': {
      '&:has([data-provider-quota-rail], [data-region-unavailable])': compactDock,
    },
    '@media screen and (max-height: 935.98px)': {
      '&:has([data-provider-quota-rail]):has([data-region-unavailable])': compactDock,
    },
    '@media screen and (max-height: 640.98px)': documentDock,
    '@media screen and (max-height: 789.98px)': {
      '&:has([data-provider-quota-rail], [data-region-unavailable])': documentDock,
    },
    '@media screen and (max-height: 831.98px)': {
      '&:has([data-provider-quota-rail]):has([data-region-unavailable])': documentDock,
    },
    _darkScheme: {
      bg: 'surfaceGlass',
      backdropFilter: 'blur(18px) saturate(1.4)',
      borderColor: 'color-mix(in srgb, token(colors.ink) 16%, transparent)',
      boxShadow: 'token(shadows.card), 0 0 40px -12px color-mix(in srgb, token(colors.scene.glow) 18%, transparent)',
      _reducedTransparency: opaqueDock,
      _highContrast: opaqueDock,
    },
    _print: { display: 'none' },
  });
  const productName = css({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    pb: '18px',
    color: 'ink',
    fontSize: '17px',
    fontWeight: 550,
    letterSpacing: '-0.035em',
  });
  // The wordmark stays in the accessibility tree; the short mark is its visual stand-in in the dock,
  // and the first thing the compact dock gives up (it is `aria-hidden` either way).
  const productMark = css({ display: 'flex', color: 'accent', flexShrink: 0 });
  const productWordmark = css({ srOnly: true });
  const navigationGroup = css({ display: 'grid', gap: '4px', mb: '10px' });
  // The dock draws no group headings (each group is a named `nav`), so a hairline carries the grouping.
  const navigationGroupDivider = css({ pt: '16px', borderTop: '1px solid token(colors.line)' });
  const navigationLink = css({
    isolation: 'isolate',
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    justifyContent: { md: 'center' },
    gap: '10px',
    minH: '44px',
    minW: '44px',
    px: { base: '10px', md: 0 },
    borderWidth: '1px',
    borderStyle: 'solid',
    borderRadius: 'sm',
    fontSize: '13px',
    fontWeight: 450,
    textDecoration: 'none',
    transition: 'background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease',
    _hover: { bg: 'surfaceMuted', color: 'ink' },
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '2px' },
    // The dock's icons need a hover label, and on the first frame: the native `title` it replaces
    // waits about a second, which is unusable when the icon is the sole affordance. The label is
    // styled from the same tokens as the design system's `tooltipContentClass` so it reads as the
    // same object, but it is not an Ark `Tooltip`: the text is already this link's accessible name,
    // so a `role="tooltip"` would only repeat it, and six tooltip machines would be mounted in the
    // shell on every route to say what the markup already says. Revealing it is pure CSS, so there
    // is no open delay to tune away. It starts at `md` because the mobile Manage popover reuses this
    // class below `md` with its labels drawn.
    md: { '&:hover [data-rail-tooltip], &:focus-visible [data-rail-tooltip]': { display: 'block' } },
  });
  const navigationLinkInactive = css({ borderColor: 'transparent', color: 'muted' });
  const navigationLinkActive = css({
    borderColor: 'transparent',
    color: 'accent',
  });
  // One `mt: auto` for the whole bottom stack: the quota panel renders conditionally, so hanging the
  // push off the panel itself would drop the theme toggle back up against the navigation links
  // whenever no provider reports a quota.
  const railBottom = css({ mt: 'auto' });
  const railFooter = css({
    display: 'flex',
    alignItems: 'center',
    justifyContent: { base: 'space-between', md: 'center' },
    gap: '8px',
    '& button': { minW: '44px', minH: '44px' },
  });
  const mobileNavigation = css({
    position: 'fixed',
    insetInline: 0,
    bottom: 0,
    zIndex: 50,
    display: { base: 'grid', md: 'none' },
    gridTemplateColumns: 'repeat(5, minmax(0, 1fr))',
    minH: '64px',
    px: '8px',
    pb: 'max(6px, env(safe-area-inset-bottom))',
    borderTop: '1px solid token(colors.line)',
    bg: 'surface',
    _print: { display: 'none' },
  });
  const mobileLink = css({
    display: 'grid',
    placeItems: 'center',
    minW: '44px',
    minH: '52px',
    px: '2px',
    '@media screen and (max-width: 359px)': { px: 0, fontSize: '11px' },
    border: 0,
    bg: 'transparent',
    fontFamily: 'sans',
    // Five ~61px columns at 320px cannot hold 12px nowrap labels without overlapping; below 360px
    // the bar keeps the compact 11px step (same spirit as the ADR 0013 compact exceptions).
    fontSize: '12px',
    fontWeight: 550,
    whiteSpace: 'nowrap',
    textDecoration: 'none',
    _focusVisible: { outline: '2px solid token(colors.accent)', outlineOffset: '-2px' },
  });
  const mobileLinkInactive = css({ color: 'muted' });
  // Forced colours drop the accent: the links carry aria-current, which the design system's
  // forced-colours ring keys on, but the Manage button standing for the current management page
  // has no such state, so its ring is drawn here.
  const mobileLinkActive = css({
    color: 'accent',
    _highContrast: { outline: '2px solid Highlight', outlineOffset: '-2px' },
  });
  const managePopover = css({
    position: 'fixed',
    right: '10px',
    bottom: '70px',
    zIndex: 51,
    display: { base: 'grid', md: 'none' },
    gap: '6px',
    minW: '190px',
    maxH: 'calc(100dvh - 80px)',
    overflowY: 'auto',
    p: '10px',
    border: '1px solid token(colors.lineStrong)',
    borderRadius: 'md',
    bg: 'surface',
    boxShadow: '0 16px 36px rgba(0, 0, 0, 0.24)',
  });

  const managePopoverId = 'app-manage-navigation';
  const showManagement = $derived(runtimeMode !== 'demo');
  const dirtyRegistry = useDirtyGuardRegistry();
  const shellNavigation = useShellNavigationOwner();
  const pageState = usePageStateWriter();
  const sessionWindowAnchorOwner = useSessionWindowAnchorOwner();

  let manageOpen = $state(false);
  let manageButton = $state<HTMLButtonElement>();
  let navigationFailure = $state(false);
  let blockedNavigation = $state(false);
  let dirtyController: DirtyNavigationController | undefined;
  let currentEntryKey = '';
  let historyCursor = 0;
  let pendingEntryKey = '';
  let pendingHistoryCursor = 0;
  let entrySequence = 0;
  const keysByHistoryCursor = new Map<number, string>();
  let scrollLifecycle: ScrollLifecycle | undefined;
  let navigationHydrated = $state(false);
  const beforeScrollListeners = new Set<(event: ScrollLifecycleEvent) => void>();
  const afterScrollListeners = new Set<(event: Pick<ScrollLifecycleEvent, 'toKey'>) => void>();
  const beforeDirtyListeners = new Set<(event: DirtyBeforeNavigate) => void>();
  // SvelteKit 3 types `page.url` as read-only; the shared URL helpers take a URL.
  const pageUrl = $derived(new URL(page.url.href));
  // Every link is written on the address the report is heading to, the current one on any other
  // page or while the page leaves the report: the selection a link carries is the one being asked
  // for. Which destination is active is read from the page on screen.
  const selectionUrl = $derived(shellNavigation.headingUrl() ?? pageUrl);
  // The page on screen, as the router matched it, marks the active destination.
  const shellPage = $derived(shellPageFor(page));
  const quotasActive = $derived(isActiveShellDestination(shellPage, quotasDestination.href));
  const mobileDestinations = $derived(mobileNavigationFor(page, runtimeMode, selectionUrl));
  // SvelteKit 3 has no goto or link option that keeps the scroll position while still resetting
  // focus, which is what SvelteKit 2's `noScroll` alone did. Navigations that ask for it (a shell
  // goto with `preserveScroll`, or a link marked `data-ai-usage-preserve-scroll`) keep SvelteKit's
  // focus reset and skip only its scroll handling.
  const linkPreservesScroll = (target: EventTarget | null): boolean =>
    target instanceof Element && target.closest('a[data-ai-usage-preserve-scroll]') !== null;
  const frameworkScrollPreservation = createFrameworkScrollPreservation({
    linkAsks: linkPreservesScroll,
    pendingGotoAsks: (href) => shellNavigation.peekIntent('goto', { href }).preserveScroll,
  });
  // Back and Forward reset focus after every traversal, as SvelteKit 2 did (`history-focus.ts`).
  const historyFocus = createHistoryFocusReset(documentHistoryFocusPort());

  const reportPageStateFailure = (): void => {
    navigationFailure = true;
  };
  const createEntryKey = (): string => `web-${Date.now().toString(36)}-${(++entrySequence).toString(36)}`;
  const seedCurrentEntry = (preferredKey?: string): string => {
    const currentState = pageState.current();
    if (preferredKey && currentState.aiUsageNavigationKey !== preferredKey) {
      pageState.replace({ ...currentState, aiUsageNavigationKey: preferredKey }).catch(reportPageStateFailure);
      return preferredKey;
    }
    const result = ensureHistoryEntryKey(currentState, () => preferredKey ?? createEntryKey());
    if (result.state !== currentState) {
      pageState.replace(result.state).catch(reportPageStateFailure);
    }
    return result.key;
  };

  beforeNavigate((navigation) => {
    const fromKey = currentEntryKey || seedCurrentEntry();
    const isHistoryTraversal = navigation.type === 'popstate' && navigation.delta !== undefined;
    const intent = shellNavigation.consumeIntent(navigation.type, navigation.to?.url ?? null);
    const isReplacement = intent.replace;
    const preserveReportScroll = shouldPreserveReportScroll(navigation.from, navigation.to);
    sessionWindowAnchorOwner.beginNavigation(preserveReportScroll);
    frameworkScrollPreservation.request(
      navigation.to?.url.href,
      intent.preserveScroll || (navigation.type === 'link' && linkPreservesScroll(navigation.event.target)),
    );
    if (isReplacement) {
      pendingHistoryCursor = historyCursor;
      pendingEntryKey = fromKey;
    } else {
      pendingHistoryCursor = isHistoryTraversal ? historyCursor + navigation.delta : historyCursor + 1;
      pendingEntryKey = isHistoryTraversal
        ? (keysByHistoryCursor.get(pendingHistoryCursor) ?? createEntryKey())
        : createEntryKey();
    }
    const scrollEvent: ScrollLifecycleEvent = {
      fromKey,
      ...(preserveReportScroll ? { requestedReset: false } : {}),
      toKey: pendingEntryKey,
      type: navigationTypeForScroll(navigation.type),
    };
    for (const listener of beforeScrollListeners) {
      listener(scrollEvent);
    }
    const dirtyEvent: DirtyBeforeNavigate = {
      cancel: navigation.cancel,
      ...(navigation.type === 'popstate' ? { delta: navigation.delta } : {}),
      to: navigation.to ? { url: navigation.to.url } : null,
      type: navigation.type,
      willUnload: navigation.willUnload,
    };
    for (const listener of beforeDirtyListeners) {
      listener(dirtyEvent);
    }
  });

  onNavigate((navigation) => {
    historyFocus.beforeUpdate(navigation.type);
    if (frameworkScrollPreservation.decide(navigation)) {
      disableScrollHandling();
    }
  });

  afterNavigate((navigation) => {
    // A completed navigation ends the failure it may have followed.
    navigationFailure = false;
    historyFocus.afterUpdate(navigation.type, navigation.to?.url ?? pageUrl);
    queueMicrotask(() => {
      currentEntryKey = seedCurrentEntry(pendingEntryKey || undefined);
      if (pendingEntryKey) {
        historyCursor = pendingHistoryCursor;
      }
      keysByHistoryCursor.set(historyCursor, currentEntryKey);
      sessionWindowAnchorOwner.settleNavigation();
      pendingEntryKey = '';
      for (const listener of afterScrollListeners) {
        listener({ toKey: currentEntryKey });
      }
    });
  });

  const closeManageForNavigation = (_href: string): void => {
    manageOpen = false;
  };

  $effect(() => closeManageForNavigation(page.url.href));

  $effect(() => {
    if (!manageOpen) {
      return;
    }
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') {
        return;
      }
      event.preventDefault();
      manageOpen = false;
      tick()
        .then(() => manageButton?.focus())
        .catch(() => {
          navigationFailure = true;
        });
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  });

  onMount(() => {
    // Capture pointerenter (non-bubbling), keyboard focus and touch without changing link semantics.
    const prefetchTab = (event: Event): void => {
      const link = event.target instanceof Element ? event.target.closest('a') : null;
      if (!(link instanceof HTMLAnchorElement && link.closest('[data-app-navigation]'))) {
        return;
      }
      if (event.type === 'pointerenter' && event.target !== link) {
        return;
      }
      const target = new URL(link.href);
      if (target.origin === pageUrl.origin && runtimeMode === 'live' && isReportPathname(target.pathname)) {
        import('../report/core/report-intent')
          .then(({ prefetchReportTabIntent }) => prefetchReportTabIntent(target, runtimeMode))
          .catch(reportUnexpectedPrefetchFailure);
      }
    };
    document.addEventListener('pointerenter', prefetchTab, true);
    document.addEventListener('focus', prefetchTab, true);
    document.addEventListener('touchstart', prefetchTab, { capture: true, passive: true });
    scrollLifecycle = installScrollLifecycle({
      afterNavigate: (listener) => {
        afterScrollListeners.add(listener);
        return () => afterScrollListeners.delete(listener);
      },
      afterRender: (callback) => {
        let cancelled = false;
        const schedule = async (): Promise<void> => {
          await tick();
          // Kit has committed the navigation; tick settles its DOM before the next input task.
          // A view transition can defer animation frames long enough for the reader to scroll
          // again, so restoring from a later frame would overwrite that new position.
          if (!cancelled) {
            callback();
          }
        };
        schedule().catch(() => {
          navigationFailure = true;
        });
        return () => {
          cancelled = true;
        };
      },
      beforeNavigate: (listener) => {
        beforeScrollListeners.add(listener);
        return () => beforeScrollListeners.delete(listener);
      },
      position: () => ({ x: window.scrollX, y: window.scrollY }),
      scrollTo: ({ x, y }) => window.scrollTo(x, y),
    });
    const port = createSvelteNavigationPort({
      getCurrentUrl: () => pageUrl,
      goto: shellNavigation.goto,
      history: window.history,
      onFailure: () => {
        sessionWindowAnchorOwner.cancelNavigation();
        frameworkScrollPreservation.cancel();
        navigationFailure = true;
      },
    });
    const controller = createDirtyNavigationController({
      discardChanges: dirtyRegistry.discard,
      focus: dirtyRegistry.focus,
      isDirty: dirtyRegistry.dirty.getState,
      onFailure: () => {
        navigationFailure = true;
      },
      replay: async (target) => {
        if (target.kind === 'history') {
          port.traverse(target.delta);
          return;
        }
        await port.navigate({
          ...(target.replace === undefined ? {} : { replace: target.replace }),
          resetScroll: false,
          url: target.url,
        });
      },
    });
    dirtyController = controller;
    const stopDirtyBridge = installDirtyNavigationBridge({
      beforeNavigate: (listener) => {
        beforeDirtyListeners.add(listener);
        return () => beforeDirtyListeners.delete(listener);
      },
      controller: {
        ...controller,
        handle: (navigation) => {
          const blocked = controller.handle(navigation);
          if (blocked) {
            scrollLifecycle?.cancel();
            sessionWindowAnchorOwner.cancelNavigation();
            frameworkScrollPreservation.cancel();
            blockedNavigation = controller.pending() !== undefined;
          }
          return blocked;
        },
      },
      dirty: dirtyRegistry.dirty,
      window,
    });
    navigationHydrated = true;
    return () => {
      document.removeEventListener('pointerenter', prefetchTab, true);
      document.removeEventListener('focus', prefetchTab, true);
      document.removeEventListener('touchstart', prefetchTab, true);
      stopDirtyBridge();
      scrollLifecycle?.dispose();
      scrollLifecycle = undefined;
      sessionWindowAnchorOwner.cancelNavigation();
      navigationHydrated = false;
      dirtyController = undefined;
    };
  });

  const keepBlockedNavigation = (): void => {
    blockedNavigation = false;
    dirtyController?.keep();
  };

  const discardBlockedNavigation = async (): Promise<void> => {
    try {
      if (await dirtyController?.discard()) {
        blockedNavigation = false;
      }
    } catch {
      navigationFailure = true;
    }
  };

  const linkClass = (active: boolean, mobile = false): string => {
    if (mobile) {
      return cx(mobileLink, active ? mobileLinkActive : mobileLinkInactive);
    }
    return cx(navigationLink, active ? navigationLinkActive : navigationLinkInactive);
  };
</script>

<!-- Always present, so a later failure after a cleared one is announced again. -->
<p aria-live="polite" class={css({ srOnly: true })} data-navigation-failure>
  {navigationFailure || pageStateFailure ? 'Navigation failed. Try again.' : ''}
</p>

<DiscardNavigationDialog onDiscard={discardBlockedNavigation} onKeep={keepBlockedNavigation} open={blockedNavigation} />

{#snippet quotaLinks(
  entries: readonly ProviderQuotaRailEntry[],
)}
  <ProviderQuotaRail activeProvider={quotasActive ? quotaFocus(pageUrl) : null} {entries}>
    <NavigationLink
      active={quotasActive}
      class={cx(linkClass(quotasActive), css({ mb: '4px' }))}
      href={destinationHref(page, quotasDestination.href, selectionUrl)}
      icon={quotasDestination.icon}
      indicator
      label={quotasDestination.label}
    />
  </ProviderQuotaRail>
{/snippet}

<aside
  aria-label="Application navigation"
  class={desktopRail}
  data-app-navigation="desktop"
  data-hydrated={navigationHydrated ? 'true' : 'false'}
  style:view-transition-name="workspace-desktop-navigation"
>
  <div class={productName} data-dock-brand>
    <span aria-hidden="true" class={productMark} data-dock-mark><ProductMark /></span
    ><span class={productWordmark}>ai-usage</span>
  </div>
  <nav aria-label="Work space" class={navigationGroup}>
    <NavigationLink
      active={isActiveShellDestination(shellPage, workDestination.href)}
      class={linkClass(isActiveShellDestination(shellPage, workDestination.href))}
      href={destinationHref(page, workDestination.href, selectionUrl)}
      icon={workDestination.icon}
      indicator
      label={workDestination.label}
    />
  </nav>
  <nav aria-label="Report views" class={navigationGroup}>
    {#each reportTabs as destination (destination.tab)}
      <NavigationLink
        active={isActiveReportTab(shellPage, destination.tab)}
        class={linkClass(isActiveReportTab(shellPage, destination.tab))}
        href={reportTabUrl(page, selectionUrl, destination.tab).href}
        icon={destination.icon}
        indicator
        label={destination.label}
        preserveScroll
      />
    {/each}
    {#each reportExtraDestinations as destination (destination.href)}
      <NavigationLink
        active={isActiveShellDestination(shellPage, destination.href)}
        class={linkClass(isActiveShellDestination(shellPage, destination.href))}
        href={destinationHref(page, destination.href, selectionUrl)}
        icon={destination.icon}
        indicator
        label={destination.label}
      />
    {/each}
  </nav>
  {#if showManagement}
    <nav aria-label="Manage destinations" class={cx(navigationGroup, navigationGroupDivider)} data-dock-divider>
      {#each desktopManagementLinks as destination (destination.href)}
        <NavigationLink
          active={isActiveShellDestination(shellPage, destination.href)}
          class={linkClass(isActiveShellDestination(shellPage, destination.href))}
          href={destinationHref(page, destination.href, selectionUrl)}
          icon={destination.icon}
          indicator
          label={destination.label}
        />
      {/each}
    </nav>
  {/if}
  <div class={railBottom}>
    {#if showManagement}
      {#if quotaRail}
        {@render quotaRail(quotaLinks)}
      {:else}
        {@render quotaLinks(providerQuota)}
      {/if}
    {/if}
    <div class={railFooter}><ThemeToggle /></div>
  </div>
</aside>

<nav
  aria-label="Report views"
  class={mobileNavigation}
  data-app-navigation="mobile"
  data-hydrated={navigationHydrated ? 'true' : 'false'}
  style:view-transition-name="workspace-mobile-navigation"
>
  {#each mobileDestinations.primary as destination (destination.label)}
    <NavigationLink
      active={destination.active}
      class={linkClass(destination.active, true)}
      href={destination.href}
      label={destination.label}
      preserveScroll={destination.preserveScroll ?? false}
    />
  {/each}
  <ManageButton
    active={mobileDestinations.manageActive}
    class={linkClass(mobileDestinations.manageActive, true)}
    controls={managePopoverId}
    onToggle={() => {
      manageOpen = !manageOpen;
    }}
    open={manageOpen}
    bind:element={manageButton}
  />
</nav>
{#if manageOpen}
  <nav aria-label="Manage destinations" class={managePopover} id={managePopoverId}>
    <span class={css({ color: 'muted', fontSize: '12px', fontWeight: 600, px: '10px', py: '6px' })}>Manage</span>
    {#each mobileDestinations.overflow as destination (destination.label)}
      <NavigationLink
        active={destination.active}
        class={linkClass(destination.active)}
        href={destination.href}
        icon={destination.icon}
        label={destination.label}
      />
    {/each}
    <div
      class={cx(
        railFooter,
        css({ borderTop: '1px solid token(colors.line)', pt: '10px', px: '10px', color: 'muted', fontSize: '12px' }),
      )}
    >
      <span>Appearance</span><ThemeToggle />
    </div>
  </nav>
{/if}
