import type { Page, Request } from '@playwright/test';
import { operationOf } from './api';

/** What a page asks the web server, and which part of it asks. */

const OWNER_HEADER = 'x-ai-usage-request-owner';

interface Asked {
  readonly operation: string;
  readonly owner?: string;
}

interface Counts {
  readonly operations: Readonly<Record<string, number>>;
  readonly owners: Readonly<Record<string, number>>;
  readonly total: number;
}

export interface RequestTrace {
  /** Names this moment, so that what follows can be counted alone. */
  readonly checkpoint: (name: string) => void;
  readonly counts: (since?: string) => Counts;
  readonly dispose: () => void;
  readonly records: (since?: string) => readonly Asked[];
}

const countsOf = (values: readonly string[]): Readonly<Record<string, number>> => {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return Object.fromEntries([...counts].sort(([left], [right]) => left.localeCompare(right)));
};

export const traceRequests = (page: Page): RequestTrace => {
  const asked: Asked[] = [];
  const checkpoints = new Map<string, number>();
  const observe = (request: Request): void => {
    const operation = operationOf(new URL(request.url()).pathname);
    if (operation === null) {
      return;
    }
    const owner = request.headers()[OWNER_HEADER];
    asked.push({ operation, ...(owner === undefined ? {} : { owner }) });
  };
  const records = (since?: string): readonly Asked[] => {
    const start = since === undefined ? 0 : checkpoints.get(since);
    if (start === undefined) {
      throw new Error(`There is no checkpoint ${since}.`);
    }
    return asked.slice(start);
  };
  page.on('request', observe);
  return {
    checkpoint: (name) => {
      if (checkpoints.has(name)) {
        throw new Error(`There is a checkpoint ${name} already.`);
      }
      checkpoints.set(name, asked.length);
    },
    counts: (since) => {
      const requests = records(since);
      return {
        operations: countsOf(requests.map(({ operation }) => operation)),
        owners: countsOf(requests.map(({ owner }) => owner ?? 'unowned')),
        total: requests.length,
      };
    },
    dispose: () => page.off('request', observe),
    records,
  };
};

/** Keeps whatever the server answers to the questions of a page from now on. An answer that never came is none. */
export const keepAnswers = (page: Page): { readonly all: () => Promise<readonly string[]> } => {
  const answers: Promise<string>[] = [];
  page.on('response', (response) => {
    if (operationOf(new URL(response.url()).pathname) !== null) {
      answers.push(response.text().catch(() => ''));
    }
  });
  return { all: async () => await Promise.all(answers) };
};
