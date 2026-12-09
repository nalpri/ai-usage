import { type ProjectGroupConfig, projectSourceSelectorKey } from '@ai-usage/report-core/project-group';
import type { UsageReportWarning } from '@ai-usage/report-core/report-data';

/** The sentence of a project group save refused because its groups changed after they were read. */
export const PROJECT_GROUPS_CHANGED_SENTENCE =
  'Project groups changed since this report was read. Save again once it shows the new data.';

/**
 * The project group editor's save. A save names the revision its groups were read at, and the engine
 * replaces the groups only while they still equal that revision's (ADR 0116). When the view has not moved
 * by the time an accepted save resolves on the client (once the read it triggers has landed or failed),
 * the editor shows the groups it wrote, which no revision it has read holds
 * (`projectGroupEditorListAfterSave`): while the view still shows the
 * revision that save was built on (a session detail keeps it open, or the publication has not been read
 * yet), a later save from the editor cannot name its base, and is refused with the stale sentence
 * without being sent. Sent at that revision, it would pass the engine's comparison as soon as another
 * writer put the groups back to that revision's, and undo that writer's change. The refusal ends when
 * the view shows another revision.
 */
export const createEditorProjectGroupPersist = (
  persist: (groups: readonly ProjectGroupConfig[], revision: string) => Promise<void>,
): ((groups: readonly ProjectGroupConfig[], revision: string) => Promise<void>) => {
  let savedFrom: string | undefined;
  return async (groups, revision) => {
    if (revision === savedFrom) {
      throw new Error(PROJECT_GROUPS_CHANGED_SENTENCE);
    }
    await persist(groups, revision);
    savedFrom = revision;
  };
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
