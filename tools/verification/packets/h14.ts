import { JIRA_MUTATIONS } from '../faults/jira';
import { collectionJiraIssues } from '../scenarios/collection-jira-issues';
import { collectionJiraIssuesKilled } from '../scenarios/collection-jira-issues-killed';
import {
  collectionJiraIssuesRefused,
  collectionJiraIssuesTooSlow,
  collectionJiraIssuesWithoutAcli,
} from '../scenarios/collection-jira-issues-refused';
import { workJiraIssues, workJiraIssuesMany } from '../scenarios/work-jira-issues';
import { detectsMutations } from './comparisons';
import { definePacket } from './define';
import { scenarioCheck } from './scenario-check';

const SCENARIOS_OF_JIRA = [
  collectionJiraIssues,
  collectionJiraIssuesRefused,
  collectionJiraIssuesKilled,
  collectionJiraIssuesTooSlow,
  collectionJiraIssuesWithoutAcli,
  workJiraIssues,
  workJiraIssuesMany,
];

export const h14 = definePacket(import.meta.path, [
  ...SCENARIOS_OF_JIRA.map((scenario) => scenarioCheck('H14', scenario)),
  detectsMutations('H14.detects-jira-mutations', JIRA_MUTATIONS, { isLeftOutOfFastRun: true }),
]);
