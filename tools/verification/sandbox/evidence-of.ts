/** How a scripted tool tells what it was given: whole where that is short, and otherwise by its length and its digest. */
import { createHash } from 'node:crypto';

/** Of a text and of all arguments together, as JSON spells them. Both and what is around them fit in one call. */
const TEXT_ROOM = 16 * 1024;
const ARGUMENTS_ROOM = 32 * 1024;
/** What JSON needs for one character at most, as in `\u0007`. */
const LONGEST_SPELLING = 6;

export interface TextEvidence {
  readonly bytes: number;
  /** Of every byte, those that are not shown included. */
  readonly sha256: string;
  /** How it begins, where it is too long to be told. */
  readonly start?: string;
  readonly text?: string;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const spelledLength = (value: unknown): number => JSON.stringify(value).length;

/** What comes over a stream, to its end. No more of it is held than is told. */
export const evidenceOfStream = async (stream: AsyncIterable<Uint8Array>): Promise<TextEvidence> => {
  const hash = createHash('sha256');
  const kept: Uint8Array[] = [];
  let [bytes, room] = [0, TEXT_ROOM];
  for await (const chunk of stream) {
    hash.update(chunk);
    bytes += chunk.byteLength;
    if (room > 0) {
      // A copy: a part of the chunk would hold all of it.
      kept.push(chunk.slice(0, room));
      room -= Math.min(room, chunk.byteLength);
    }
  }
  const whole = Buffer.concat(kept);
  const text = new TextDecoder().decode(whole);
  const summary = { bytes, sha256: hash.digest('hex') };
  return bytes === whole.byteLength && spelledLength(text) <= TEXT_ROOM
    ? { ...summary, text }
    : { ...summary, start: text.slice(0, TEXT_ROOM / LONGEST_SPELLING) };
};

export const evidenceOfText = (text: string): Promise<TextEvidence> =>
  evidenceOfStream(new Blob([text]).stream() as unknown as AsyncIterable<Uint8Array>);

/** The value itself, or what is told of the JSON that spells it. */
export const evidenceOfValue = async (value: unknown): Promise<unknown> =>
  spelledLength(value) <= TEXT_ROOM ? value : { json: await evidenceOfText(JSON.stringify(value)) };

/** The arguments as they were given, as far as there is room. The rest is counted and digested, never dropped. */
export const evidenceOfArguments = (given: readonly string[]): string[] => {
  let room = ARGUMENTS_ROOM;
  const cut = given.findIndex((argument) => {
    room -= spelledLength(argument) + 1;
    return room < 0;
  });
  return cut < 0
    ? [...given]
    : [...given.slice(0, cut), `<${given.length - cut} more, sha256 ${sha256(JSON.stringify(given.slice(cut)))}>`];
};
