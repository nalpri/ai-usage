import { CLI_MUTATIONS } from '../faults/cli';
import { cliPortableFiles } from '../scenarios/cli-portable-files';
import { cliRefusedLines } from '../scenarios/cli-refused-lines';
import { cliReports } from '../scenarios/cli-reports';
import { cliStoredLookups } from '../scenarios/cli-stored-lookups';
import { cliWorkContext } from '../scenarios/cli-work-context';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

const SCENARIOS_OF_COMMANDS = [cliRefusedLines, cliReports, cliPortableFiles, cliStoredLookups, cliWorkContext];

export const h7 = definePacket(import.meta.path, [
  ...SCENARIOS_OF_COMMANDS.map((scenario) => scenarioCheck('H7', scenario)),
  detectsMutations('H7.detects-command-line-mutations', CLI_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
