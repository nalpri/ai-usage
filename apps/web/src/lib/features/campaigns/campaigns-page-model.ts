import { buildCampaignMap, type CampaignMap } from '@ai-usage/report-core/campaign-map';
import {
  parseSessionLookupRequest,
  type SessionPresentationRow,
  SessionQueryValidationError,
  sessionQueryFingerprint,
} from '@ai-usage/report-core/session-query';
import { campaignMapFixtureGeneratedAt } from '../../foundation/campaign-map-fixture';
import type { CampaignScrollState } from './campaign-virtual-window';
import type { CampaignExplorationRefresh } from './campaigns-exploration-state.svelte';
import type { CampaignExplorationAnchors, CampaignExplorationData } from './campaigns-query';

/** The report revision the page explores: what it last inspected, or the latest it can acquire. */
export interface CampaignRevision {
  readonly generatedAt: string;
  readonly revision: string;
}

/** The bootstrap fields the page reads its latest revision from. */
export interface CampaignBootstrapRevision {
  readonly bootstrap: { readonly support: { readonly generatedAt: string } };
  readonly manifest: { readonly revision: string };
}

/** A loaded campaign list entry, as far as the page reads it. */
export interface CampaignListEntry {
  readonly campaignKey: string;
  readonly row: Pick<SessionPresentationRow, 'projectKey'>;
}

/** A loaded page of one campaign's members, as far as the map reads it. */
export interface CampaignMemberPage {
  readonly itemCount: number;
  readonly items: readonly SessionPresentationRow[];
}

export type CampaignAnswerState = 'answered' | 'failed' | 'loading';

interface CampaignAnswer {
  readonly answersRequest: boolean;
  readonly isFetching: boolean;
  /** Of the first page of the list, if there is one. */
  readonly itemCount: number | undefined;
  readonly reportFailed: boolean;
  readonly requestFailed: boolean;
}

/** What the page says of its campaigns beside the ones it shows. */
export interface CampaignsTold {
  /** How many there are, or null where that is not known. */
  readonly count: number | null;
  readonly hierarchy: CampaignAnswerState;
  readonly list: CampaignAnswerState;
  /** Whether it says, when it shows none, that none matches. */
  readonly saysNone: boolean;
}

/** Only an answer to what was asked can say that there is nothing. A failure is one also while it is asked again. */
const answerStateFor = (input: CampaignAnswer): CampaignAnswerState => {
  if (input.requestFailed) {
    return 'failed';
  }
  if (input.isFetching) {
    return 'loading';
  }
  if (input.answersRequest) {
    return 'answered';
  }
  return input.reportFailed ? 'failed' : 'loading';
};

/** What the static pages say, which tell what has no answer. */
export const unansweredCampaignsTold = (input: CampaignAnswer): CampaignsTold => {
  const state = answerStateFor(input);
  return { count: input.itemCount ?? null, hierarchy: state, list: state, saysNone: state === 'answered' };
};

/** What the application in use says: whatever is not being asked for is told as answered. */
export const campaignsTold = (input: CampaignAnswer): CampaignsTold => {
  const state = input.isFetching ? 'loading' : 'answered';
  return {
    count: input.itemCount ?? 0,
    hierarchy: state,
    list: input.requestFailed ? 'failed' : state,
    saysNone: !input.isFetching,
  };
};

const isKey = (key: string | undefined): key is string => Boolean(key);

/** The fixed revision of the synthetic campaign map; a fresh value per call. */
export const syntheticCampaignRevision = (): CampaignRevision => ({
  revision: 'synthetic-campaign-map-v1',
  generatedAt: campaignMapFixtureGeneratedAt,
});

/** The latest revision a live bootstrap announces, or none before it is acquired. */
export const bootstrapCampaignRevision = (bootstrap: CampaignBootstrapRevision | null): CampaignRevision | null =>
  bootstrap ? { revision: bootstrap.manifest.revision, generatedAt: bootstrap.bootstrap.support.generatedAt } : null;

/** The presentation context a fitted timeline axis belongs to: the answered request and period. */
export const campaignTimelineContext = (
  visible: Pick<CampaignExplorationData, 'request' | 'timelineRange'> | undefined,
): string => (visible ? JSON.stringify([sessionQueryFingerprint(visible.request), visible.timelineRange]) : '');

/** The Agent Map of the selected campaign from its canonical root and loaded member pages. */
export const campaignMapFor = (
  campaignKey: string,
  root: SessionPresentationRow,
  memberPages: readonly CampaignMemberPage[],
): CampaignMap =>
  buildCampaignMap({
    campaignKey,
    children: memberPages.flatMap((entry) => entry.items),
    root,
    totalCount: (memberPages[0]?.itemCount ?? 0) + 1,
  });

/** Rows keyed by `rowId`: `extra` replaces a `primary` row with the same id, first-seen order kept. */
export const mergeRowsById = <Row extends { readonly rowId: string }>(
  primary: readonly Row[],
  extra: readonly Row[],
): Row[] => {
  const known = new Map(primary.map((row) => [row.rowId, row]));
  for (const row of extra) {
    known.set(row.rowId, row);
  }
  return [...known.values()];
};

/**
 * A directly looked-up session has no acquired neighbors yet. Do not make
 * j/k jump from an absent index to the first loaded campaign member.
 */
export const detailNavigationRowsFor = <Row extends { readonly rowId: string }>(
  selection: { readonly row: Row } | null,
  compatible: readonly Row[],
): readonly Row[] =>
  selection && !compatible.some((row) => row.rowId === selection.row.rowId) ? [selection.row] : compatible;

