import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isRecord } from '@ai-usage/report-core/datasets';
import type { WebContractClient } from '@ai-usage/web-contract';
import type { Page, Request } from '@playwright/test';

/**
 * The web API as a page asks it: one address for each operation, always a POST of JSON, and an answer in JSON. A spec
 * that answers a page itself, or reads what a page asked, does it with these. So does the server of the tests.
 */

/** An operation, as `quota/history`. */
export type ApiOperation = {
  [Namespace in keyof WebContractClient & string]: `${Namespace}/${keyof WebContractClient[Namespace] & string}`;
}[keyof WebContractClient & string];

export const API_PATH_PREFIX = '/api/v1/';

export const apiPath = (operation: ApiOperation): string => `${API_PATH_PREFIX}${operation}`;

/** What `page.route` takes an operation by. */
export const apiRoute = (operation: ApiOperation): string => `**${apiPath(operation)}`;

/** Marks a failure that a test wants. Every other answer from 400 on fails the test (`browser-test.ts`). */
export const EXPECTED_FAILURE = { 'x-ai-usage-expected-error': 'shell-route' } as const;

export interface ApiRefusal {
  readonly code: string;
  readonly data?: unknown;
  readonly message: string;
}

/** What `page.route` is given to answer with. */
export interface Fulfillment {
  readonly body: string;
  readonly contentType: 'application/json';
  readonly headers?: Record<string, string>;
  readonly status: number;
}

const at = (value: unknown, ...names: readonly string[]): unknown => {
  let found = value;
  for (const name of names) {
    found = isRecord(found) ? found[name] : undefined;
  }
  return found;
};

const REPOSITORY_DIRECTORY = path.resolve(import.meta.dirname, '../../..');
const DESCRIPTION: unknown = JSON.parse(
  readFileSync(path.join(REPOSITORY_DIRECTORY, 'packages/api-client/openapi.json'), 'utf8'),
);

const referenced = (value: unknown): unknown => {
  const reference = at(value, '$ref');
  return typeof reference === 'string' ? at(DESCRIPTION, ...reference.replace('#/', '').split('/')) : value;
};

/**
 * The status that an operation refuses with. The client of the API takes no refusal under a status, or with a code, that
 * the description does not have, and tells it as an answer that cannot be read.
 */
export const refusalStatus = (operation: ApiOperation, code: string): number => {
  const responses = at(DESCRIPTION, 'paths', apiPath(operation), 'post', 'responses');
  for (const [status, response] of isRecord(responses) ? Object.entries(responses) : []) {
    const refusals = at(
      referenced(response),
      'content',
      'application/json',
      'schema',
      'properties',
      'error',
      'discriminator',
      'mapping',
      code,
    );
    if (refusals !== undefined) {
      return Number(status);
    }
  }
  throw new Error(`The web API has no ${operation} that refuses with ${code}.`);
};

export const answered = (answer: unknown): Fulfillment => ({
  body: JSON.stringify(answer),
  contentType: 'application/json',
  status: 200,
});

/** A refusal in the form that the operation has for it. The test that gives it expects it. */
export const refused = (operation: ApiOperation, { code, data = {}, message }: ApiRefusal): Fulfillment => ({
  body: JSON.stringify({ error: { code, data, message } }),
  contentType: 'application/json',
  headers: EXPECTED_FAILURE,
  status: refusalStatus(operation, code),
});

/** What a page asked an operation. */
export const askedIn = (request: Pick<Request, 'postData'>): unknown => JSON.parse(request.postData() ?? '{}');

/** Refuses an operation until `release` is called. `holdFailures` keeps the next refusals back until what it gives is. */
export const refuseUntilReleased = async (page: Page, operation: ApiOperation, refusal: ApiRefusal) => {
  let failing = true;
  let failures = 0;
  let held: Promise<void> | null = null;
  await page.route(apiRoute(operation), async (route) => {
    if (!failing) {
      await route.fallback();
      return;
    }
    failures += 1;
    await held;
    await route.fulfill(refused(operation, refusal));
  });
  return {
    failures: () => failures,
    holdFailures: () => {
      const gate = Promise.withResolvers<void>();
      held = gate.promise;
      return () => {
        held = null;
        gate.resolve();
      };
    },
    release: () => {
      failing = false;
    },
  };
};
