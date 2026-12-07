/**
 * Corpus of what the Jira collectors report for `acli` output (plan 148, packet D4), recorded on the
 * hand parsers before their Effect Schema conversion. Each case goes through the collector seam
 * (`observeJiraIssues`, `discoverJiraIssues`, `discoverChangedJiraIssues` with a bounded runner) and
 * records the outcome and its operator-facing message, or the fields that differ from the
 * well-formed baseline. Any change to a recorded line is a behaviour change on a format `acli` owns.
 */
import { describe, expect, test } from 'bun:test';
import { JIRA_STATUS_CATEGORIES } from '@ai-usage/report-core/work-attention';
import { discoverChangedJiraIssues, discoverJiraIssues } from './jira-issue-discovery';
import { observeJiraIssues } from './jira-issues';
import {
  answeringRunner,
  type CliResponse,
  differences,
  hostileSweep,
  MALFORMED_BODIES,
  settle,
  singleMutations,
} from './test-fixtures/foreign-output-corpus';

const NOW = new Date('2026-10-21T21:00:00.000Z');
const KEY = 'ABC-12';
const VOLATILE_OBSERVATION_KEYS = ['key', 'machineId', 'observedAt'];

const adfBody = (text: string) => ({
  content: [{ content: [{ text, type: 'text' }], type: 'paragraph' }],
  type: 'doc',
  version: 1,
});

const restBase = {
  fields: {
    assignee: { displayName: 'Fixture Person', emailAddress: 'fixture.person@example.invalid' },
    comment: {
      comments: [
        {
          author: { displayName: 'Reviewer A' },
          body: adfBody('First note'),
          created: '2026-10-20T08:00:00.000+0200',
          id: '1001',
        },
        {
          author: { displayName: 'Reviewer B' },
          body: 'Plain second note',
          created: '2026-10-21T08:00:00.000+0200',
          id: 1002,
        },
      ],
      total: 2,
    },
    parent: { key: 'ABC-1' },
    sprint: [{ name: 'Sprint 1' }, { name: 'Sprint 2' }],
    status: { name: 'In Review', statusCategory: { key: 'indeterminate', name: 'In Progress' } },
    summary: 'Fixture issue summary',
    updated: '2026-10-21T10:00:00.000+0200',
  },
  key: KEY,
  self: 'https://fixture.atlassian.net/rest/api/3/issue/10012',
};

const flatBase = {
  assignee: 'Fixture Person',
  comments: [{ author: 'Reviewer A', body: 'Flat note', createdAt: '2026-10-20T08:00:00Z', id: 'c-1' }],
  key: KEY,
  parent: 'ABC-1',
  sprint: 'Sprint 3',
  status: 'Open',
  summary: 'Flat fixture summary',
  updatedAt: '2026-10-21T10:00:00Z',
  url: 'https://fixture.atlassian.net/browse/ABC-12',
};

const observeOne = async (view: CliResponse, auth?: CliResponse): Promise<Record<string, unknown> | string> => {
  const run = answeringRunner((args) => {
    const command = args.slice(0, 3).join(' ');
    if (command === 'jira auth status') {
      return auth ?? { stdout: 'Account: fixture\n  Site: fixture-site.atlassian.net\n' };
    }
    return command === 'jira workitem view' ? view : undefined;
  });
  const batch = await settle(observeJiraIssues({ keys: [KEY], machineId: 'machine-a', now: () => NOW, run }));
  if (typeof batch === 'string') {
    return batch;
  }
  if (batch.observations.length !== 1) {
    return `observations=${String(batch.observations.length)}`;
  }
  const observation = batch.observations[0] as unknown as Record<string, unknown>;
  return Object.fromEntries(Object.entries(observation).filter(([key]) => !VOLATILE_OBSERVATION_KEYS.includes(key)));
};

const summarize = (baseline: Record<string, unknown>, result: Record<string, unknown> | string): string => {
  if (typeof result === 'string') {
    return result;
  }
  return result.outcome === 'observed'
    ? differences(baseline, result)
    : `${String(result.outcome)}: ${String(result.outcomeMessage)}`;
};

const baselineOf = async (body: unknown): Promise<Record<string, unknown>> => {
  const result = await observeOne({ stdout: JSON.stringify(body) });
  if (typeof result === 'string') {
    throw new Error(`baseline died: ${result}`);
  }
  return result;
};

const json = (body: unknown): CliResponse => ({ stdout: JSON.stringify(body) });
const padded = (prefix: string, length: number): string => prefix + 'x'.repeat(length - prefix.length);
const deepAdf = (depth: number): unknown => {
  let node: unknown = { text: 'deep', type: 'text' };
  for (let level = 0; level < depth; level += 1) {
    node = { content: [node], type: 'paragraph' };
  }
  return node;
};
/**
 * A body whose one text node is the `visit`-th node `adfText` visits: the root object is visit 1,
 * its content array visit 2, and each textless empty-array pad before the text node costs one.
 */
const adfTextAtVisit = (visit: number): unknown => ({
  content: [...Array.from({ length: visit - 3 }, () => []), { text: 'last', type: 'text' }],
});

