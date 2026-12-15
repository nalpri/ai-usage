import { harnessKeys, harnessLabel, isHarnessKey } from '@ai-usage/report-core/harness-metadata';
import { isCodexQuotaAvailabilityWindow, type ProviderQuotaHistoryResult } from '@ai-usage/report-core/provider-quota';
import { type ProviderStatus, providerStatusWithFeedFreshness } from '@ai-usage/report-core/provider-status';
import type { DashboardSearch } from '../../foundation/dashboard/dashboard-search';
import type { FilterChoice } from '../report/breakdown/selection';

type Criteria = Pick<DashboardSearch, 'machine' | 'harness'>;
export const providerName = (key: string) => (isHarnessKey(key) ? harnessLabel(key) : key);
export function matchesMachine(machineId: string | undefined, search: Criteria) {
  return !search.machine.length || (machineId !== undefined && search.machine.includes(machineId));
}

export const accountKey = (head: ProviderStatus) => JSON.stringify([head.key, head.machineId, head.source]);

function addHeads(
  heads: ProviderStatus[],
  names: Map<string, string>,
  machines: Map<string, string>,
  latest: Map<string, ProviderStatus>,
  search: Criteria,
  now: Date,
) {
  for (const head of heads) {
    const key = head.key.split(':')[0]!;
    if (!names.has(key)) {
      names.set(key, head.label);
    }
    if (head.machineId) {
      machines.set(head.machineId, head.machineLabel ?? head.machineId);
    }
    const id = accountKey(head);
    if (!matchesMachine(head.machineId, search) || (latest.get(id)?.generatedAt ?? '') > head.generatedAt) {
      continue;
    }
    const windows = head.windows.filter((item) => key !== 'codex' || !isCodexQuotaAvailabilityWindow(item.id));
    latest.set(id, providerStatusWithFeedFreshness({ ...head, windows }, now));
  }
}

export function quotaCatalogue(
  rail: ProviderQuotaHistoryResult | undefined,
  history: ProviderQuotaHistoryResult | undefined,
  focus: string,
  search: Criteria,
  now: Date,
) {
  const names = new Map<string, string>(harnessKeys.map((k) => [k, harnessLabel(k)]));
  const machines = new Map<string, string>();
  const latest = new Map<string, ProviderStatus>();
  for (const result of [rail, history]) {
    addHeads(result?.latest ?? [], names, machines, latest, search, now);
    for (const point of result?.points ?? []) {
      if (!names.has(point.providerKey)) {
        names.set(point.providerKey, point.providerLabel);
      }
      if (!machines.has(point.machineId)) {
        machines.set(point.machineId, point.machineLabel ?? point.machineId);
      }
    }
  }
  if (!names.has(focus)) {
    names.set(focus, focus);
  }
  const choices: FilterChoice[] = [];
  for (const [key, label] of names) {
    choices.push({ dimension: 'harness', key: providerName(key), label });
  }
  for (const [key, label] of machines) {
    choices.push({ dimension: 'machine', key, label });
  }
  const providers = Array.from(names, ([key, label]) => {
    const heads = [...latest.values()].filter((head) => head.key.split(':')[0] === key);
    const accounts = heads.filter(
      (head) =>
        head.source === 'live-api' ||
        !heads.some((h) => h.source === 'live-api' && h.machineId === head.machineId && h.key === head.key),
    );
    return { key, label, accounts };
  }).filter(({ key }) => !search.harness.length || search.harness.includes(providerName(key)));
  return { choices, providers };
}
