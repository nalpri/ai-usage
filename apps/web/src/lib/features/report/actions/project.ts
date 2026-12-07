import { type ProjectGroupConfig, projectSourceSelectorKey } from '@ai-usage/report-core/project-group';
import type { UsageReportWarning } from '@ai-usage/report-core/report-data';

export type SaveProjectGroups = (groups: readonly ProjectGroupConfig[], revision: string) => Promise<void>;

/**
 * What the report says about the project groups it shows: the revision they were read at; or that
 * the report was invalidated (by a save, a new publication or a failed read) and has not been read
 * again; or that the view keeps it at a revision older than the current publication (an open
 * session detail, or a Sessions exploration until its new data is applied), so its groups may
 * predate a write the engine already accepted and no read will come until the operator moves on.
 * `detailOpen` says which way out exists: while a detail is open, "Apply new session data" is
 * disabled and closing the detail is the one; otherwise applying the new session data is.
 */
export type ReportGroupsRead =
  | { readonly kind: 'read'; readonly revision: string }
  | { readonly kind: 'not-read-again' }
  | { readonly kind: 'older-than-publication'; readonly detailOpen: boolean };

/**
 * Saves `groups`, read at `revision`, only from groups the report has read after the last accepted
 * write: refused while the report has not been read again, while the view keeps an older revision
 * than the publication, or when it has changed since.
 */
export const saveProjectGroupsAtRevision = async (
  groups: readonly ProjectGroupConfig[],
  revision: string,
  currentRead: () => ReportGroupsRead,
  save: SaveProjectGroups,
): Promise<void> => {
  const read = currentRead();
  if (read.kind === 'not-read-again') {
    throw new Error('Project groups can be saved again once the report has been read again.');
  }
  if (read.kind === 'older-than-publication') {
    throw new Error(
      `Project groups can be saved once the report shows the new data: ${read.detailOpen ? 'close the session detail' : 'apply the new session data'}.`,
    );
  }
  if (read.revision !== revision) {
    throw new Error('The report changed before project groups could be saved.');
  }
  await save(groups, revision);
};

export const projectGroupsAfterWarningCleanup = (
  groups: readonly ProjectGroupConfig[],
  warning: UsageReportWarning,
): readonly ProjectGroupConfig[] => {
  const groupId = warning.groupId;
  if (!groupId) {
    throw new Error('This project-group warning does not identify a group to clean up.');
  }
  if (!groups.some((group) => group.id === groupId)) {
    throw new Error(`Project group ${groupId} is no longer available to clean up.`);
  }
  const removed = new Set((warning.selectors ?? []).map(projectSourceSelectorKey));
  return groups
    .filter((group) => warning.reason !== 'unmatched-group' || group.id !== groupId)
    .map((group) =>
      group.id === groupId
        ? { ...group, sources: group.sources.filter((source) => !removed.has(projectSourceSelectorKey(source))) }
        : group,
    )
    .filter((group) => group.sources.length > 0);
};
