import { describe, expect, test } from 'bun:test';
import { clientErrorMessage, routeErrorMessage } from './report-render-error';

describe('error route message', () => {
  test('shows the route’s own error message', () => {
    expect(routeErrorMessage(503, { message: 'The campaigns store is missing.' })).toBe(
      'The campaigns store is missing.',
    );
  });

  test('points to the server output when SvelteKit kept the cause back', () => {
    for (const error of [null, { message: '' }, { message: 'Internal Error' }]) {
      expect(routeErrorMessage(500, error)).toBe(
        'The server failed to build this page (HTTP 500); its output names the cause.',
      );
    }
  });

  test('names an unexpected browser exception, bounded', () => {
    expect(clientErrorMessage(new Error('Keyed each block has duplicate key'))).toBe(
      'This page failed in the browser: Keyed each block has duplicate key',
    );
    expect(clientErrorMessage(new Error('x'.repeat(1000))).length).toBeLessThan(400);
    expect(clientErrorMessage('  ')).toBe('This page failed in the browser: no message');
    expect(clientErrorMessage('thrown string')).toBe('This page failed in the browser: thrown string');
  });

  test('never throws, whatever was thrown', () => {
    const unreadable = 'This page failed in the browser: its message could not be read';
    const throwingToString = {
      toString: () => {
        throw new Error('toString refused');
      },
    };
    const numericMessage = Object.assign(new Error('replaced'), { message: 42 });
    const unconvertibleMessage = Object.assign(new Error('replaced'), { message: Object.create(null) });
    const throwingMessage = new Error('replaced');
    Object.defineProperty(throwingMessage, 'message', {
      get: () => {
        throw new Error('message getter refused');
      },
    });

    expect(clientErrorMessage(Object.create(null))).toBe(unreadable);
    expect(clientErrorMessage(throwingToString)).toBe(unreadable);
    expect(clientErrorMessage(unconvertibleMessage)).toBe(unreadable);
    expect(clientErrorMessage(throwingMessage)).toBe(unreadable);
    expect(clientErrorMessage(numericMessage)).toBe('This page failed in the browser: Error: 42');
  });
});
