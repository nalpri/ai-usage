import { reportUnexpectedPrefetchFailure } from './prefetch-errors';

/** How a Retry of an unavailable region ended: its owner answered, or the Retry failed. */
export type UnavailableRegionRetryOutcome = 'answered' | 'failed';

/**
 * Asks the owner of an unavailable region again. A rejection is a failed Retry, which the region announces;
 * only an unexpected one is reported as a defect (an expected, named failure stays a state on screen).
 */
export const askUnavailableRegionRetry = async (
  onRetry: () => Promise<void>,
): Promise<UnavailableRegionRetryOutcome> => {
  try {
    await onRetry();
    return 'answered';
  } catch (cause) {
    reportUnexpectedPrefetchFailure(cause);
    return 'failed';
  }
};

/** The status an unavailable region announces, after a failed Retry included. */
export const unavailableRegionStatus = (label: string, retryFailed: boolean): string =>
  `${label} is temporarily unavailable.${retryFailed ? ' Retry failed. Try again.' : ''}`;
