import { describe, expect, test } from 'bun:test';
import { parseCodexWorkObservation } from './codex-work-observation';

const question = { id: null, text: 'Keep going?', textTruncated: false, answeredAt: null };
// A question list with a hole between two questions, as an object literal can hold one.
const questionsWithHole: unknown[] = [question];
questionsWithHole[2] = question;
const stored = {
  format: 'codex-work-v1',
  sourceSessionId: 'session-1',
  originator: '  Codex Desktop  ',
  source: null,
  threadSource: null,
  forkedFromId: null,
  lastEventAt: '2026-10-22T12:10:00+02:00',
  latestUserMessageAt: '2026-10-22T10:09:00Z',
  requests: [
    {
      callId: 'call-1',
      tool: 'request_user_input_async',
      askedAt: '2026-10-22T10:01:00Z',
      acknowledgedAt: null,
      rejectedAt: null,
      questions: questionsWithHole,
    },
  ],
  omittedRequests: 0,
  rejectedRecords: 0,
};

describe('parseCodexWorkObservation', () => {
  test('returns a new value with normalized instants, texts as stored and the holes of a question list dropped', () => {
    const parsed: unknown = parseCodexWorkObservation(stored);
    expect(parsed).toStrictEqual({
      format: 'codex-work-v1',
      sourceSessionId: 'session-1',
      originator: '  Codex Desktop  ',
      source: null,
      threadSource: null,
      forkedFromId: null,
      lastEventAt: '2026-10-22T10:10:00.000Z',
      latestUserMessageAt: '2026-10-22T10:09:00.000Z',
      requests: [
        {
          callId: 'call-1',
          tool: 'request_user_input_async',
          askedAt: '2026-10-22T10:01:00.000Z',
          acknowledgedAt: null,
          rejectedAt: null,
          questions: [question, question],
        },
      ],
      omittedRequests: 0,
      rejectedRecords: 0,
    });
  });

  test('refuses an unknown key at every level', () => {
    const [request] = stored.requests;
    expect(parseCodexWorkObservation({ ...stored, extra: 1 })).toBeNull();
    expect(parseCodexWorkObservation({ ...stored, requests: [{ ...request, extra: 1 }] })).toBeNull();
    expect(
      parseCodexWorkObservation({ ...stored, requests: [{ ...request, questions: [{ ...question, extra: 1 }] }] }),
    ).toBeNull();
  });
});
