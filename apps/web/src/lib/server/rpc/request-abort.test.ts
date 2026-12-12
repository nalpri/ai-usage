import { describe, expect, test } from 'bun:test';
import { isRequestAbort } from './request-abort';

const abortedSignal = (): AbortSignal => {
  const controller = new AbortController();
  controller.abort();
  return controller.signal;
};

describe('isRequestAbort', () => {
  test('an aborted request signal is an abort, whatever the error', () => {
    expect(isRequestAbort(new Error('engine unavailable'), abortedSignal())).toBe(true);
  });

  test('a DOMException named AbortError is an abort without a signal', () => {
    expect(isRequestAbort(new DOMException('aborted', 'AbortError'), undefined)).toBe(true);
  });

  test('another error under a signal that is not aborted is not an abort', () => {
    expect(isRequestAbort(new Error('engine unavailable'), new AbortController().signal)).toBe(false);
  });

  test('a plain Error named AbortError is not an abort', () => {
    const error = Object.assign(new Error('aborted'), { name: 'AbortError' });
    expect(isRequestAbort(error, undefined)).toBe(false);
  });
});
