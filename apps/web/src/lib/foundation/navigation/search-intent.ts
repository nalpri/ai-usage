export interface SearchNavigationOptions {
  keepFocus?: boolean;
  replace?: boolean;
  resetScroll?: boolean;
}

/** Returns whether a navigation was sent: none is sent when the canonical address is already there. */
export type SearchNavigationIntent<Search> = (
  update: (current: Search) => Search,
  options?: SearchNavigationOptions,
) => boolean;
