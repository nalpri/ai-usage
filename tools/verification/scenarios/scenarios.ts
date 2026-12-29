import type { Scenario } from '../replay/replay';
import { cliPortableFiles } from './cli-portable-files';
import { cliRefusedLines } from './cli-refused-lines';
import { cliReports } from './cli-reports';
import { cliStoredLookups } from './cli-stored-lookups';
import { cliWorkContext } from './cli-work-context';
import { collectionCheckouts, collectionCheckoutsWithoutGit } from './collection-checkouts';
import { collectionClaudeHistories } from './collection-claude-histories';
import { collectionCodexHistories } from './collection-codex-histories';
import { collectionCodexQuotas } from './collection-codex-quotas';
import { collectionCursorExports } from './collection-cursor-exports';
import { collectionCursorHistories } from './collection-cursor-histories';
import { collectionDesktopRegistry } from './collection-desktop-registry';
import { collectionJiraIssues } from './collection-jira-issues';
import { collectionJiraIssuesKilled } from './collection-jira-issues-killed';
import {
  collectionJiraIssuesRefused,
  collectionJiraIssuesTooSlow,
  collectionJiraIssuesWithoutAcli,
} from './collection-jira-issues-refused';
import { collectionOpencodeHistories } from './collection-opencode-histories';
import {
  collectionPullRequests,
  collectionPullRequestsTooSlow,
  collectionPullRequestsWithoutGh,
} from './collection-pull-requests';
import { collectionPullRequestsRefused } from './collection-pull-requests-refused';
import { collectionRtkSavings } from './collection-rtk-savings';
import { collectionSkills } from './collection-skills';
import { configEffectiveValues } from './config-effective-values';
import { configInvalidValues } from './config-invalid-values';
import { delegationInterruptions } from './delegation-interruptions';
import { delegationJobs } from './delegation-jobs';
import { delegationRules } from './delegation-rules';
import { engineCommandRefusal } from './engine-command-refusal';
import { engineToldToEnd } from './engine-told-to-end';
import { engineWorkCommands } from './engine-work-commands';
import { mcpConversation } from './mcp-conversation';
import { mcpDelegatedReview } from './mcp-delegated-review';
import { quotaProviderPoll } from './quota-provider-poll';
import { quotaTwoAccounts } from './quota-two-accounts';
import { quotaWindowCoverage } from './quota-window-coverage';
import { reportPinnedRevision } from './report-pinned-revision';
import { reportSessionsAtScaleSmall } from './report-sessions-at-scale-small';
import { storeInterruptedWrite } from './store-interrupted-write';
import { storeMissing } from './store-missing';
import { storeRefusedVersions } from './store-refused-versions';
import { webFileTransfer } from './web-file-transfer';
import { webSkillChanges } from './web-skill-changes';
import { webWork } from './web-work';
import { webWorkCommands } from './web-work-commands';
import { workJiraIssues, workJiraIssuesMany } from './work-jira-issues';
import { workPullRequestWaits } from './work-pull-request-waits';
import { workPullRequests } from './work-pull-requests';
import { workReviewAttempts } from './work-review-attempts';
import { workReviewInterruptions } from './work-review-interruptions';
import { workReviewOutcomes } from './work-review-outcomes';
import { workReviewRules } from './work-review-rules';

/** Every scenario an implementation is held to. */
export const SCENARIOS: readonly Scenario[] = [
  quotaWindowCoverage,
  quotaTwoAccounts,
  quotaProviderPoll,
  reportPinnedRevision,
  engineCommandRefusal,
  engineToldToEnd,
  engineWorkCommands,
  storeInterruptedWrite,
  storeMissing,
  cliRefusedLines,
  cliReports,
  cliPortableFiles,
  cliStoredLookups,
  cliWorkContext,
  configEffectiveValues,
  configInvalidValues,
  mcpConversation,
  mcpDelegatedReview,
  delegationJobs,
  delegationInterruptions,
  delegationRules,
  collectionClaudeHistories,
  reportSessionsAtScaleSmall,
  collectionCodexHistories,
  collectionCodexQuotas,
  collectionOpencodeHistories,
  collectionDesktopRegistry,
  collectionCursorExports,
  collectionCursorHistories,
  collectionCheckouts,
  collectionCheckoutsWithoutGit,
  collectionPullRequests,
  collectionPullRequestsRefused,
  collectionPullRequestsTooSlow,
  collectionPullRequestsWithoutGh,
  collectionJiraIssues,
  collectionJiraIssuesRefused,
  collectionJiraIssuesKilled,
  collectionJiraIssuesTooSlow,
  collectionJiraIssuesWithoutAcli,
  collectionRtkSavings,
  collectionSkills,
  storeRefusedVersions,
  webFileTransfer,
  webSkillChanges,
  webWork,
  webWorkCommands,
  workPullRequests,
  workPullRequestWaits,
  workJiraIssues,
  workJiraIssuesMany,
  workReviewAttempts,
  workReviewInterruptions,
  workReviewOutcomes,
  workReviewRules,
];
