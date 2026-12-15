import type { BoundedLineEmitter, LocalHistoryLinesRead } from '../local-history';

export const READ_CHUNK_BYTES = 64 * 1024;

/** Decode streaming bytes strictly, including the final UTF-8 suffix. Keep the original byte count even when the decoder drops a BOM. */
export const createHistoryLineDecoder = (emitter: BoundedLineEmitter) => {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  return {
    push: (chunk: Uint8Array) => emitter.push(decoder.decode(chunk, { stream: true })),
    finish: (bytes: number): LocalHistoryLinesRead => {
      emitter.push(decoder.decode());
      emitter.finish();
      return {
        bytes,
        carriageReturns: emitter.carriageReturns,
        lines: emitter.lines,
        oversizedLines: emitter.oversizedLines,
      };
    },
  };
};