describe('acli jira workitem view --json (parseJiraIssueView)', () => {
  test('the well-formed REST-style and flat views are observed with every field', async () => {
    expect({ flat: await baselineOf(flatBase), rest: await baselineOf(restBase) }).toMatchInlineSnapshot(`
      {
        "flat": {
          "assigneeLabel": "Fixture Person",
          "commentCount": 1,
          "comments": [
            {
              "authorLabel": "Reviewer A",
              "createdAt": "2026-10-20T08:00:00.000Z",
              "excerpt": "Flat note",
              "id": "c-1",
            },
          ],
          "outcome": "observed",
          "outcomeMessage": null,
          "parentKey": "ABC-1",
          "sprint": "Sprint 3",
          "status": "Open",
          "statusCategory": "unknown",
          "summary": "Flat fixture summary",
          "updatedAt": "2026-10-21T10:00:00.000Z",
          "url": "https://fixture.atlassian.net/browse/ABC-12",
        },
        "rest": {
          "assigneeLabel": "Fixture Person",
          "commentCount": 2,
          "comments": [
            {
              "authorLabel": "Reviewer B",
              "createdAt": "2026-10-21T06:00:00.000Z",
              "excerpt": "Plain second note",
              "id": "1002",
            },
            {
              "authorLabel": "Reviewer A",
              "createdAt": "2026-10-20T06:00:00.000Z",
              "excerpt": "First note",
              "id": "1001",
            },
          ],
          "outcome": "observed",
          "outcomeMessage": null,
          "parentKey": "ABC-1",
          "sprint": "Sprint 2",
          "status": "In Review",
          "statusCategory": "in-progress",
          "summary": "Fixture issue summary",
          "updatedAt": "2026-10-21T08:00:00.000Z",
          "url": "https://fixture.atlassian.net/browse/ABC-12",
        },
      }
    `);
  });

  test('single mutations of the REST-style view', async () => {
    const baseline = await baselineOf(restBase);
    const outcomes: Record<string, string> = {};
    for (const [name, body] of singleMutations(restBase)) {
      outcomes[name] = summarize(baseline, await observeOne(json(body)));
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "(root) + unknown key": "same as baseline",
        "fields + unknown key": "same as baseline",
        "fields = \\"\\"": "assigneeLabel=null commentCount=null comments=[] parentKey=null sprint=null status=null statusCategory=null summary=null updatedAt=null",
        "fields = \\"x\\"": "assigneeLabel=null commentCount=null comments=[] parentKey=null sprint=null status=null statusCategory=null summary=null updatedAt=null",
        "fields = 7": "assigneeLabel=null commentCount=null comments=[] parentKey=null sprint=null status=null statusCategory=null summary=null updatedAt=null",
        "fields = []": "assigneeLabel=null commentCount=null comments=[] parentKey=null sprint=null status=null statusCategory=null summary=null updatedAt=null",
        "fields = null": "assigneeLabel=null commentCount=null comments=[] parentKey=null sprint=null status=null statusCategory=null summary=null updatedAt=null",
        "fields = true": "assigneeLabel=null commentCount=null comments=[] parentKey=null sprint=null status=null statusCategory=null summary=null updatedAt=null",
        "fields = {toString:1}": "assigneeLabel=null commentCount=null comments=[] parentKey=null sprint=null status=null statusCategory=null summary=null updatedAt=null",
        "fields = {}": "assigneeLabel=null commentCount=null comments=[] parentKey=null sprint=null status=null statusCategory=null summary=null updatedAt=null",
        "fields removed": "assigneeLabel=null commentCount=null comments=[] parentKey=null sprint=null status=null statusCategory=null summary=null updatedAt=null",
        "fields.assignee + unknown key": "same as baseline",
        "fields.assignee = \\"\\"": "assigneeLabel="someone"",
        "fields.assignee = \\"x\\"": "assigneeLabel="x"",
        "fields.assignee = 7": "invalid: acli returned an unexpected issue shape",
        "fields.assignee = []": "invalid: acli returned an unexpected issue shape",
        "fields.assignee = null": "assigneeLabel=null",
        "fields.assignee = true": "invalid: acli returned an unexpected issue shape",
        "fields.assignee = {toString:1}": "assigneeLabel="someone"",
        "fields.assignee = {}": "assigneeLabel="someone"",
        "fields.assignee removed": "assigneeLabel=null",
        "fields.assignee.displayName = \\"\\"": "assigneeLabel="someone"",
        "fields.assignee.displayName = \\"x\\"": "assigneeLabel="x"",
        "fields.assignee.displayName = 7": "assigneeLabel="fixture.person"",
        "fields.assignee.displayName = []": "assigneeLabel="fixture.person"",
        "fields.assignee.displayName = null": "assigneeLabel="fixture.person"",
        "fields.assignee.displayName = true": "assigneeLabel="fixture.person"",
        "fields.assignee.displayName = {toString:1}": "assigneeLabel="fixture.person"",
        "fields.assignee.displayName = {}": "assigneeLabel="fixture.person"",
        "fields.assignee.displayName removed": "assigneeLabel="fixture.person"",
        "fields.assignee.emailAddress = \\"\\"": "same as baseline",
        "fields.assignee.emailAddress = \\"x\\"": "same as baseline",
        "fields.assignee.emailAddress = 7": "same as baseline",
        "fields.assignee.emailAddress = []": "same as baseline",
        "fields.assignee.emailAddress = null": "same as baseline",
        "fields.assignee.emailAddress = true": "same as baseline",
        "fields.assignee.emailAddress = {toString:1}": "same as baseline",
        "fields.assignee.emailAddress = {}": "same as baseline",
        "fields.assignee.emailAddress removed": "same as baseline",
        "fields.comment + unknown key": "same as baseline",
        "fields.comment = \\"\\"": "invalid: acli returned an unexpected issue shape",
        "fields.comment = \\"x\\"": "invalid: acli returned an unexpected issue shape",
        "fields.comment = 7": "invalid: acli returned an unexpected issue shape",
        "fields.comment = []": "commentCount=0 comments=[]",
        "fields.comment = null": "commentCount=null comments=[]",
        "fields.comment = true": "invalid: acli returned an unexpected issue shape",
        "fields.comment = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "fields.comment = {}": "invalid: acli returned an unexpected issue shape",
        "fields.comment removed": "commentCount=null comments=[]",
        "fields.comment.comments = \\"\\"": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments = \\"x\\"": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments = 7": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments = []": "comments=[]",
        "fields.comment.comments = null": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments = true": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments = {}": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments removed": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0 + unknown key": "same as baseline",
        "fields.comment.comments.0 = \\"\\"": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0 = \\"x\\"": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0 = 7": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0 = []": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0 = null": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0 = true": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0 = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0 = {}": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0.author + unknown key": "same as baseline",
        "fields.comment.comments.0.author = \\"\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author = \\"x\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"x","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author = 7": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author = []": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author = null": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author = true": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author = {toString:1}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author = {}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author removed": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author.displayName = \\"\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author.displayName = \\"x\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"x","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author.displayName = 7": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author.displayName = []": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author.displayName = null": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author.displayName = true": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author.displayName = {toString:1}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author.displayName = {}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.author.displayName removed": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"someone","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.0.body + unknown key": "same as baseline",
        "fields.comment.comments.0.body = \\"\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body = \\"x\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"x","id":"1001"}]",
        "fields.comment.comments.0.body = 7": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body = []": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body = null": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body = true": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body = {toString:1}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body = {}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body removed": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content = \\"\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content = \\"x\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content = 7": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content = []": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content = null": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content = true": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content = {toString:1}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content = {}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content removed": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0 + unknown key": "same as baseline",
        "fields.comment.comments.0.body.content.0 = \\"\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0 = \\"x\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0 = 7": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0 = []": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0 = null": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0 = true": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0 = {toString:1}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0 = {}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content = \\"\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content = \\"x\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content = 7": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content = []": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content = null": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content = true": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content = {toString:1}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content = {}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content removed": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0 + unknown key": "same as baseline",
        "fields.comment.comments.0.body.content.0.content.0 = \\"\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0 = \\"x\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0 = 7": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0 = []": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0 = null": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0 = true": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0 = {toString:1}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0 = {}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0.text = \\"\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0.text = \\"x\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"x","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0.text = 7": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0.text = []": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0.text = null": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0.text = true": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0.text = {toString:1}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0.text = {}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0.text removed": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"","id":"1001"}]",
        "fields.comment.comments.0.body.content.0.content.0.type = \\"\\"": "same as baseline",
        "fields.comment.comments.0.body.content.0.content.0.type = \\"x\\"": "same as baseline",
        "fields.comment.comments.0.body.content.0.content.0.type = 7": "same as baseline",
        "fields.comment.comments.0.body.content.0.content.0.type = []": "same as baseline",
        "fields.comment.comments.0.body.content.0.content.0.type = null": "same as baseline",
        "fields.comment.comments.0.body.content.0.content.0.type = true": "same as baseline",
        "fields.comment.comments.0.body.content.0.content.0.type = {toString:1}": "same as baseline",
        "fields.comment.comments.0.body.content.0.content.0.type = {}": "same as baseline",
        "fields.comment.comments.0.body.content.0.content.0.type removed": "same as baseline",
        "fields.comment.comments.0.body.content.0.type = \\"\\"": "same as baseline",
        "fields.comment.comments.0.body.content.0.type = \\"x\\"": "same as baseline",
        "fields.comment.comments.0.body.content.0.type = 7": "same as baseline",
        "fields.comment.comments.0.body.content.0.type = []": "same as baseline",
        "fields.comment.comments.0.body.content.0.type = null": "same as baseline",
        "fields.comment.comments.0.body.content.0.type = true": "same as baseline",
        "fields.comment.comments.0.body.content.0.type = {toString:1}": "same as baseline",
        "fields.comment.comments.0.body.content.0.type = {}": "same as baseline",
        "fields.comment.comments.0.body.content.0.type removed": "same as baseline",
        "fields.comment.comments.0.body.type = \\"\\"": "same as baseline",
        "fields.comment.comments.0.body.type = \\"x\\"": "same as baseline",
        "fields.comment.comments.0.body.type = 7": "same as baseline",
        "fields.comment.comments.0.body.type = []": "same as baseline",
        "fields.comment.comments.0.body.type = null": "same as baseline",
        "fields.comment.comments.0.body.type = true": "same as baseline",
        "fields.comment.comments.0.body.type = {toString:1}": "same as baseline",
        "fields.comment.comments.0.body.type = {}": "same as baseline",
        "fields.comment.comments.0.body.type removed": "same as baseline",
        "fields.comment.comments.0.body.version = \\"\\"": "same as baseline",
        "fields.comment.comments.0.body.version = \\"x\\"": "same as baseline",
        "fields.comment.comments.0.body.version = 7": "same as baseline",
        "fields.comment.comments.0.body.version = []": "same as baseline",
        "fields.comment.comments.0.body.version = null": "same as baseline",
        "fields.comment.comments.0.body.version = true": "same as baseline",
        "fields.comment.comments.0.body.version = {toString:1}": "same as baseline",
        "fields.comment.comments.0.body.version = {}": "same as baseline",
        "fields.comment.comments.0.body.version removed": "same as baseline",
        "fields.comment.comments.0.created = \\"\\"": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0.created = \\"x\\"": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0.created = 7": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0.created = []": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0.created = null": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0.created = true": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0.created = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0.created = {}": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0.created removed": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.0.id = \\"\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"comment-0"}]",
        "fields.comment.comments.0.id = \\"x\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"x"}]",
        "fields.comment.comments.0.id = 7": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"7"}]",
        "fields.comment.comments.0.id = []": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"comment-0"}]",
        "fields.comment.comments.0.id = null": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"comment-0"}]",
        "fields.comment.comments.0.id = true": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"comment-0"}]",
        "fields.comment.comments.0.id = {toString:1}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"comment-0"}]",
        "fields.comment.comments.0.id = {}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"comment-0"}]",
        "fields.comment.comments.0.id removed": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"comment-0"}]",
        "fields.comment.comments.1 + unknown key": "same as baseline",
        "fields.comment.comments.1 = \\"\\"": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1 = \\"x\\"": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1 = 7": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1 = []": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1 = null": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1 = true": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1 = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1 = {}": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1.author + unknown key": "same as baseline",
        "fields.comment.comments.1.author = \\"\\"": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author = \\"x\\"": "comments=[{"authorLabel":"x","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author = 7": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author = []": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author = null": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author = true": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author = {toString:1}": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author = {}": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author removed": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author.displayName = \\"\\"": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author.displayName = \\"x\\"": "comments=[{"authorLabel":"x","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author.displayName = 7": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author.displayName = []": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author.displayName = null": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author.displayName = true": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author.displayName = {toString:1}": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author.displayName = {}": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.author.displayName removed": "comments=[{"authorLabel":"someone","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.body = \\"\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.body = \\"x\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"x","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.body = 7": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.body = []": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.body = null": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.body = true": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.body = {toString:1}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.body = {}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.body removed": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"","id":"1002"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.created = \\"\\"": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1.created = \\"x\\"": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1.created = 7": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1.created = []": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1.created = null": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1.created = true": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1.created = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1.created = {}": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1.created removed": "invalid: acli returned an unexpected issue shape",
        "fields.comment.comments.1.id = \\"\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"comment-1"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.id = \\"x\\"": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"x"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.id = 7": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"7"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.id = []": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"comment-1"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.id = null": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"comment-1"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.id = true": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"comment-1"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.id = {toString:1}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"comment-1"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.id = {}": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"comment-1"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.comments.1.id removed": "comments=[{"authorLabel":"Reviewer B","createdAt":"2026-10-21T06:00:00.000Z","excerpt":"Plain second note","id":"comment-1"},{"authorLabel":"Reviewer A","createdAt":"2026-10-20T06:00:00.000Z","excerpt":"First note","id":"1001"}]",
        "fields.comment.total = \\"\\"": "same as baseline",
        "fields.comment.total = \\"x\\"": "same as baseline",
        "fields.comment.total = 7": "commentCount=7",
        "fields.comment.total = []": "same as baseline",
        "fields.comment.total = null": "same as baseline",
        "fields.comment.total = true": "same as baseline",
        "fields.comment.total = {toString:1}": "same as baseline",
        "fields.comment.total = {}": "same as baseline",
        "fields.comment.total removed": "same as baseline",
        "fields.parent + unknown key": "same as baseline",
        "fields.parent = \\"\\"": "parentKey=null",
        "fields.parent = \\"x\\"": "parentKey=null",
        "fields.parent = 7": "invalid: acli returned an unexpected issue shape",
        "fields.parent = []": "invalid: acli returned an unexpected issue shape",
        "fields.parent = null": "parentKey=null",
        "fields.parent = true": "invalid: acli returned an unexpected issue shape",
        "fields.parent = {toString:1}": "parentKey=null",
        "fields.parent = {}": "parentKey=null",
        "fields.parent removed": "parentKey=null",
        "fields.parent.key = \\"\\"": "parentKey=null",
        "fields.parent.key = \\"x\\"": "parentKey=null",
        "fields.parent.key = 7": "invalid: acli returned an unexpected issue shape",
        "fields.parent.key = []": "invalid: acli returned an unexpected issue shape",
        "fields.parent.key = null": "parentKey=null",
        "fields.parent.key = true": "invalid: acli returned an unexpected issue shape",
        "fields.parent.key = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "fields.parent.key = {}": "invalid: acli returned an unexpected issue shape",
        "fields.parent.key removed": "parentKey=null",
        "fields.sprint = \\"\\"": "sprint=""",
        "fields.sprint = \\"x\\"": "sprint="x"",
        "fields.sprint = 7": "sprint=null",
        "fields.sprint = []": "sprint=null",
        "fields.sprint = null": "sprint=null",
        "fields.sprint = true": "sprint=null",
        "fields.sprint = {toString:1}": "sprint=null",
        "fields.sprint = {}": "sprint=null",
        "fields.sprint removed": "sprint=null",
        "fields.sprint.0 + unknown key": "same as baseline",
        "fields.sprint.0 = \\"\\"": "same as baseline",
        "fields.sprint.0 = \\"x\\"": "same as baseline",
        "fields.sprint.0 = 7": "same as baseline",
        "fields.sprint.0 = []": "same as baseline",
        "fields.sprint.0 = null": "same as baseline",
        "fields.sprint.0 = true": "same as baseline",
        "fields.sprint.0 = {toString:1}": "same as baseline",
        "fields.sprint.0 = {}": "same as baseline",
        "fields.sprint.0.name = \\"\\"": "same as baseline",
        "fields.sprint.0.name = \\"x\\"": "same as baseline",
        "fields.sprint.0.name = 7": "same as baseline",
        "fields.sprint.0.name = []": "same as baseline",
        "fields.sprint.0.name = null": "same as baseline",
        "fields.sprint.0.name = true": "same as baseline",
        "fields.sprint.0.name = {toString:1}": "same as baseline",
        "fields.sprint.0.name = {}": "same as baseline",
        "fields.sprint.0.name removed": "same as baseline",
        "fields.sprint.1 + unknown key": "same as baseline",
        "fields.sprint.1 = \\"\\"": "sprint=null",
        "fields.sprint.1 = \\"x\\"": "sprint=null",
        "fields.sprint.1 = 7": "sprint=null",
        "fields.sprint.1 = []": "sprint=null",
        "fields.sprint.1 = null": "sprint=null",
        "fields.sprint.1 = true": "sprint=null",
        "fields.sprint.1 = {toString:1}": "sprint=null",
        "fields.sprint.1 = {}": "sprint=null",
        "fields.sprint.1.name = \\"\\"": "sprint=""",
        "fields.sprint.1.name = \\"x\\"": "sprint="x"",
        "fields.sprint.1.name = 7": "sprint=null",
        "fields.sprint.1.name = []": "sprint=null",
        "fields.sprint.1.name = null": "sprint=null",
        "fields.sprint.1.name = true": "sprint=null",
        "fields.sprint.1.name = {toString:1}": "sprint=null",
        "fields.sprint.1.name = {}": "sprint=null",
        "fields.sprint.1.name removed": "sprint=null",
        "fields.status + unknown key": "same as baseline",
        "fields.status = \\"\\"": "status="" statusCategory="unknown"",
        "fields.status = \\"x\\"": "status="x" statusCategory="unknown"",
        "fields.status = 7": "invalid: acli returned an unexpected issue shape",
        "fields.status = []": "invalid: acli returned an unexpected issue shape",
        "fields.status = null": "status=null statusCategory=null",
        "fields.status = true": "invalid: acli returned an unexpected issue shape",
        "fields.status = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "fields.status = {}": "invalid: acli returned an unexpected issue shape",
        "fields.status removed": "status=null statusCategory=null",
        "fields.status.name = \\"\\"": "status=""",
        "fields.status.name = \\"x\\"": "status="x"",
        "fields.status.name = 7": "invalid: acli returned an unexpected issue shape",
        "fields.status.name = []": "invalid: acli returned an unexpected issue shape",
        "fields.status.name = null": "invalid: acli returned an unexpected issue shape",
        "fields.status.name = true": "invalid: acli returned an unexpected issue shape",
        "fields.status.name = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "fields.status.name = {}": "invalid: acli returned an unexpected issue shape",
        "fields.status.name removed": "invalid: acli returned an unexpected issue shape",
        "fields.status.statusCategory + unknown key": "same as baseline",
        "fields.status.statusCategory = \\"\\"": "statusCategory="unknown"",
        "fields.status.statusCategory = \\"x\\"": "statusCategory="unknown"",
        "fields.status.statusCategory = 7": "statusCategory="unknown"",
        "fields.status.statusCategory = []": "statusCategory="unknown"",
        "fields.status.statusCategory = null": "statusCategory="unknown"",
        "fields.status.statusCategory = true": "statusCategory="unknown"",
        "fields.status.statusCategory = {toString:1}": "statusCategory="unknown"",
        "fields.status.statusCategory = {}": "statusCategory="unknown"",
        "fields.status.statusCategory removed": "statusCategory="unknown"",
        "fields.status.statusCategory.key = \\"\\"": "same as baseline",
        "fields.status.statusCategory.key = \\"x\\"": "same as baseline",
        "fields.status.statusCategory.key = 7": "same as baseline",
        "fields.status.statusCategory.key = []": "same as baseline",
        "fields.status.statusCategory.key = null": "same as baseline",
        "fields.status.statusCategory.key = true": "same as baseline",
        "fields.status.statusCategory.key = {toString:1}": "same as baseline",
        "fields.status.statusCategory.key = {}": "same as baseline",
        "fields.status.statusCategory.key removed": "same as baseline",
        "fields.status.statusCategory.name = \\"\\"": "same as baseline",
        "fields.status.statusCategory.name = \\"x\\"": "same as baseline",
        "fields.status.statusCategory.name = 7": "same as baseline",
        "fields.status.statusCategory.name = []": "same as baseline",
        "fields.status.statusCategory.name = null": "same as baseline",
        "fields.status.statusCategory.name = true": "same as baseline",
        "fields.status.statusCategory.name = {toString:1}": "same as baseline",
        "fields.status.statusCategory.name = {}": "same as baseline",
        "fields.status.statusCategory.name removed": "same as baseline",
        "fields.summary = \\"\\"": "summary=""",
        "fields.summary = \\"x\\"": "summary="x"",
        "fields.summary = 7": "invalid: acli returned an unexpected issue shape",
        "fields.summary = []": "invalid: acli returned an unexpected issue shape",
        "fields.summary = null": "summary=null",
        "fields.summary = true": "invalid: acli returned an unexpected issue shape",
        "fields.summary = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "fields.summary = {}": "invalid: acli returned an unexpected issue shape",
        "fields.summary removed": "summary=null",
        "fields.updated = \\"\\"": "updatedAt=null",
        "fields.updated = \\"x\\"": "invalid: acli returned an unexpected issue shape",
        "fields.updated = 7": "invalid: acli returned an unexpected issue shape",
        "fields.updated = []": "invalid: acli returned an unexpected issue shape",
        "fields.updated = null": "updatedAt=null",
        "fields.updated = true": "invalid: acli returned an unexpected issue shape",
        "fields.updated = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "fields.updated = {}": "invalid: acli returned an unexpected issue shape",
        "fields.updated removed": "updatedAt=null",
        "key = \\"\\"": "invalid: acli returned an unexpected issue shape",
        "key = \\"x\\"": "invalid: acli returned an unexpected issue shape",
        "key = 7": "invalid: acli returned an unexpected issue shape",
        "key = []": "invalid: acli returned an unexpected issue shape",
        "key = null": "invalid: acli returned an unexpected issue shape",
        "key = true": "invalid: acli returned an unexpected issue shape",
        "key = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "key = {}": "invalid: acli returned an unexpected issue shape",
        "key removed": "same as baseline",
        "self = \\"\\"": "url=absent",
        "self = \\"x\\"": "url=absent",
        "self = 7": "url=absent",
        "self = []": "url=absent",
        "self = null": "url=absent",
        "self = true": "url=absent",
        "self = {toString:1}": "url=absent",
        "self = {}": "url=absent",
        "self removed": "url=absent",
      }
    `);
  });

  test('single mutations of the flat view', async () => {
    const baseline = await baselineOf(flatBase);
    const outcomes: Record<string, string> = {};
    for (const [name, body] of singleMutations(flatBase)) {
      outcomes[name] = summarize(baseline, await observeOne(json(body)));
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "(root) + unknown key": "same as baseline",
        "assignee = \\"\\"": "assigneeLabel="someone"",
        "assignee = \\"x\\"": "assigneeLabel="x"",
        "assignee = 7": "invalid: acli returned an unexpected issue shape",
        "assignee = []": "invalid: acli returned an unexpected issue shape",
        "assignee = null": "assigneeLabel=null",
        "assignee = true": "invalid: acli returned an unexpected issue shape",
        "assignee = {toString:1}": "assigneeLabel="someone"",
        "assignee = {}": "assigneeLabel="someone"",
        "assignee removed": "assigneeLabel=null",
        "comments = \\"\\"": "invalid: acli returned an unexpected issue shape",
        "comments = \\"x\\"": "invalid: acli returned an unexpected issue shape",
        "comments = 7": "invalid: acli returned an unexpected issue shape",
        "comments = []": "commentCount=0 comments=[]",
        "comments = null": "commentCount=null comments=[]",
        "comments = true": "invalid: acli returned an unexpected issue shape",
        "comments = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "comments = {}": "invalid: acli returned an unexpected issue shape",
        "comments removed": "commentCount=null comments=[]",
        "comments.0 + unknown key": "same as baseline",
        "comments.0 = \\"\\"": "invalid: acli returned an unexpected issue shape",
        "comments.0 = \\"x\\"": "invalid: acli returned an unexpected issue shape",
        "comments.0 = 7": "invalid: acli returned an unexpected issue shape",
        "comments.0 = []": "invalid: acli returned an unexpected issue shape",
        "comments.0 = null": "invalid: acli returned an unexpected issue shape",
        "comments.0 = true": "invalid: acli returned an unexpected issue shape",
        "comments.0 = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "comments.0 = {}": "invalid: acli returned an unexpected issue shape",
        "comments.0.author = \\"\\"": "comments=[{"authorLabel":"someone","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"c-1"}]",
        "comments.0.author = \\"x\\"": "comments=[{"authorLabel":"x","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"c-1"}]",
        "comments.0.author = 7": "comments=[{"authorLabel":"someone","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"c-1"}]",
        "comments.0.author = []": "comments=[{"authorLabel":"someone","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"c-1"}]",
        "comments.0.author = null": "comments=[{"authorLabel":"someone","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"c-1"}]",
        "comments.0.author = true": "comments=[{"authorLabel":"someone","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"c-1"}]",
        "comments.0.author = {toString:1}": "comments=[{"authorLabel":"someone","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"c-1"}]",
        "comments.0.author = {}": "comments=[{"authorLabel":"someone","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"c-1"}]",
        "comments.0.author removed": "comments=[{"authorLabel":"someone","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"c-1"}]",
        "comments.0.body = \\"\\"": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"","id":"c-1"}]",
        "comments.0.body = \\"x\\"": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"x","id":"c-1"}]",
        "comments.0.body = 7": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"","id":"c-1"}]",
        "comments.0.body = []": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"","id":"c-1"}]",
        "comments.0.body = null": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"","id":"c-1"}]",
        "comments.0.body = true": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"","id":"c-1"}]",
        "comments.0.body = {toString:1}": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"","id":"c-1"}]",
        "comments.0.body = {}": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"","id":"c-1"}]",
        "comments.0.body removed": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"","id":"c-1"}]",
        "comments.0.createdAt = \\"\\"": "invalid: acli returned an unexpected issue shape",
        "comments.0.createdAt = \\"x\\"": "invalid: acli returned an unexpected issue shape",
        "comments.0.createdAt = 7": "invalid: acli returned an unexpected issue shape",
        "comments.0.createdAt = []": "invalid: acli returned an unexpected issue shape",
        "comments.0.createdAt = null": "invalid: acli returned an unexpected issue shape",
        "comments.0.createdAt = true": "invalid: acli returned an unexpected issue shape",
        "comments.0.createdAt = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "comments.0.createdAt = {}": "invalid: acli returned an unexpected issue shape",
        "comments.0.createdAt removed": "invalid: acli returned an unexpected issue shape",
        "comments.0.id = \\"\\"": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"comment-0"}]",
        "comments.0.id = \\"x\\"": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"x"}]",
        "comments.0.id = 7": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"7"}]",
        "comments.0.id = []": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"comment-0"}]",
        "comments.0.id = null": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"comment-0"}]",
        "comments.0.id = true": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"comment-0"}]",
        "comments.0.id = {toString:1}": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"comment-0"}]",
        "comments.0.id = {}": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"comment-0"}]",
        "comments.0.id removed": "comments=[{"authorLabel":"Reviewer A","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Flat note","id":"comment-0"}]",
        "key = \\"\\"": "invalid: acli returned an unexpected issue shape",
        "key = \\"x\\"": "invalid: acli returned an unexpected issue shape",
        "key = 7": "invalid: acli returned an unexpected issue shape",
        "key = []": "invalid: acli returned an unexpected issue shape",
        "key = null": "invalid: acli returned an unexpected issue shape",
        "key = true": "invalid: acli returned an unexpected issue shape",
        "key = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "key = {}": "invalid: acli returned an unexpected issue shape",
        "key removed": "same as baseline",
        "parent = \\"\\"": "parentKey=null",
        "parent = \\"x\\"": "parentKey=null",
        "parent = 7": "invalid: acli returned an unexpected issue shape",
        "parent = []": "invalid: acli returned an unexpected issue shape",
        "parent = null": "parentKey=null",
        "parent = true": "invalid: acli returned an unexpected issue shape",
        "parent = {toString:1}": "parentKey=null",
        "parent = {}": "parentKey=null",
        "parent removed": "parentKey=null",
        "sprint = \\"\\"": "sprint=""",
        "sprint = \\"x\\"": "sprint="x"",
        "sprint = 7": "sprint=null",
        "sprint = []": "sprint=null",
        "sprint = null": "sprint=null",
        "sprint = true": "sprint=null",
        "sprint = {toString:1}": "sprint=null",
        "sprint = {}": "sprint=null",
        "sprint removed": "sprint=null",
        "status = \\"\\"": "status=""",
        "status = \\"x\\"": "status="x"",
        "status = 7": "invalid: acli returned an unexpected issue shape",
        "status = []": "invalid: acli returned an unexpected issue shape",
        "status = null": "status=null statusCategory=null",
        "status = true": "invalid: acli returned an unexpected issue shape",
        "status = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "status = {}": "invalid: acli returned an unexpected issue shape",
        "status removed": "status=null statusCategory=null",
        "summary = \\"\\"": "summary=""",
        "summary = \\"x\\"": "summary="x"",
        "summary = 7": "invalid: acli returned an unexpected issue shape",
        "summary = []": "invalid: acli returned an unexpected issue shape",
        "summary = null": "summary=null",
        "summary = true": "invalid: acli returned an unexpected issue shape",
        "summary = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "summary = {}": "invalid: acli returned an unexpected issue shape",
        "summary removed": "summary=null",
        "updatedAt = \\"\\"": "updatedAt=null",
        "updatedAt = \\"x\\"": "invalid: acli returned an unexpected issue shape",
        "updatedAt = 7": "invalid: acli returned an unexpected issue shape",
        "updatedAt = []": "invalid: acli returned an unexpected issue shape",
        "updatedAt = null": "updatedAt=null",
        "updatedAt = true": "invalid: acli returned an unexpected issue shape",
        "updatedAt = {toString:1}": "invalid: acli returned an unexpected issue shape",
        "updatedAt = {}": "invalid: acli returned an unexpected issue shape",
        "updatedAt removed": "updatedAt=null",
        "url = \\"\\"": "url=absent",
        "url = \\"x\\"": "url=absent",
        "url = 7": "url=absent",
        "url = []": "url=absent",
        "url = null": "url=absent",
        "url = true": "url=absent",
        "url = {toString:1}": "url=absent",
        "url = {}": "url=absent",
        "url removed": "url=absent",
      }
    `);
  });

  test('malformed bodies, values and bounds of the view', async () => {
    const baseline = await baselineOf(restBase);
    const fields = restBase.fields;
    const withFields = (patch: Record<string, unknown>) => ({ ...restBase, fields: { ...fields, ...patch } });
    const comments = (entries: readonly unknown[], total?: unknown) =>
      withFields({ comment: { comments: entries, ...(total === undefined ? {} : { total }) } });
    const comment = (index: number, patch: Record<string, unknown> = {}) => ({
      author: { displayName: `Author ${String(index)}` },
      body: `Note ${String(index)}`,
      created: `2026-10-${String(10 + index).padStart(2, '0')}T08:00:00Z`,
      id: String(index),
      ...patch,
    });
    const cases: (readonly [string, CliResponse, CliResponse?])[] = [
      ...MALFORMED_BODIES.map(([name, stdout]) => [name, { stdout }] as const),
      ['key lowercase with spaces', json({ ...restBase, key: ' abc-12 ' })],
      ['key of another issue', json({ ...restBase, key: 'ABC-13' })],
      ['summary empty', json(withFields({ summary: '' }))],
      ['summary at 256', json(withFields({ summary: padded('s', 256) }))],
      ['summary at 257', json(withFields({ summary: padded('s', 257) }))],
      ['status name at 257', json(withFields({ status: { name: padded('n', 257) } }))],
      ['status bare name at 257', json(withFields({ status: padded('n', 257) }))],
      ...(['new', 'done', 'undefined', 'DONE', 'other'] as const).map(
        (key) =>
          [`status category key ${key}`, json(withFields({ status: { name: 'S', statusCategory: { key } } }))] as const,
      ),
      ...(['To Do', 'in progress', 'Done', 'No Category', 'Other'] as const).map(
        (name) =>
          [
            `status category name ${name}`,
            json(withFields({ status: { name: 'S', statusCategory: { name } } })),
          ] as const,
      ),
      [
        'status category key wins over name',
        json(withFields({ status: { name: 'S', statusCategory: { key: 'new', name: 'Done' } } })),
      ],
      ['updated without colon offset', json(withFields({ updated: '2026-10-21T10:00:00+0530' }))],
      ['updated invalid', json(withFields({ updated: 'later' }))],
      ['updated empty, updatedAt valid', json(withFields({ updated: '', updatedAt: '2026-10-21T11:00:00Z' }))],
      ['updated null, updatedAt valid', json(withFields({ updated: null, updatedAt: '2026-10-21T11:00:00Z' }))],
      ['assignee address only', json(withFields({ assignee: 'person@example.invalid' }))],
      ['assignee name field', json(withFields({ assignee: { name: 'Login Name' } }))],
      ['assignee empty object', json(withFields({ assignee: {} }))],
      ['assignee label at 65', json(withFields({ assignee: padded('a', 65) }))],
      ['parent key lowercase', json(withFields({ parent: { key: 'abc-1' } }))],
      ['parent key zero', json(withFields({ parent: 'ABC-0' }))],
      ['parent key not an issue key', json(withFields({ parent: 'not a key' }))],
      ['parent object without key', json(withFields({ parent: { id: 1 } }))],
      ['parent object with numeric key', json(withFields({ parent: { key: 7 } }))],
      ['sprint object', json(withFields({ sprint: { name: 'Sprint 9' } }))],
      ['sprint empty list', json(withFields({ sprint: [] }))],
      ['sprint at 257', json(withFields({ sprint: padded('p', 257) }))],
      ['comments bare array under comments', json(withFields({ comment: undefined, comments: [comment(1)] }))],
      ['comments container null', json(withFields({ comment: null }))],
      ['comments 10 entries', json(comments(Array.from({ length: 10 }, (_, index) => comment(index + 1))))],
      ['comments 11 entries', json(comments(Array.from({ length: 11 }, (_, index) => comment(index + 1))))],
      ['comments total above entries', json(comments([comment(1)], 40))],
      ['comments total negative', json(comments([comment(1)], -1))],
      ['comments total fractional', json(comments([comment(1)], 1.5))],
      ['comments total string', json(comments([comment(1)], '3'))],
      ['comments total zero below entries', json(comments([comment(1)], 0))],
      ['comment id empty', json(comments([comment(1, { id: '' })]))],
      ['comment id missing', json(comments([comment(1, { id: undefined })]))],
      [
        'comment createdAt instead of created',
        json(comments([comment(1, { created: undefined, createdAt: '2026-10-11T08:00:00Z' })])),
      ],
      ['comment created invalid', json(comments([comment(1, { created: 'later' })]))],
      ['comment equal instants keep order', json(comments([comment(1, { id: 'a' }), comment(1, { id: 'b' })]))],
      ['comment excerpt at 280', json(comments([comment(1, { body: padded('e', 280) })]))],
      ['comment excerpt at 281', json(comments([comment(1, { body: padded('e', 281) })]))],
      ['comment excerpt whitespace collapsed', json(comments([comment(1, { body: '  a \n\t b  ' })]))],
      [
        'comment ADF mention',
        json(comments([comment(1, { body: { content: [{ attrs: { text: '@Someone' }, type: 'mention' }] } })])),
      ],
      // Each deepAdf wrapper adds two traversal levels: the object and its content array.
      ['comment ADF text at depth 20', json(comments([comment(1, { body: deepAdf(10) })]))],
      ['comment ADF text at depth 21', json(comments([comment(1, { body: [deepAdf(10)] })]))],
      ['comment ADF 19 wrappers (text at depth 38)', json(comments([comment(1, { body: deepAdf(19) })]))],
      ['comment ADF 20 wrappers (text at depth 40)', json(comments([comment(1, { body: deepAdf(20) })]))],
      ['comment ADF text at visit 2000', json(comments([comment(1, { body: adfTextAtVisit(2000) })]))],
      ['comment ADF text at visit 2001', json(comments([comment(1, { body: adfTextAtVisit(2001) })]))],
      // The walk stops once the text read reaches the excerpt bound (each text counts one separator).
      [
        'comment ADF text reaching 279 characters, then one more',
        json(
          comments([
            comment(1, {
              body: {
                content: [
                  { text: padded('w', 278), type: 'text' },
                  { text: 'z', type: 'text' },
                ],
              },
            }),
          ]),
        ),
      ],
      [
        'comment ADF text reaching 280 characters, then one more',
        json(
          comments([
            comment(1, {
              body: {
                content: [
                  { text: padded('w', 279), type: 'text' },
                  { text: 'z', type: 'text' },
                ],
              },
            }),
          ]),
        ),
      ],
      [
        'comment ADF 3000 text nodes',
        json(
          comments([
            comment(1, { body: { content: Array.from({ length: 3000 }, () => ({ text: 'w', type: 'text' })) } }),
          ]),
        ),
      ],
      ['comment body number', json(comments([comment(1, { body: 7 })]))],
      ['comment author address', json(comments([comment(1, { author: { emailAddress: 'someone@example.invalid' } })]))],
      ['comment author at 65', json(comments([comment(1, { author: padded('a', 65) })]))],
      ['comment author missing', json(comments([comment(1, { author: undefined })]))],
      [
        'self on atl-paas, auth site known',
        json({ ...restBase, self: 'https://api.private.atl-paas.net/rest/api/3/issue/1' }),
      ],
      [
        'self on atl-paas, auth site unknown',
        json({ ...restBase, self: 'https://api.private.atl-paas.net/rest/api/3/issue/1' }),
        { stdout: 'not signed in' },
      ],
      [
        'self on atl-paas, auth fails',
        json({ ...restBase, self: 'https://api.private.atl-paas.net/rest/api/3/issue/1' }),
        { exitCode: 1, stdout: '' },
      ],
      [
        'self on api.atlassian.com',
        json({ ...restBase, self: 'https://api.atlassian.com/ex/jira/x/rest/api/3/issue/1' }),
      ],
      ['self not a URL', json({ ...restBase, self: 'not a url' })],
      [
        'self absent, url browse link',
        json({ ...restBase, self: undefined, url: 'https://fixture.atlassian.net/browse/ABC-12' }),
      ],
      [
        'self number, url browse link',
        json({ ...restBase, self: 7, url: 'https://fixture.atlassian.net/browse/ABC-12' }),
      ],
      ['fields not an object, flat summary', json({ fields: 7, key: KEY, summary: 'Top summary' })],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, view, auth] of cases) {
      outcomes[name] = summarize(baseline, await observeOne(view, auth));
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "JSON array": "invalid: acli returned an unexpected issue shape",
        "JSON null": "invalid: acli returned an unexpected issue shape",
        "JSON number": "invalid: acli returned an unexpected issue shape",
        "JSON object": "assigneeLabel=null commentCount=null comments=[] parentKey=null sprint=null status=null statusCategory=null summary=null updatedAt=null url=absent",
        "JSON string": "invalid: acli returned an unexpected issue shape",
        "assignee address only": "assigneeLabel="person"",
        "assignee empty object": "assigneeLabel="someone"",
        "assignee label at 65": "assigneeLabel="axxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"",
        "assignee name field": "assigneeLabel="Login Name"",
        "comment ADF 19 wrappers (text at depth 38)": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"","id":"1"}]",
        "comment ADF 20 wrappers (text at depth 40)": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"","id":"1"}]",
        "comment ADF 3000 text nodes": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w w","id":"1"}]",
        "comment ADF mention": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"@Someone","id":"1"}]",
        "comment ADF text at depth 20": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"deep","id":"1"}]",
        "comment ADF text at depth 21": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"","id":"1"}]",
        "comment ADF text at visit 2000": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"last","id":"1"}]",
        "comment ADF text at visit 2001": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"","id":"1"}]",
        "comment ADF text reaching 279 characters, then one more": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"wxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx z","id":"1"}]",
        "comment ADF text reaching 280 characters, then one more": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"wxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","id":"1"}]",
        "comment author address": "commentCount=1 comments=[{"authorLabel":"someone","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"1"}]",
        "comment author at 65": "commentCount=1 comments=[{"authorLabel":"axxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"1"}]",
        "comment author missing": "commentCount=1 comments=[{"authorLabel":"someone","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"1"}]",
        "comment body number": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"","id":"1"}]",
        "comment created invalid": "invalid: acli returned an unexpected issue shape",
        "comment createdAt instead of created": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"1"}]",
        "comment equal instants keep order": "comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"a"},{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"b"}]",
        "comment excerpt at 280": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"exxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","id":"1"}]",
        "comment excerpt at 281": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"exxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx","id":"1"}]",
        "comment excerpt whitespace collapsed": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"a b","id":"1"}]",
        "comment id empty": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"comment-0"}]",
        "comment id missing": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"comment-0"}]",
        "comments 10 entries": "commentCount=10 comments=[{"authorLabel":"Author 10","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Note 10","id":"10"},{"authorLabel":"Author 9","createdAt":"2026-10-19T08:00:00.000Z","excerpt":"Note 9","id":"9"},{"authorLabel":"Author 8","createdAt":"2026-10-18T08:00:00.000Z","excerpt":"Note 8","id":"8"},{"authorLabel":"Author 7","createdAt":"2026-10-17T08:00:00.000Z","excerpt":"Note 7","id":"7"},{"authorLabel":"Author 6","createdAt":"2026-10-16T08:00:00.000Z","excerpt":"Note 6","id":"6"},{"authorLabel":"Author 5","createdAt":"2026-10-15T08:00:00.000Z","excerpt":"Note 5","id":"5"},{"authorLabel":"Author 4","createdAt":"2026-10-14T08:00:00.000Z","excerpt":"Note 4","id":"4"},{"authorLabel":"Author 3","createdAt":"2026-10-13T08:00:00.000Z","excerpt":"Note 3","id":"3"},{"authorLabel":"Author 2","createdAt":"2026-10-12T08:00:00.000Z","excerpt":"Note 2","id":"2"},{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"1"}]",
        "comments 11 entries": "commentCount=11 comments=[{"authorLabel":"Author 11","createdAt":"2026-10-21T08:00:00.000Z","excerpt":"Note 11","id":"11"},{"authorLabel":"Author 10","createdAt":"2026-10-20T08:00:00.000Z","excerpt":"Note 10","id":"10"},{"authorLabel":"Author 9","createdAt":"2026-10-19T08:00:00.000Z","excerpt":"Note 9","id":"9"},{"authorLabel":"Author 8","createdAt":"2026-10-18T08:00:00.000Z","excerpt":"Note 8","id":"8"},{"authorLabel":"Author 7","createdAt":"2026-10-17T08:00:00.000Z","excerpt":"Note 7","id":"7"},{"authorLabel":"Author 6","createdAt":"2026-10-16T08:00:00.000Z","excerpt":"Note 6","id":"6"},{"authorLabel":"Author 5","createdAt":"2026-10-15T08:00:00.000Z","excerpt":"Note 5","id":"5"},{"authorLabel":"Author 4","createdAt":"2026-10-14T08:00:00.000Z","excerpt":"Note 4","id":"4"},{"authorLabel":"Author 3","createdAt":"2026-10-13T08:00:00.000Z","excerpt":"Note 3","id":"3"},{"authorLabel":"Author 2","createdAt":"2026-10-12T08:00:00.000Z","excerpt":"Note 2","id":"2"}]",
        "comments bare array under comments": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"1"}]",
        "comments container null": "commentCount=null comments=[]",
        "comments total above entries": "commentCount=40 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"1"}]",
        "comments total fractional": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"1"}]",
        "comments total negative": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"1"}]",
        "comments total string": "commentCount=1 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"1"}]",
        "comments total zero below entries": "commentCount=0 comments=[{"authorLabel":"Author 1","createdAt":"2026-10-11T08:00:00.000Z","excerpt":"Note 1","id":"1"}]",
        "empty output": "invalid: acli returned an unexpected issue shape",
        "fields not an object, flat summary": "assigneeLabel=null commentCount=null comments=[] parentKey=null sprint=null status=null statusCategory=null summary="Top summary" updatedAt=null url=absent",
        "key lowercase with spaces": "same as baseline",
        "key of another issue": "invalid: acli returned an unexpected issue shape",
        "not JSON": "invalid: acli returned an unexpected issue shape",
        "parent key lowercase": "same as baseline",
        "parent key not an issue key": "parentKey=null",
        "parent key zero": "parentKey=null",
        "parent object with numeric key": "invalid: acli returned an unexpected issue shape",
        "parent object without key": "parentKey=null",
        "self absent, url browse link": "same as baseline",
        "self not a URL": "url=absent",
        "self number, url browse link": "url=absent",
        "self on api.atlassian.com": "url=absent",
        "self on atl-paas, auth fails": "url=absent",
        "self on atl-paas, auth site known": "url="https://fixture-site.atlassian.net/browse/ABC-12"",
        "self on atl-paas, auth site unknown": "url=absent",
        "sprint at 257": "sprint=<256 characters starting "pxxxxxxxxxxxxxxxxxxxxxxx">",
        "sprint empty list": "sprint=null",
        "sprint object": "sprint="Sprint 9"",
        "status bare name at 257": "status=<256 characters starting "nxxxxxxxxxxxxxxxxxxxxxxx"> statusCategory="unknown"",
        "status category key DONE": "status="S" statusCategory="done"",
        "status category key done": "status="S" statusCategory="done"",
        "status category key new": "status="S" statusCategory="todo"",
        "status category key other": "status="S" statusCategory="unknown"",
        "status category key undefined": "status="S" statusCategory="unknown"",
        "status category key wins over name": "status="S" statusCategory="todo"",
        "status category name Done": "status="S" statusCategory="done"",
        "status category name No Category": "status="S" statusCategory="unknown"",
        "status category name Other": "status="S" statusCategory="unknown"",
        "status category name To Do": "status="S" statusCategory="todo"",
        "status category name in progress": "status="S"",
        "status name at 257": "status=<256 characters starting "nxxxxxxxxxxxxxxxxxxxxxxx"> statusCategory="unknown"",
        "summary at 256": "summary=<256 characters starting "sxxxxxxxxxxxxxxxxxxxxxxx">",
        "summary at 257": "summary=<256 characters starting "sxxxxxxxxxxxxxxxxxxxxxxx">",
        "summary empty": "summary=""",
        "truncated JSON": "invalid: acli returned an unexpected issue shape",
        "updated empty, updatedAt valid": "updatedAt=null",
        "updated invalid": "invalid: acli returned an unexpected issue shape",
        "updated null, updatedAt valid": "updatedAt="2026-10-21T11:00:00.000Z"",
        "updated without colon offset": "updatedAt="2026-10-21T04:30:00.000Z"",
        "whitespace only": "invalid: acli returned an unexpected issue shape",
      }
    `);
  });

  test('no JSON value at any position of the REST-style or flat view makes the parser die', async () => {
    const failureOf = async (body: unknown): Promise<string | null> => {
      const result = await observeOne(json(body));
      return typeof result === 'string' ? result : null;
    };
    const rest = await hostileSweep(restBase, failureOf);
    const flat = await hostileSweep(flatBase, failureOf);
    expect([...rest.failures, ...flat.failures]).toEqual([]);
    expect({ flat: flat.substitutions, rest: rest.substitutions }).toEqual({ flat: 102, rest: 295 });
  });

  test('a status category named by an Object.prototype property is unknown', async () => {
    const names = [...new Set([...Object.getOwnPropertyNames(Object.prototype), '__proto__'])];
    const notUnknown: string[] = [];
    let cases = 0;
    for (const name of names) {
      for (const [shape, statusCategory] of [
        ['key', { key: name }],
        ['name', { name }],
        ['key and name', { key: name, name }],
      ] as const) {
        cases += 1;
        const result = await observeOne(
          json({ ...restBase, fields: { ...restBase.fields, status: { name: 'In Review', statusCategory } } }),
        );
        const category = typeof result === 'string' ? result : result.statusCategory;
        if (category !== 'unknown' || !JIRA_STATUS_CATEGORIES.includes(category)) {
          notUnknown.push(`${shape} ${name}: ${typeof category === 'string' ? category : typeof category}`);
        }
      }
    }
    expect(notUnknown).toEqual([]);
    expect(cases).toBe(36);
  });
});

describe('acli error bodies (httpStatusOf)', () => {
  test('error bodies of a failed view, and of a failed discovery search', async () => {
    const bodies: readonly (readonly [string, string])[] = [
      ...MALFORMED_BODIES,
      ['status 401', '{"status":401}'],
      ['status 403', '{"status":403}'],
      ['status 404', '{"status":404}'],
      ['status 500', '{"status":500}'],
      ['status "404"', '{"status":"404"}'],
      ['status "4044"', '{"status":"4044"}'],
      // In range once read as a number, so only the three-digit text check can refuse it.
      ['status "0404"', '{"status":"0404"}'],
      // In range once read as a number, so only the digits of the text check can refuse it.
      ['status "1e2"', '{"status":"1e2"}'],
      ['status 99', '{"status":99}'],
      ['status 100', '{"status":100}'],
      ['status 599', '{"status":599}'],
      ['status 600', '{"status":600}'],
      ['status 404.5', '{"status":404.5}'],
      ['status null', '{"status":null}'],
      ['statusCode 404', '{"statusCode":404}'],
      ['httpStatus 404', '{"httpStatus":404}'],
      ['status_code 404', '{"status_code":404}'],
      ['code 401', '{"code":401}'],
      ['code text, statusCode 404', '{"code":"NOT_FOUND","statusCode":404}'],
      ['status 99 then statusCode 404', '{"status":99,"statusCode":404}'],
      ['error.status 404', '{"error":{"status":404}}'],
      ['response.statusCode 401', '{"response":{"statusCode":401}}'],
      ['top-level wins over error', '{"error":{"status":404},"status":401}'],
      ['error not an object, response 404', '{"error":"x","response":{"status":404}}'],
      ['nested deeper', '{"error":{"response":{"status":404}}}'],
      ['array body', '[{"status":404}]'],
      ['status with unknown keys', '{"status":404,"errorMessages":["x"],"extra":{}}'],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, stdout] of bodies) {
      const view = await observeOne({ exitCode: 1, stdout });
      const search = await settle(discoverJiraIssues({ run: answeringRunner(() => ({ exitCode: 1, stdout })) }));
      outcomes[name] = `view ${summarize({}, view)} | search ${
        typeof search === 'string' ? search : `${search.outcome}: ${String(search.outcomeMessage)}`
      }`;
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "JSON array": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "JSON null": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "JSON number": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "JSON object": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "JSON string": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "array body": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "code 401": "view unauthenticated: Jira rejected the credentials (HTTP 401); sign in to Jira (acli jira auth login) | search unauthenticated: acli discovery unauthenticated (exit 1)",
        "code text, statusCode 404": "view not-found: Jira returned HTTP 404 (not found or not visible to this account) | search not-found: acli discovery not-found (exit 1)",
        "empty output": "view network: acli exited 1 without output (network failure or not signed in) | search network: acli discovery network (exit 1)",
        "error not an object, response 404": "view not-found: Jira returned HTTP 404 (not found or not visible to this account) | search not-found: acli discovery not-found (exit 1)",
        "error.status 404": "view not-found: Jira returned HTTP 404 (not found or not visible to this account) | search not-found: acli discovery not-found (exit 1)",
        "httpStatus 404": "view not-found: Jira returned HTTP 404 (not found or not visible to this account) | search not-found: acli discovery not-found (exit 1)",
        "nested deeper": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "not JSON": "view invalid: acli exited 1 with an unreadable body | search network: acli discovery network (exit 1)",
        "response.statusCode 401": "view unauthenticated: Jira rejected the credentials (HTTP 401); sign in to Jira (acli jira auth login) | search unauthenticated: acli discovery unauthenticated (exit 1)",
        "status \\"0404\\"": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "status \\"1e2\\"": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "status \\"404\\"": "view not-found: Jira returned HTTP 404 (not found or not visible to this account) | search not-found: acli discovery not-found (exit 1)",
        "status \\"4044\\"": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "status 100": "view network: Jira returned HTTP 100 | search network: acli discovery network (exit 1)",
        "status 401": "view unauthenticated: Jira rejected the credentials (HTTP 401); sign in to Jira (acli jira auth login) | search unauthenticated: acli discovery unauthenticated (exit 1)",
        "status 403": "view unauthenticated: Jira rejected the credentials (HTTP 403); sign in to Jira (acli jira auth login) | search unauthenticated: acli discovery unauthenticated (exit 1)",
        "status 404": "view not-found: Jira returned HTTP 404 (not found or not visible to this account) | search not-found: acli discovery not-found (exit 1)",
        "status 404.5": "view network: Jira returned HTTP 404.5 | search network: acli discovery network (exit 1)",
        "status 500": "view network: Jira returned HTTP 500 | search network: acli discovery network (exit 1)",
        "status 599": "view network: Jira returned HTTP 599 | search network: acli discovery network (exit 1)",
        "status 600": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "status 99": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "status 99 then statusCode 404": "view not-found: Jira returned HTTP 404 (not found or not visible to this account) | search not-found: acli discovery not-found (exit 1)",
        "status null": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "status with unknown keys": "view not-found: Jira returned HTTP 404 (not found or not visible to this account) | search not-found: acli discovery not-found (exit 1)",
        "statusCode 404": "view not-found: Jira returned HTTP 404 (not found or not visible to this account) | search not-found: acli discovery not-found (exit 1)",
        "status_code 404": "view network: acli exited 1 with an error body without an HTTP status | search network: acli discovery network (exit 1)",
        "top-level wins over error": "view unauthenticated: Jira rejected the credentials (HTTP 401); sign in to Jira (acli jira auth login) | search unauthenticated: acli discovery unauthenticated (exit 1)",
        "truncated JSON": "view invalid: acli exited 1 with an unreadable body | search network: acli discovery network (exit 1)",
        "whitespace only": "view network: acli exited 1 without output (network failure or not signed in) | search network: acli discovery network (exit 1)",
      }
    `);
  });

  test('no JSON value at any position of an error body makes the classification die', async () => {
    const base = { error: { status: 404 }, response: { statusCode: 401 }, status: 403 };
    const sweep = await hostileSweep(base, async (body) => {
      const stdout = JSON.stringify(body);
      const view = await observeOne({ exitCode: 1, stdout });
      const search = await settle(discoverJiraIssues({ run: answeringRunner(() => ({ exitCode: 1, stdout })) }));
      const died = [view, search].filter((result) => typeof result === 'string');
      return died.length === 0 ? null : died.join(' | ');
    });
    expect(sweep.failures).toEqual([]);
    expect(sweep.substitutions).toBe(39);
  });
});

