import {
  matchesSessionQuery,
  type SessionLookupRequest,
  type SessionLookupSource,
  type SessionPageItem,
  type SessionPresentationRow,
  type SessionQueryRequest,
  sessionLookupSourceFor,
  sessionNeighborFingerprint,
} from '@ai-usage/report-core/session-query';
import {
  sessionAnalysisTargetForOverviewRow,
  sessionAnalysisTargetForPageItem,
  sessionAnalysisTargetForSession,
} from '../../../foundation/session/session-analysis-target';
import { campaignSessionSelectionQuery } from '../../report/actions/campaign-session-controls-binding';
import type { SessionRoute } from './session-route';
import type { SessionSelectionInput } from './types';

interface CampaignPageLike {
  readonly items: readonly SessionPresentationRow[];
  readonly root: SessionPresentationRow | null;
  readonly sessionCount: number;
}

export interface DetailSelectionWindow {
  readonly campaignChildren: ReadonlyMap<string, CampaignPageLike>;
  readonly campaignSessions: ReadonlyMap<string, CampaignPageLike>;
  readonly items: readonly SessionPageItem[];
  readonly query: SessionQueryRequest;
  readonly requestedNeighbor?: string | null;
  readonly sessionCount: number;
  readonly timeZone: string;
}

export interface DetailSelectionInput {
  /** Aggregate campaign item fetched for a campaign route the window did not hold. */
  readonly campaignLookup: SessionPageItem | null | undefined;
  readonly campaignLookupRevision?: string;
  /** Rows the reader was looking at when the panel opened (Overview top sessions, campaign members). */
  readonly contextRows: readonly SessionPresentationRow[];
  readonly lookupRevision?: string;
  /** Presentation row fetched for a session route the window did not hold. */
  readonly lookupRow: SessionPresentationRow | null | undefined;
  readonly revision: string | undefined;
  readonly route: SessionRoute | null;
  /** The served Sessions window when the Sessions destination is focused. */
  readonly window: DetailSelectionWindow | undefined;
}

export type DetailSelectionState =
  | { readonly kind: 'closed' }
  | { readonly kind: 'loading'; readonly lookup: 'campaign' | 'session' }
  | { readonly kind: 'missing'; readonly route: SessionRoute }
  | { readonly kind: 'open'; readonly selection: SessionSelectionInput };

const withRevision = (revision: string | undefined): { revision?: string } =>
  revision === undefined ? {} : { revision };

const memberSelection = (
  window: DetailSelectionWindow,
  campaignKey: string,
  page: CampaignPageLike,
  row: SessionPresentationRow,
): SessionSelectionInput => ({
  query: campaignSessionSelectionQuery(window.query, campaignKey),
  row,
  target: sessionAnalysisTargetForSession(row),
  total: page.sessionCount,
});

const sessionSelectionInWindow = (window: DetailSelectionWindow, rowId: string): SessionSelectionInput | undefined => {
  // Member pages hold plain session rows, including the root as a session of
  // its own; they come first so a root's session URL never shows its campaign.
  for (const pages of [window.campaignSessions, window.campaignChildren]) {
    for (const [campaignKey, page] of pages) {
      const row = page.root?.rowId === rowId ? page.root : page.items.find((candidate) => candidate.rowId === rowId);
      if (row) {
        return memberSelection(window, campaignKey, page, row);
      }
    }
  }
  // A top-level item is a campaign aggregate; only a campaign of one is also the session itself.
  const topLevel = window.items.find((item) => item.row.rowId === rowId && (item.row.campaignTotalCount ?? 1) <= 1);
  if (topLevel) {
    return {
      query: window.query,
      row: topLevel.row,
      target: sessionAnalysisTargetForSession(topLevel.row),
      total: window.sessionCount,
    };
  }
};

const campaignSelectionFor = (
  item: SessionPageItem,
  window: DetailSelectionWindow | undefined,
  revision: string | undefined,
): SessionSelectionInput =>
  window
    ? { query: window.query, row: item.row, target: sessionAnalysisTargetForPageItem(item), total: window.sessionCount }
    : { ...withRevision(revision), row: item.row, target: sessionAnalysisTargetForPageItem(item) };

