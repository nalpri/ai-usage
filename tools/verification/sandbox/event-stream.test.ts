import { describe, expect, test } from 'bun:test';
import { eventReader } from './event-stream';

const readAll = (...chunks: readonly string[]): string[] => {
  const read = eventReader();
  return chunks.flatMap(read);
};

describe('a stream of events', () => {
  test('is read with any line end, and with or without the space', () => {
    expect(readAll('id: 1\ndata: {"a":1}\n\n')).toEqual(['{"a":1}']);
    expect(readAll('data:{"a":1}\r\n\r\n')).toEqual(['{"a":1}']);
    expect(readAll('data: {"a":1}\r\rdata: 2\n\n')).toEqual(['{"a":1}', '2']);
  });

  test('is read across chunks', () => {
    expect(readAll('data: {"a"', ':1}\r', '\n\r\n', 'data: 2\n', '\n')).toEqual(['{"a":1}', '2']);
    expect(readAll('data: 1\r\n\r', '', '\ndata: 2\r\r')).toEqual(['1', '2']);
  });

  test('joins the lines of one event and passes over comments', () => {
    expect(readAll(': heartbeat\n\ndata: {\ndata: }\n\n')).toEqual(['{\n}']);
  });

  test('tells no event that was cut off', () => {
    expect(readAll('data: 1\n')).toEqual([]);
  });
});