describe('acli jira workitem search --json (parseJiraIssueSearch)', () => {
  const summarizeBatch = (
    batch: Awaited<
      ReturnType<
        typeof settle<{ keys: readonly string[]; outcome: string; outcomeMessage: string | null; truncated: boolean }>
      >
    >,
  ): string =>
    typeof batch === 'string'
      ? batch
      : `${batch.outcome}${batch.outcomeMessage === null ? '' : `: ${batch.outcomeMessage}`} keys=[${batch.keys.join(',')}] truncated=${String(batch.truncated)}`;
  const search = async (response: CliResponse, limit?: number): Promise<string> =>
    summarizeBatch(
      await settle(
        discoverJiraIssues({ run: answeringRunner(() => response), ...(limit === undefined ? {} : { limit }) }),
      ),
    );
  const arrayBase = [{ fields: { summary: 'One' }, key: 'ABC-1' }, { key: 'ABC-2' }];
  const envelopeBase = { issues: [{ key: 'ABC-1' }, { key: 'ABC-2' }], maxResults: 50, total: 2 };

  test('single mutations of the array and envelope search results', async () => {
    const outcomes: Record<string, string> = {
      'array baseline': await search(json(arrayBase)),
      'envelope baseline': await search(json(envelopeBase)),
    };
    for (const [name, body] of singleMutations(arrayBase)) {
      outcomes[`array ${name}`] = await search(json(body));
    }
    for (const [name, body] of singleMutations(envelopeBase)) {
      outcomes[`envelope ${name}`] = await search(json(body));
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "array 0 + unknown key": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0 = \\"\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0 = \\"x\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0 = 7": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0 = []": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0 = null": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0 = true": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0 = {toString:1}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0 = {}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0.fields + unknown key": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields = \\"\\"": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields = \\"x\\"": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields = 7": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields = []": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields = null": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields = true": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields = {toString:1}": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields = {}": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields removed": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields.summary = \\"\\"": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields.summary = \\"x\\"": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields.summary = 7": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields.summary = []": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields.summary = null": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields.summary = true": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields.summary = {toString:1}": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields.summary = {}": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.fields.summary removed": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 0.key = \\"\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0.key = \\"x\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0.key = 7": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0.key = []": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0.key = null": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0.key = true": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0.key = {toString:1}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0.key = {}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 0.key removed": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1 + unknown key": "observed keys=[ABC-1,ABC-2] truncated=false",
        "array 1 = \\"\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1 = \\"x\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1 = 7": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1 = []": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1 = null": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1 = true": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1 = {toString:1}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1 = {}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1.key = \\"\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1.key = \\"x\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1.key = 7": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1.key = []": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1.key = null": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1.key = true": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1.key = {toString:1}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1.key = {}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array 1.key removed": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "array baseline": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope (root) + unknown key": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope baseline": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope issues = \\"\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues = \\"x\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues = 7": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues = []": "observed keys=[] truncated=true",
        "envelope issues = null": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues = true": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues = {toString:1}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues = {}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues removed": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0 + unknown key": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope issues.0 = \\"\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0 = \\"x\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0 = 7": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0 = []": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0 = null": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0 = true": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0 = {toString:1}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0 = {}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0.key = \\"\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0.key = \\"x\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0.key = 7": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0.key = []": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0.key = null": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0.key = true": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0.key = {toString:1}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0.key = {}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.0.key removed": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1 + unknown key": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope issues.1 = \\"\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1 = \\"x\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1 = 7": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1 = []": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1 = null": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1 = true": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1 = {toString:1}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1 = {}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1.key = \\"\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1.key = \\"x\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1.key = 7": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1.key = []": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1.key = null": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1.key = true": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1.key = {toString:1}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1.key = {}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues.1.key removed": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope maxResults = \\"\\"": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope maxResults = \\"x\\"": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope maxResults = 7": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope maxResults = []": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope maxResults = null": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope maxResults = true": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope maxResults = {toString:1}": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope maxResults = {}": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope maxResults removed": "observed keys=[ABC-1,ABC-2] truncated=false",
        "envelope total = \\"\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope total = \\"x\\"": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope total = 7": "observed keys=[ABC-1,ABC-2] truncated=true",
        "envelope total = []": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope total = null": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope total = true": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope total = {toString:1}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope total = {}": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope total removed": "observed keys=[ABC-1,ABC-2] truncated=false",
      }
    `);
  });

  test('malformed bodies, values and bounds of the search', async () => {
    const keys = (count: number) => Array.from({ length: count }, (_, index) => ({ key: `ABC-${String(index + 1)}` }));
    const cases: (readonly [string, CliResponse, number?])[] = [
      ...MALFORMED_BODIES.map(([name, stdout]) => [name, { stdout }] as const),
      ['key zero', json([{ key: 'ABC-0' }])],
      ['key lowercase', json([{ key: 'abc-1' }])],
      ['key with spaces', json([{ key: ' ABC-1' }])],
      // Each part of the issue key pattern, at its edges.
      ['key with a trailing space', json([{ key: 'ABC-1 ' }])],
      ['key fractional number', json([{ key: 'ABC-1.5' }])],
      ['key project of one letter', json([{ key: 'A-1' }])],
      ['key project of two letters', json([{ key: 'AB-1' }])],
      ['key project with a digit', json([{ key: 'A1-1' }])],
      ['key project starting with a digit', json([{ key: '1AB-1' }])],
      ['key project with an underscore', json([{ key: 'A_B-1' }])],
      ['key at 256', json([{ key: `A${'B'.repeat(253)}-1` }])],
      ['key at 257', json([{ key: `A${'B'.repeat(254)}-1` }])],
      ['duplicate keys', json([{ key: 'ABC-1' }, { key: 'ABC-1' }])],
      ['envelope total below rows', json({ issues: keys(2), total: 1 })],
      ['envelope total above rows', json({ issues: keys(2), total: 5 })],
      ['envelope total fractional', json({ issues: keys(2), total: 2.5 })],
      ['envelope total as text', json({ issues: keys(2), total: '2' })],
      ['envelope total largest safe integer', json({ issues: keys(2), total: Number.MAX_SAFE_INTEGER })],
      ['envelope total unsafe', json({ issues: keys(2), total: 2 ** 53 })],
      // No rows, so only the number check can refuse a null total (null >= 0 holds in JavaScript).
      ['envelope total null', json({ issues: [], total: null })],
      ['envelope issues not an array', json({ issues: {}, total: 0 })],
      // Its length cannot become a number, so only the array check refuses it before the total is compared.
      ['envelope issues an object with an unreadable length', json({ issues: { length: { toString: 0 } }, total: 0 })],
      ['envelope without issues', json({ total: 0 })],
      ['limit 2, one row', json(keys(1)), 2],
      ['limit 2, two rows', json(keys(2)), 2],
      ['limit 2, three rows', json(keys(3)), 2],
      ['limit 50, fifty rows', json(keys(50))],
      ['limit 50, fifty-one rows', json(keys(51))],
    ];
    const outcomes: Record<string, string> = {};
    for (const [name, response, limit] of cases) {
      outcomes[name] = await search(response, limit);
    }
    expect(outcomes).toMatchInlineSnapshot(`
      {
        "JSON array": "observed keys=[] truncated=false",
        "JSON null": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "JSON number": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "JSON object": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "JSON string": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "duplicate keys": "observed keys=[ABC-1] truncated=false",
        "empty output": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues an object with an unreadable length": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope issues not an array": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope total above rows": "observed keys=[ABC-1,ABC-2] truncated=true",
        "envelope total as text": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope total below rows": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope total fractional": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope total largest safe integer": "observed keys=[ABC-1,ABC-2] truncated=true",
        "envelope total null": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope total unsafe": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "envelope without issues": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "key at 256": "observed keys=[ABBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB-1] truncated=false",
        "key at 257": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "key fractional number": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "key lowercase": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "key project of one letter": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "key project of two letters": "observed keys=[AB-1] truncated=false",
        "key project starting with a digit": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "key project with a digit": "observed keys=[A1-1] truncated=false",
        "key project with an underscore": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "key with a trailing space": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "key with spaces": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "key zero": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "limit 2, one row": "observed keys=[ABC-1] truncated=false",
        "limit 2, three rows": "observed keys=[ABC-1,ABC-2] truncated=true",
        "limit 2, two rows": "observed keys=[ABC-1,ABC-2] truncated=true",
        "limit 50, fifty rows": "observed keys=[ABC-1,ABC-2,ABC-3,ABC-4,ABC-5,ABC-6,ABC-7,ABC-8,ABC-9,ABC-10,ABC-11,ABC-12,ABC-13,ABC-14,ABC-15,ABC-16,ABC-17,ABC-18,ABC-19,ABC-20,ABC-21,ABC-22,ABC-23,ABC-24,ABC-25,ABC-26,ABC-27,ABC-28,ABC-29,ABC-30,ABC-31,ABC-32,ABC-33,ABC-34,ABC-35,ABC-36,ABC-37,ABC-38,ABC-39,ABC-40,ABC-41,ABC-42,ABC-43,ABC-44,ABC-45,ABC-46,ABC-47,ABC-48,ABC-49,ABC-50] truncated=true",
        "limit 50, fifty-one rows": "observed keys=[ABC-1,ABC-2,ABC-3,ABC-4,ABC-5,ABC-6,ABC-7,ABC-8,ABC-9,ABC-10,ABC-11,ABC-12,ABC-13,ABC-14,ABC-15,ABC-16,ABC-17,ABC-18,ABC-19,ABC-20,ABC-21,ABC-22,ABC-23,ABC-24,ABC-25,ABC-26,ABC-27,ABC-28,ABC-29,ABC-30,ABC-31,ABC-32,ABC-33,ABC-34,ABC-35,ABC-36,ABC-37,ABC-38,ABC-39,ABC-40,ABC-41,ABC-42,ABC-43,ABC-44,ABC-45,ABC-46,ABC-47,ABC-48,ABC-49,ABC-50] truncated=true",
        "not JSON": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "truncated JSON": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "whitespace only": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
      }
    `);
  });

  test('no JSON value at any position of the array or envelope search result makes the parser die', async () => {
    const failureOf = async (body: unknown): Promise<string | null> => {
      const result = await search(json(body));
      return result.startsWith('died:') ? result : null;
    };
    const array = await hostileSweep(arrayBase, failureOf);
    const envelope = await hostileSweep(envelopeBase, failureOf);
    expect([...array.failures, ...envelope.failures]).toEqual([]);
    expect({ array: array.substitutions, envelope: envelope.substitutions }).toEqual({ array: 45, envelope: 52 });
  });

  test('the change search refuses keys it did not ask for', async () => {
    const changed = async (response: CliResponse): Promise<string> =>
      summarizeBatch(
        await settle(
          discoverChangedJiraIssues({
            keys: ['ABC-1', 'ABC-2'],
            now: NOW,
            run: answeringRunner(() => response),
            since: '2026-10-21T20:00:00.000Z',
          }),
        ),
      );
    expect({
      'asked keys': await changed(json([{ key: 'ABC-2' }])),
      'malformed body': await changed({ stdout: '{}' }),
      'unasked key': await changed(json([{ key: 'ABC-1' }, { key: 'ABC-3' }])),
    }).toMatchInlineSnapshot(`
      {
        "asked keys": "observed keys=[ABC-2] truncated=false",
        "malformed body": "invalid: acli returned an unexpected issue search shape keys=[] truncated=false",
        "unasked key": "invalid: Jira change search scope or response is invalid keys=[] truncated=false",
      }
    `);
  });
});