/** A keyboard step belongs to the exact row, filters, order and revision that supplied its neighbor. */
export const neighborStepKey = (query: SessionQueryRequest, rowId: string): string =>
  `${query.revision}:${sessionNeighborFingerprint({ query, rowId })}`;

/**
 * A step from the report can cross a page boundary or reach a collapsed campaign's child.
 * A direct URL outside the loaded window has no prior navigation context.
 */
const sessionOutsidePage = (
  row: SessionPresentationRow,
  revision: string | undefined,
  window: DetailSelectionWindow | undefined,
): SessionSelectionInput => {
  const selection = { ...withRevision(revision), row, target: sessionAnalysisTargetForSession(row) };
  if (
    window?.requestedNeighbor &&
    window.query.revision === revision &&
    window.requestedNeighbor === neighborStepKey(window.query, row.rowId) &&
    matchesSessionQuery(row, window.query, window.timeZone)
  ) {
    return { ...selection, query: window.query, total: window.sessionCount };
  }
  return selection;
};

/**
 * The panel's selection follows the URL. A route names a row; the row comes
 * from the loaded Sessions window, from the rows the reader was looking at,
 * or from an exact lookup at the served revision. Nothing here fetches: the
 * owner runs the lookups this function asks for through `loading`.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
export const resolveDetailSelection = (input: DetailSelectionInput): DetailSelectionState => {
  const { route } = input;
  if (route === null) {
    return { kind: 'closed' };
  }
  if (route.kind === 'campaign') {
    const item = input.window?.items.find((candidate) => candidate.campaignKey === route.campaignKey);
    if (item) {
      return { kind: 'open', selection: campaignSelectionFor(item, input.window, input.revision) };
    }
    const contextRow = input.contextRows.find(
      (row) => row.campaignKey === route.campaignKey && row.campaignTotalCount !== undefined,
    );
    if (contextRow) {
      return {
        kind: 'open',
        selection: {
          ...withRevision(input.revision),
          row: contextRow,
          target: sessionAnalysisTargetForOverviewRow(contextRow),
        },
      };
    }
    if (input.campaignLookup === undefined) {
      return { kind: 'loading', lookup: 'campaign' };
    }
    if (input.campaignLookup === null) {
      return { kind: 'missing', route };
    }
    const lookupRevision = input.campaignLookupRevision ?? input.revision;
    return {
      kind: 'open',
      selection: campaignSelectionFor(
        input.campaignLookup,
        input.window?.query.revision === lookupRevision ? input.window : undefined,
        lookupRevision,
      ),
    };
  }
  const inWindow = input.window ? sessionSelectionInWindow(input.window, route.rowId) : undefined;
  if (inWindow) {
    return { kind: 'open', selection: inWindow };
  }
  // Context rows may be table rows, which aggregate campaigns; a session URL takes only plain rows.
  const contextRow = input.contextRows.find((row) => row.rowId === route.rowId && (row.campaignTotalCount ?? 1) <= 1);
  if (contextRow) {
    return { kind: 'open', selection: sessionOutsidePage(contextRow, input.revision, input.window) };
  }
  if (input.lookupRow === undefined) {
    return { kind: 'loading', lookup: 'session' };
  }
  if (input.lookupRow === null) {
    return { kind: 'missing', route };
  }
  const lookupRevision = input.lookupRevision ?? input.revision;
  const window = input.window?.query.revision === lookupRevision ? input.window : undefined;
  const campaignKey = input.lookupRow.campaignKey;
  if (window && campaignKey !== undefined && campaignKey !== route.rowId) {
    const page = window.campaignSessions.get(campaignKey) ?? window.campaignChildren.get(campaignKey);
    if (page) {
      return { kind: 'open', selection: memberSelection(window, campaignKey, page, input.lookupRow) };
    }
  }
  return { kind: 'open', selection: sessionOutsidePage(input.lookupRow, lookupRevision, window) };
};

/** A row that aggregates a campaign (it carries member counts) opens the campaign; any other row opens the session. */
export const routeForRow = (row: SessionPresentationRow): SessionRoute =>
  row.campaignKey !== undefined && (row.campaignTotalCount ?? 1) > 1
    ? { campaignKey: row.campaignKey, kind: 'campaign' }
    : { kind: 'session', rowId: row.rowId };

