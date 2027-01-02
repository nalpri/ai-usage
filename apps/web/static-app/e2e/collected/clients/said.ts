/** What the stand-ins for the clients say, how long they take, and the files of the home that they read and write. */

/** What a client tells on its standard error, which the application may show nowhere. */
export const PRIVATE_DIAGNOSTIC = 'PRIVATE_PROVIDER_STDERR_SENTINEL_027';

/** The pull requests that the operator wrote, as `gh search prs` tells them. */
export const PULL_REQUESTS = 'pull-requests.json';
/** What `gh` was asked, one question to a line. */
export const GH_LOG = 'gh-calls.jsonl';

export const CLAUDE_FINDINGS =
  'Finding 1: packages/fixture/a.ts:1 (low) The fixture change has no test.\nFinding 2: README.md:3 (info) Wording only.';
/** Claude Code works this long, so that a second request meets a review that is going on. */
export const CLAUDE_REVIEW_MS = 2500;

/** How Codex reviews: `success` hands in a result, `hold` goes on until it is told to stop. */
export const CODEX_MODE = 'codex-mode';
/** What the app server of Codex was asked, one request to a line. */
export const CODEX_LOG = 'codex-requests.jsonl';
/** Codex works this long, so that a reader sees a review that is going on. */
export const CODEX_REVIEW_MS = 2500;
