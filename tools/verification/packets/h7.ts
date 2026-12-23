import { CLI_MUTATIONS } from '../faults/cli';
import { CONFIG_MUTATIONS } from '../faults/config';
import { DELEGATION_MUTATIONS } from '../faults/delegation';
import { MCP_MUTATIONS } from '../faults/mcp';
import { cliPortableFiles } from '../scenarios/cli-portable-files';
import { cliRefusedLines } from '../scenarios/cli-refused-lines';
import { cliReports } from '../scenarios/cli-reports';
import { cliStoredLookups } from '../scenarios/cli-stored-lookups';
import { cliWorkContext } from '../scenarios/cli-work-context';
import { configEffectiveValues } from '../scenarios/config-effective-values';
import { configInvalidValues } from '../scenarios/config-invalid-values';
import { delegationInterruptions } from '../scenarios/delegation-interruptions';
import { delegationJobs } from '../scenarios/delegation-jobs';
import { delegationRules } from '../scenarios/delegation-rules';
import { mcpConversation } from '../scenarios/mcp-conversation';
import { mcpDelegatedReview } from '../scenarios/mcp-delegated-review';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

const SCENARIOS_OF_COMMANDS = [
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
];

export const h7 = definePacket(import.meta.path, [
  ...SCENARIOS_OF_COMMANDS.map((scenario) => scenarioCheck('H7', scenario)),
  detectsMutations('H7.detects-command-line-mutations', CLI_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H7.detects-configuration-mutations', CONFIG_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H7.detects-tool-server-mutations', MCP_MUTATIONS, { isLeftOutOfFastRun: true }),
  detectsMutations('H7.detects-delegation-mutations', DELEGATION_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
