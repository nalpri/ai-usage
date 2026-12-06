declare global {
  // biome-ignore lint/style/noNamespace: SvelteKit augments its generated global App contract through this namespace.
  namespace App {
    interface Error {
      message: string;
      /** Set only when the report could not be served: the closed reason its sentence came from. */
      reason?: import('@ai-usage/web-contract/report').ReportUnavailableReason;
    }

    interface Locals {
      quotaE2eFailure?: boolean;
      runtimeMode?: import('./lib/foundation/runtime-mode').RuntimeMode;
      shellE2eError?: boolean;
    }

    interface PageState {
      readonly aiUsageNavigationKey?: string;
      /** Set when the session panel opened from the report, so closing travels back to the list entry. */
      readonly aiUsageSessionPanel?: { readonly openedFromReport: true };
      readonly aiUsageSessionWindowAnchorConsumed?: true;
    }
  }
}

export {};
