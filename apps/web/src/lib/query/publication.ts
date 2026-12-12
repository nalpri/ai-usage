import { skillObservationsKey } from './identities/skills';
import { type CollectionSwrQueryKey, type CurrentAliasQueryKey, currentAliasKey } from './keys';

const reportManifestFamily = 'report-manifest';
const reportBootstrapFamily = 'report-bootstrap';
const reportActivityRangeFamily = 'report-activity-range';

export const currentReportAliasKeys = (): readonly [CurrentAliasQueryKey, CurrentAliasQueryKey] => [
  currentAliasKey(reportManifestFamily),
  currentAliasKey(reportBootstrapFamily),
];

/**
 * The shell's activity range family: current-alias reads of the served revision, one per selection
 * (`reportActivityRangeSelectionKey`), so a publication moves them all.
 */
export const reportActivityRangeKey = (): CurrentAliasQueryKey => currentAliasKey(reportActivityRangeFamily);

/** The activity range of one selection, named by the selection's identity. */
export const reportActivityRangeSelectionKey = (selectionIdentity: string): CurrentAliasQueryKey =>
  currentAliasKey(reportActivityRangeFamily, selectionIdentity);

export type PublicationInvalidatedQueryKey = CollectionSwrQueryKey | CurrentAliasQueryKey;

/**
 * Everything a completed publication cycle makes stale.
 *
 * The trigger is the *cycle*, not a new revision — see `publicationIdentity` in the source-control
 * service. A cycle that leaves the report rows identical renews the current revision rather than
 * assembling a new one, and an observation-only sweep is exactly that shape.
 *
 * Both families here are dependents of the cycle rather than of the revision. Skill observations
 * are written by it, so this is their immediate producer-driven freshness path; their named policy
 * also revalidates the time-bounded completeness proof on an interval and on focus. The report
 * aliases move too: a renewal rewrites the served revision's `publishedAt` and `expiresAt`, which
 * the manifest carries. The shell's activity range is read from the current revision, so a new one
 * (and its `generatedAt`, which anchors every selection's window) is announced the same way.
 */
export const publicationInvalidatedKeys = (): readonly PublicationInvalidatedQueryKey[] => [
  ...currentReportAliasKeys(),
  reportActivityRangeKey(),
  skillObservationsKey(),
];

/**
 * Whether a published key names every query of its family rather than one query: the activity range
 * holds one query per selection under its family key, every other published key is one query.
 */
export const publicationKeyCoversFamily = (queryKey: PublicationInvalidatedQueryKey): boolean =>
  queryKey[2] === reportActivityRangeFamily;
