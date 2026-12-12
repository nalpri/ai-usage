import { createContext, getContext, setContext } from 'svelte';
import {
  createNavigationHeading,
  type SentNavigationCell,
  type SvelteGotoOptions,
} from '../../foundation/navigation/svelte/navigation';
import { isReportPathname } from '../sessions/detail/session-route';

type ShellGotoOptions = SvelteGotoOptions & { readonly state?: App.PageState };
type FrameworkGotoOptions = Omit<ShellGotoOptions, 'preserveScroll'>;
type ShellGoto = (url: string | URL, options?: ShellGotoOptions) => Promise<void>;

export interface ShellNavigationIntent {
  readonly preserveScroll: boolean;
  readonly replace: boolean;
}

export interface ShellNavigationOwner {
  /** From `beforeNavigate`: takes the intent of the shell goto to `url`, once. */
  readonly consumeIntent: (type: string, url: { readonly href: string } | null) => ShellNavigationIntent;
  readonly goto: ShellGoto;
  /**
   * The address the report is heading to (`NavigationPort.headingUrl`): every report request and
   * every link to a report view is built on it. `null` while a navigation leaves the report.
   */
  readonly headingUrl: () => URL | null;
  /** From `afterNavigate`: a navigation landed. */
  readonly landed: () => void;
  /**
   * From `onNavigate`: the intent of a shell goto to `url` that is still pending, left in place.
   * SvelteKit 3 skips `beforeNavigate` for a goto that starts while another navigation is in
   * flight, so no `consumeIntent` takes that goto's intent; it lasts until the goto settles.
   */
  readonly peekIntent: (type: string, url: { readonly href: string } | null) => ShellNavigationIntent;
}

const unmarkedNavigation: ShellNavigationIntent = { preserveScroll: false, replace: false };

const frameworkGotoOptions = (options: ShellGotoOptions | undefined): FrameworkGotoOptions | undefined => {
  if (options?.preserveScroll === undefined) {
    return options;
  }
  const { preserveScroll: _consumedByShell, ...frameworkOptions } = options;
  return frameworkOptions;
};

/**
 * SvelteKit's beforeNavigate exposes neither goto's `replace` option nor the scroll preservation
 * SvelteKit 3 no longer has an option for. Keep both intents beside the shell which owns history
 * keys and scroll, scoped to the exact destination and lifetime of each navigation. An aborted or
 * rejected goto cannot leave a mark for an unrelated later navigation.
 */
export const createShellNavigationOwner = (port: {
  readonly currentUrl: () => { readonly href: string };
  readonly goto: (url: string | URL, options?: FrameworkGotoOptions) => Promise<void>;
  /**
   * SvelteKit's `navigating`, passed as is. Its `to.url` is one object per navigation the router
   * starts; the heading tells navigations apart by that object, so it is read here, never copied.
   */
  readonly navigating?: { readonly to: { readonly url: URL } | null };
  /** Where the heading keeps what was sent: reactive state lets the rendered links follow it. */
  readonly sent?: SentNavigationCell;
}): ShellNavigationOwner => {
  const pending = new Map<string, ShellNavigationIntent & { readonly identity: symbol }>();
  // Every shell goto (report requests included) goes through `heading.track`.
  const heading = createNavigationHeading({
    currentUrl: () => new URL(port.currentUrl().href),
    navigatingUrl: () => port.navigating?.to?.url ?? null,
    ...(port.sent === undefined ? {} : { sent: port.sent }),
    staysOnPage: (url) => isReportPathname(url.pathname),
  });
  const send = heading.track(port.goto);
  return {
    headingUrl: heading.headingUrl,
    landed: heading.landed,
    consumeIntent: (type, url) => {
      if (type !== 'goto' || url === null) {
        return unmarkedNavigation;
      }
      const intent = pending.get(url.href);
      if (!intent) {
        return unmarkedNavigation;
      }
      pending.delete(url.href);
      return { preserveScroll: intent.preserveScroll, replace: intent.replace };
    },
    goto: async (url, options) => {
      const identity = Symbol('navigation');
      const href = new URL(url, port.currentUrl().href).href;
      pending.set(href, {
        identity,
        preserveScroll: options?.preserveScroll === true,
        replace: options?.replace === true,
      });
      try {
        await send(url, frameworkGotoOptions(options));
      } finally {
        if (pending.get(href)?.identity === identity) {
          pending.delete(href);
        }
      }
    },
    peekIntent: (type, url) => {
      const intent = type === 'goto' && url !== null ? pending.get(url.href) : undefined;
      return intent ? { preserveScroll: intent.preserveScroll, replace: intent.replace } : unmarkedNavigation;
    },
  };
};

export const [useShellNavigationOwner, provideShellNavigationOwner] = createContext<ShellNavigationOwner>();

// The shell owns the address in flight. Standalone surfaces rendered without
// a router have no selection and link directly to the supplied destination.
type DestinationHref = (destination: string) => string;
const destinationKey = Symbol('destination-href');
export const provideDestinationHref = (href: DestinationHref): void => {
  setContext(destinationKey, href);
};
export const useDestinationHref = (): DestinationHref =>
  getContext<DestinationHref | undefined>(destinationKey) ?? ((destination) => destination);
