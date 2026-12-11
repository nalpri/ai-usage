import type { CampaignLabelOverride } from './campaign-label';
import type { ProjectGroupConfig } from './project-group';
import type { SourcePolicyOverrides } from './source-control';
import type { RoutingConfig } from './work-executors';

export interface ProjectAliasEntry {
  match: string[];
  name: string;
}

/** One `gh` login whose stored token answers pull request reads for one repository owner. */
export interface AiUsageGitHubAccountConfig {
  ghUser: string;
  host: 'github.com';
  owner: string;
}

/**
 * User-home only (ADR 0051). Absent means the pull request source runs through the CLI's active
 * account whenever `gh` is installed; `enabled: false` records a disabled run instead.
 */
export interface AiUsageGitHubConfig {
  accounts?: AiUsageGitHubAccountConfig[];
  enabled?: boolean;
  /**
   * Remote host alias → GitHub host, beside what `~/.ssh/config` declares (ADR 0081): a remote
   * written `git@github-perso.com:owner/repo` is the same repository as its `github.com` PRs.
   */
  hostAliases?: Record<string, string>;
  /** Branch names that are never one task's work, beside main, master, develop and trunk. */
  sharedBranches?: string[];
}

/**
 * User-home only (ADR 0054). Absent means the Jira issue source runs through the Atlassian CLI's
 * signed-in session whenever `acli` is installed; `enabled: false` records a disabled run instead.
 * `site` names the Jira site the explicit keys belong to, for the operator's record; this version
 * does not pass it to the CLI.
 */
export interface AiUsageJiraConfig {
  enabled?: boolean;
  /**
   * Status names (case-insensitive) in which a ticket is someone else's step once its pull
   * requests merged, such as a review or QA column. Workflows name them; nothing is assumed.
   */
  handedOffStatuses?: string[];
  site?: string;
}

export interface AiUsageConfig {
  campaignLabelOverrides?: CampaignLabelOverride[];
  cursor?: {
    usageExportPaths?: string[];
    usageExportDir?: string;
    reconcileWindowMs?: number;
    clusterGapMs?: number;
    maxSessionSpanMs?: number;
    user?: string;
  };
  /** Home-only delegation policy (ADR 0077); the section is shape-gated here and parsed by `parseDelegationConfig`. */
  delegation?: unknown;
  github?: AiUsageGitHubConfig;
  jira?: AiUsageJiraConfig;
  projectAliases?: ProjectAliasEntry[];
  projectGroups?: ProjectGroupConfig[];
  /** Home-only review routing declarations (`routing.executors[]`); entries are parsed by `parseExecutorDeclarations`. */
  routing?: RoutingConfig;
  skills?: unknown;
  sourcePolicies?: SourcePolicyOverrides;
}
