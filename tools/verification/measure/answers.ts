import { Schema } from 'effect';
import { decodeRecord, parseJsonText } from '../decode';
import type { Counters } from './reading';

const Line = Schema.Struct({ askedAtMs: Schema.Number, tookMs: Schema.Number });

/** One question of a client that asks all the time, and how long it waited. */
export interface Answer {
  readonly atMs: number;
  readonly server: 'engine' | 'web';
  readonly tookMs: number;
}

export const medianOf = (values: readonly number[]): number => {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? 0;
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? 0) + upper) / 2;
};

/** Reads what `probe-latency.ts` printed. */
export const readAnswers = (server: Answer['server'], output: string): Answer[] =>
  output
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const value = parseJsonText(line, 'measure.invalid-answer', 'An answer');
      const { askedAtMs, tookMs } = decodeRecord(Line, value, 'measure.invalid-answer', 'An answer');
      return { atMs: askedAtMs, server, tookMs };
    });

const roundedMs = (value: number): number => Math.round(value * 10) / 10;

/** A server that answers late was busy all that time, so the longest wait is its longest work without a pause. */
export const summarizeAnswers = (answers: readonly Answer[]): Counters => {
  const ofServer = (server: Answer['server']): number[] =>
    answers.filter((answer) => answer.server === server).map(({ tookMs }) => tookMs);
  const engine = ofServer('engine');
  const web = ofServer('web');
  return {
    ...(engine.length === 0
      ? {}
      : {
          engineAnswerMaxMs: roundedMs(Math.max(...engine)),
          engineAnswerMedianMs: roundedMs(medianOf(engine)),
          engineAnswers: engine.length,
        }),
    ...(web.length === 0
      ? {}
      : {
          pageAnswerMaxMs: roundedMs(Math.max(...web)),
          pageAnswerMedianMs: roundedMs(medianOf(web)),
          pageAnswers: web.length,
        }),
  };
};
