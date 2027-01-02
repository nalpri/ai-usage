import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { GH_LOG, PRIVATE_DIAGNOSTIC, PULL_REQUESTS } from './said';

/**
 * A `gh` that is signed in, for the home that its first argument names. It answers the questions that the application asks,
 * notes what it was asked, and fails at anything else. The pull requests of the operator are in a file of that home.
 */

const [home = '', ...args] = process.argv.slice(2);
const [command, subcommand, ...rest] = args;

const answer = (value: unknown): void => {
  process.stdout.write(JSON.stringify(value));
};
const refuse = (): void => {
  process.exitCode = 1;
};

const searchPullRequests = (): void => {
  if (rest.includes('--author=@me')) {
    process.stdout.write(readFileSync(path.join(home, PULL_REQUESTS), 'utf8'));
  } else if (rest.includes('user-review-requested:@me') || rest.includes('--review-requested=@me')) {
    answer([]);
  } else {
    refuse();
  }
};

const viewPullRequest = (): void => {
  const number = Number(rest[0] ?? '42');
  const repository = rest[rest.indexOf('--repo') + 1] ?? 'fixture/ai-usage';
  const isDiscovered = repository === 'fixture/discovered' && number === 77;
  answer({
    baseRefName: 'main',
    closedAt: null,
    createdAt: '2026-07-01T09:00:00Z',
    headRefName: 'fixture/topic',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergedAt: null,
    mergeStateStatus: 'CLEAN',
    reviewDecision: 'REVIEW_REQUIRED',
    state: 'OPEN',
    statusCheckRollup: isDiscovered ? [{ conclusion: 'SUCCESS', status: 'COMPLETED' }] : [],
    title: isDiscovered ? 'Discovered fixture pull request' : 'Fixture pull request',
    updatedAt: '2026-07-03T11:00:00Z',
    url: `https://github.com/${repository}/pull/${number}`,
  });
};

/** The threads of a pull request. The question is refused unless it is one that only reads, about one pull request. */
const answerQuestion = (): void => {
  const fields = Object.fromEntries(
    rest
      .filter((_, index) => index % 2 === 1)
      .map((field) => {
        const separator = field.indexOf('=');
        return [field.slice(0, separator), field.slice(separator + 1)];
      }),
  );
  const { name, number, owner, query = '' } = fields;
  const isRead = query.trimStart().startsWith('query(') && query.includes('reviewThreads(first: 100)');
  if (!(isRead && name && owner && Number.isSafeInteger(Number(number || Number.NaN)))) {
    refuse();
    return;
  }
  const isDiscovered = owner === 'fixture' && name === 'discovered' && number === '77';
  const nodes = isDiscovered ? [{ isResolved: false }, { isResolved: true }, { isResolved: false }] : [];
  const none = { nodes: [], totalCount: 0 };
  answer({
    data: {
      repository: {
        pullRequest: { reviews: none, reviewThreads: { nodes, totalCount: nodes.length }, timelineItems: none },
      },
    },
  });
};

process.stderr.write(PRIVATE_DIAGNOSTIC);
appendFileSync(path.join(home, GH_LOG), `${JSON.stringify(args)}\n`, { mode: 0o600 });
switch (`${command} ${subcommand}`) {
  case 'auth token':
    process.stdout.write('fixture-token\n');
    break;
  case 'pr list':
    answer([{ number: 42, url: 'https://github.com/fixture/ai-usage/pull/42' }]);
    break;
  case 'pr view':
    viewPullRequest();
    break;
  case 'search prs':
    searchPullRequests();
    break;
  case 'api graphql':
    answerQuestion();
    break;
  default:
    if (command === 'api') {
      answer({ message: 'Not Found', status: '404' });
    }
    refuse();
}