/**
 * The route a selection navigates to: a campaign root opens the campaign,
 * everything else the session. A neighbor row reached with j/k carries no
 * campaign target, so the loaded window decides whether it is a root.
 */
export const routeForSelection = (
  selection: SessionSelectionInput,
  window?: Pick<DetailSelectionWindow, 'items'>,
): SessionRoute => {
  if (selection.target?.kind === 'campaign-root') {
    return { campaignKey: selection.target.campaignKey, kind: 'campaign' };
  }
  if (selection.target?.kind === 'session') {
    return { kind: 'session', rowId: selection.target.reportRowId };
  }
  const rootItem = window?.items.find((item) => item.row.rowId === selection.row.rowId);
  if (rootItem && (rootItem.row.campaignTotalCount ?? 1) > 1) {
    return { campaignKey: rootItem.campaignKey, kind: 'campaign' };
  }
  return { kind: 'session', rowId: selection.row.rowId };
};

/** The source session a row reads, or null when the row does not carry a whole source identity. */
export const sessionSourceIdentity = (row: SessionPresentationRow): SessionLookupSource | null =>
  sessionLookupSourceFor(row);

/** The session a session route last showed, kept so a newer revision can find it again. */
export interface OpenedSession {
  readonly revision: string;
  readonly rowId: string;
  readonly source: SessionLookupSource;
}

const selectionRevision = (selection: SessionSelectionInput, revision: string | undefined): string | undefined =>
  selection.query?.revision ?? selection.revision ?? revision;

/**
 * Keeps the session the route shows. The previous answer stays while the route no longer resolves (a
 * newer revision moved its row identity), and is replaced only when the route shows its own row again.
 */
export const rememberOpenedSession = (
  previous: OpenedSession | null,
  input: {
    readonly revision: string | undefined;
    readonly route: SessionRoute | null;
    readonly state: DetailSelectionState;
  },
): OpenedSession | null => {
  const { route, state } = input;
  if (route?.kind !== 'session' || state.kind !== 'open' || state.selection.row.rowId !== route.rowId) {
    return previous;
  }
  const source = sessionSourceIdentity(state.selection.row);
  const revision = selectionRevision(state.selection, input.revision);
  if (source === null || revision === undefined) {
    return previous;
  }
  return previous?.rowId === route.rowId && previous.revision === revision
    ? previous
    : { revision, rowId: route.rowId, source };
};

/**
 * The lookup that finds an open session again after a newer revision moved its row identity: asked only
 * when the exact lookup answered missing for the row this route showed at another revision. Without a
 * remembered identity (a reload, a bookmark) nothing is asked and the route stays missing.
 */
export const sessionReresolveRequest = (input: {
  readonly exactRow: SessionPresentationRow | null | undefined;
  readonly opened: OpenedSession | null;
  readonly revision: string | undefined;
  readonly route: SessionRoute | null;
}): SessionLookupRequest | undefined => {
  const { opened, revision, route } = input;
  if (
    route?.kind !== 'session' ||
    input.exactRow !== null ||
    opened === null ||
    opened.rowId !== route.rowId ||
    revision === undefined ||
    revision === opened.revision
  ) {
    return;
  }
  return { revision, rowId: route.rowId, source: opened.source };
};

/** The lookup row the selection resolves from: the exact answer, then the re-resolved one while it is asked. */
export const sessionLookupRowWithReresolve = (
  exactRow: SessionPresentationRow | null | undefined,
  reresolve: { readonly asked: boolean; readonly row: SessionPresentationRow | null | undefined },
): SessionPresentationRow | null | undefined => (exactRow === null && reresolve.asked ? reresolve.row : exactRow);

/** What a missing detail route says. A session whose identity is unknown may only have a new link. */
export const missingDetailRouteMessage = (route: SessionRoute, identityKnown: boolean): string => {
  if (route.kind === 'campaign') {
    return 'This campaign is not part of the current report revision.';
  }
  return identityKnown
    ? 'This session is not part of the current report revision.'
    : 'This session is not part of the current report revision. A running or renamed session gets a new link at each update; open it again from the list.';
};
