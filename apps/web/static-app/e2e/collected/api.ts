import { isRecord } from '@ai-usage/report-core/datasets';
import type { APIRequestContext, APIResponse } from '@playwright/test';

/** What the pages ask the web server, as a test sees it: a path for each operation, and JSON both ways. */

const API_PREFIX = '/api/v1/';
export const ALL_OPERATIONS = `**${API_PREFIX}**`;
/** An answer with this header is a failure that the test made itself. */
export const MADE_FAILURE = 'x-ai-usage-e2e-failure';

export const pathOf = (operation: string): string => `${API_PREFIX}${operation}`;

export const isOperation = (pathname: string): boolean => pathname.startsWith(API_PREFIX);

/** The operation of a path of the API, or null for any other path. */
export const operationOf = (pathname: string): string | null =>
  isOperation(pathname) ? pathname.slice(API_PREFIX.length) : null;

/** Asks the server as a page of the application does, which alone may also change something. */
export const ask = async (request: APIRequestContext, operation: string, input: unknown): Promise<APIResponse> =>
  await request.post(pathOf(operation), { data: input, headers: { 'sec-fetch-site': 'same-origin' } });

/** What the server answers to a question that it could not answer. */
export const failedAnswer = (
  status: number,
  error: { readonly code: string; readonly data?: unknown; readonly message: string },
) => ({
  body: JSON.stringify({ error: { data: {}, ...error } }),
  contentType: 'application/json',
  headers: { [MADE_FAILURE]: 'true' },
  status,
});

/** Each text that a member of this name has, wherever it is in the answer. */
export const textsOf = (body: string, name: string): string[] => {
  const texts: string[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
    } else if (isRecord(value)) {
      for (const [key, member] of Object.entries(value)) {
        if (key === name && typeof member === 'string') {
          texts.push(member);
        }
        visit(member);
      }
    }
  };
  visit(JSON.parse(body));
  return texts;
};
