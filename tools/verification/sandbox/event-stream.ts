const LINE_END = /\r\n|\n|\r/;
const DATA = 'data:';

/**
 * Reads a stream of server-sent events as the standard has it, whatever its line ends and however it is cut into
 * chunks. Each call takes the next chunk and answers with the data of every event that it completes.
 */
export const eventReader = (): ((chunk: string) => string[]) => {
  let pending = '';
  let data: string[] = [];
  /** The line is over, but its end may have a second half in the next chunk. */
  let isAfterReturn = false;
  return (chunk) => {
    pending += isAfterReturn && chunk.startsWith('\n') ? chunk.slice(1) : chunk;
    isAfterReturn = chunk === '' ? isAfterReturn : chunk.endsWith('\r');
    const lines = pending.split(LINE_END);
    pending = lines.pop() ?? '';
    const complete: string[] = [];
    for (const line of lines) {
      if (line === '' && data.length > 0) {
        complete.push(data.join('\n'));
        data = [];
      } else if (line.startsWith(DATA)) {
        const value = line.slice(DATA.length);
        data.push(value.startsWith(' ') ? value.slice(1) : value);
      }
    }
    return complete;
  };
};
