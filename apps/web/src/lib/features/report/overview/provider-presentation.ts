import {
  limitWindowRemainingPercent,
  limitWindowUsedPercent,
  type ProviderLimitWindow,
} from '@ai-usage/report-core/provider-status';
import { fmtDate, fmtPct } from '../../../foundation/presentation/format';

type WindowPercents = Pick<ProviderLimitWindow, 'remainingPercent' | 'usedPercent'>;

// Both labels read either published direction, as the rail does, so a remaining-only window never
// reads "Unknown usage" here and a percentage there.
export const providerPercentLabel = (window: WindowPercents): string => {
  const usedPercent = limitWindowUsedPercent(window);
  return usedPercent === null ? 'Unknown usage' : fmtPct(usedPercent);
};

export const providerRemainingLabel = (window: WindowPercents): string => {
  const remainingPercent = limitWindowRemainingPercent(window);
  return remainingPercent === null ? 'Remaining unknown' : `${fmtPct(remainingPercent)} remaining`;
};

export const providerResetLabel = (window: Pick<ProviderLimitWindow, 'resetsAt'>): string =>
  window.resetsAt ? `Resets ${fmtDate(window.resetsAt)}` : 'Reset time unknown';

export const providerWindowAriaLabel = (
  providerLabel: string,
  window: Pick<ProviderLimitWindow, 'label' | 'remainingPercent' | 'resetsAt' | 'usedPercent'>,
): string => {
  const usedPercent = limitWindowUsedPercent(window);
  const remainingPercent = limitWindowRemainingPercent(window);
  const used = usedPercent === null ? 'unknown used percent' : `${usedPercent.toFixed(0)} percent used`;
  const remaining =
    remainingPercent === null ? 'unknown remaining percent' : `${remainingPercent.toFixed(0)} percent remaining`;
  const reset = window.resetsAt ? `resets ${fmtDate(window.resetsAt)}` : 'reset time unknown';
  return `${providerLabel} ${window.label}: ${used}, ${remaining}, ${reset}`;
};