/** The lookup request for a session link, or none when the link's row id is not a valid one. */
export const optionalSessionLookupRequest = (
  revision: string,
  rowId: string,
): ReturnType<typeof parseSessionLookupRequest> | undefined => {
  try {
    return parseSessionLookupRequest({ revision, rowId });
  } catch (cause) {
    if (cause instanceof SessionQueryValidationError) {
      return;
    }
    throw cause;
  }
};

/** The matching-session depth and positions a refresh restores, keeping only rows still matched. */
export const matchingRestorationFor = (
  campaignKey: string,
  depth: number,
  candidates: readonly (string | undefined)[],
  matchedRows: readonly { readonly rowId: string }[],
) => ({
  campaignKey,
  depth,
  rowIds: candidates.filter((key): key is string => Boolean(key) && matchedRows.some((row) => row.rowId === key)),
});

/** The campaign a Project timeline anchor belongs to, when the loaded rows can tell. */
export const timelineCampaignAnchorFor = (
  timelineAnchor: string | undefined,
  items: readonly CampaignListEntry[],
  rows: readonly { readonly rowId: string }[],
  selectedKey: string,
): string | undefined => {
  if (timelineAnchor?.startsWith('campaign:')) {
    return timelineAnchor.slice('campaign:'.length);
  }
  if (timelineAnchor?.startsWith('project-continuation:')) {
    return timelineAnchor.slice('project-continuation:'.length);
  }
  if (timelineAnchor?.startsWith('project:')) {
    return items.find((item) => item.row.projectKey === timelineAnchor.slice('project:'.length))?.campaignKey;
  }
  if (timelineAnchor && rows.some((row) => row.rowId === timelineAnchor)) {
    return selectedKey;
  }
};

/** The campaign and member positions a refresh asks the next exploration to keep in view. */
export const refreshAnchorsFor = (input: {
  readonly campaignAnchor: string | undefined;
  readonly items: readonly CampaignListEntry[];
  readonly memberAnchor: string | undefined;
  readonly rows: readonly { readonly rowId: string }[];
  readonly selectedKey: string;
  readonly timelineAnchor: string | undefined;
}): CampaignExplorationAnchors => {
  const { campaignAnchor, items, memberAnchor, rows, selectedKey, timelineAnchor } = input;
  const timelineCampaignAnchor = timelineCampaignAnchorFor(timelineAnchor, items, rows, selectedKey);
  return {
    campaignKeys: [...new Set([campaignAnchor, timelineCampaignAnchor].filter(isKey))],
    memberRowIds: selectedKey
      ? { [selectedKey]: [rows.some((row) => row.rowId === memberAnchor) ? memberAnchor : undefined].filter(isKey) }
      : {},
  };
};

/** What a refresh onto `latest` keeps: matched positions, list and member anchors, acquired depths. */
export const campaignRefreshFor = (input: {
  readonly campaignView: 'list' | 'timeline';
  readonly items: readonly CampaignListEntry[];
  readonly latest: CampaignRevision;
  readonly listPageCount: number;
  readonly matchedRows: readonly { readonly rowId: string }[];
  /** The loaded depth of the matching-session search, or none when no search is answered. */
  readonly matchingDepth: number | null;
  readonly memberPageCount: number;
  /** The scroll positions of the four virtual lists. */
  readonly navigation: Readonly<
    Record<'listNavigation' | 'mapNavigation' | 'searchNavigation' | 'timelineNavigation', CampaignScrollState>
  >;
  readonly rows: readonly { readonly rowId: string }[];
  readonly selectedKey: string;
  readonly selectedSessionId: string;
}): CampaignExplorationRefresh => {
  const { matchedRows, matchingDepth, navigation, rows, selectedKey } = input;
  return {
    matchingRestoration:
      matchingDepth === null
        ? null
        : matchingRestorationFor(
            selectedKey,
            matchingDepth,
            [navigation.searchNavigation.anchor?.key, input.selectedSessionId],
            matchedRows,
          ),
    anchors: refreshAnchorsFor({
      campaignAnchor: navigation.listNavigation.anchor?.key,
      items: input.items,
      memberAnchor:
        input.campaignView === 'timeline'
          ? navigation.timelineNavigation.anchor?.key
          : navigation.mapNavigation.anchor?.key,
      rows,
      selectedKey,
      timelineAnchor: navigation.timelineNavigation.anchor?.key,
    }),
    listPageCount: input.listPageCount,
    memberPageCount: input.memberPageCount,
    selectedKey,
    inspected: input.latest,
  };
};

/** A campaign's last recorded activity as a UTC date and clock. */
export const recordedAt = (row: Pick<SessionPresentationRow, 'activeDate' | 'date' | 'endDate'>): string => {
  const value = row.activeDate ?? row.endDate ?? row.date;
  const date = new Date(value ?? '');
  if (!Number.isFinite(date.getTime())) {
    return 'Time not recorded';
  }
  const month = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][
    date.getUTCMonth()
  ];
  const clock = date.toISOString().slice(11, 16);
  return `${date.getUTCDate()} ${month} ${date.getUTCFullYear()}, ${clock} UTC`;
};

/** A campaign's session count, naming the filtered share when the list filters hide some. */
export const sessionCount = (row: Pick<SessionPresentationRow, 'campaignTotalCount' | 'campaignVisibleCount'>) => {
  const total = row.campaignTotalCount ?? 1;
  const visibleCount = row.campaignVisibleCount ?? total;
  if (visibleCount !== total) {
    return `${visibleCount} of ${total} sessions`;
  }
  return `${total} ${total === 1 ? 'session' : 'sessions'}`;
};
