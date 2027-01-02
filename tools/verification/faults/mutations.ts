import { CHECKOUT_MUTATIONS } from './checkouts';
import { CLI_MUTATIONS } from './cli';
import { CODEX_MUTATIONS } from './codex';
import { CODEX_QUOTA_MUTATIONS } from './codex-quotas';
import { COLLECTION_MUTATIONS } from './collection';
import { CONFIG_MUTATIONS } from './config';
import { CURSOR_MUTATIONS } from './cursor';
import { CURSOR_EXPORT_MUTATIONS } from './cursor-exports';
import { DELEGATION_MUTATIONS } from './delegation';
import { DESKTOP_MUTATIONS } from './desktop';
import { FILE_TRANSFER_MUTATIONS } from './file-transfer';
import { JIRA_MUTATIONS } from './jira';
import { MCP_MUTATIONS } from './mcp';
import type { Mutation } from './mutation';
import { OPENCODE_MUTATIONS } from './opencode';
import { PULL_REQUEST_MUTATIONS } from './pull-requests';
import { QUOTA_MUTATIONS } from './quota';
import { REFUSAL_MUTATIONS } from './refusal';
import { REFUSED_STORE_MUTATIONS } from './refused-stores';
import { REPORT_MUTATIONS } from './report';
import { SESSION_MUTATIONS } from './report-sessions';
import { REVIEW_OUTCOME_MUTATIONS } from './review-outcomes';
import { REVIEW_MUTATIONS } from './reviews';
import { RTK_MUTATIONS } from './rtk';
import { SKILL_CHANGE_MUTATIONS } from './skill-changes';
import { SKILL_MUTATIONS } from './skills';
import { STORE_MUTATIONS } from './store';
import { WEB_WORK_COMMAND_MUTATIONS } from './web-work-commands';
import { WORK_MUTATIONS } from './work';
import { WORK_COMMAND_MUTATIONS } from './work-commands';
import { WORK_PULL_REQUEST_MUTATIONS } from './work-pull-requests';

/** Every way in which an implementation is made to do otherwise than the reference. */
export const MUTATIONS: readonly Mutation[] = [
  ...QUOTA_MUTATIONS,
  ...REPORT_MUTATIONS,
  ...REFUSAL_MUTATIONS,
  ...STORE_MUTATIONS,
  ...CLI_MUTATIONS,
  ...CONFIG_MUTATIONS,
  ...MCP_MUTATIONS,
  ...DELEGATION_MUTATIONS,
  ...COLLECTION_MUTATIONS,
  ...CODEX_MUTATIONS,
  ...OPENCODE_MUTATIONS,
  ...DESKTOP_MUTATIONS,
  ...CURSOR_EXPORT_MUTATIONS,
  ...CURSOR_MUTATIONS,
  ...CHECKOUT_MUTATIONS,
  ...PULL_REQUEST_MUTATIONS,
  ...JIRA_MUTATIONS,
  ...RTK_MUTATIONS,
  ...SKILL_MUTATIONS,
  ...SKILL_CHANGE_MUTATIONS,
  ...CODEX_QUOTA_MUTATIONS,
  ...SESSION_MUTATIONS,
  ...REFUSED_STORE_MUTATIONS,
  ...FILE_TRANSFER_MUTATIONS,
  ...WORK_MUTATIONS,
  ...REVIEW_MUTATIONS,
  ...REVIEW_OUTCOME_MUTATIONS,
  ...WORK_COMMAND_MUTATIONS,
  ...WEB_WORK_COMMAND_MUTATIONS,
  ...WORK_PULL_REQUEST_MUTATIONS,
];
