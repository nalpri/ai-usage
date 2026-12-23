import { CLI_MUTATIONS } from './cli';
import { CONFIG_MUTATIONS } from './config';
import { DELEGATION_MUTATIONS } from './delegation';
import { MCP_MUTATIONS } from './mcp';
import type { Mutation } from './mutation';
import { QUOTA_MUTATIONS } from './quota';
import { REFUSAL_MUTATIONS } from './refusal';
import { REPORT_MUTATIONS } from './report';
import { STORE_MUTATIONS } from './store';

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
];
