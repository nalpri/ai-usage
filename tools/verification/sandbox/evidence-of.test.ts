import { describe, expect, test } from 'bun:test';
import { sha256 } from '../digest';
import { evidenceOfArguments, evidenceOfStream, evidenceOfText, evidenceOfValue } from './evidence-of';

/** What the runner takes of one call before it is no longer one. */
const CALL_ROOM = 64 * 1024;
const TWO_MORE = /^<2 more, sha256 [0-9a-f]{64}>$/;

const inParts = async function* (...parts: readonly Uint8Array[]) {
  for (const part of parts) {
    await Promise.resolve();
    yield part;
  }
};

describe('what a scripted tool tells of its input', () => {
  test('is all of it, with its length in bytes', async () => {
    expect(await evidenceOfText('déjà')).toEqual({ bytes: 6, sha256: sha256('déjà'), text: 'déjà' });
    expect(await evidenceOfText('')).toEqual({ bytes: 0, sha256: sha256(''), text: '' });
  });

  test('does not depend on the parts it came in, not even within a letter', async () => {
    const bytes = new TextEncoder().encode('déjà');
    expect(await evidenceOfStream(inParts(bytes.slice(0, 2), bytes.slice(2)))).toEqual(await evidenceOfText('déjà'));
  });

  test('tells two long ones apart that begin alike, and says that it shows the beginning only', async () => {
    const long = 'a'.repeat(100_000);
    const [one, other] = await Promise.all([evidenceOfText(`${long}1`), evidenceOfText(`${long}2`)]);
    expect(one).toMatchObject({ bytes: 100_001, sha256: sha256(`${long}1`) });
    expect(one).not.toHaveProperty('text');
    expect(one.start).toBe(other.start ?? '');
    expect(one.sha256).not.toBe(other.sha256);
  });

  test('keeps a long parameter and every argument within one call', async () => {
    const worst = '\u0007'.repeat(67_000);
    const call = {
      arguments: evidenceOfArguments(['exec', worst, 'last']),
      parameters: await evidenceOfValue({ worst }),
    };
    expect(call.arguments).toEqual(['exec', expect.stringMatching(TWO_MORE)]);
    expect(call.parameters).toMatchObject({ json: { sha256: sha256(JSON.stringify({ worst })) } });
    expect(JSON.stringify(call).length).toBeLessThan(CALL_ROOM);
    const many = Array.from({ length: 9 }, () => worst.slice(0, 1000));
    expect(JSON.stringify(evidenceOfArguments(many)).length).toBeLessThan(CALL_ROOM / 2 + 200);
    expect(await evidenceOfValue({ a: 1 })).toEqual({ a: 1 });
    expect(evidenceOfArguments(['a', '', 'b'])).toEqual(['a', '', 'b']);
  });
});
