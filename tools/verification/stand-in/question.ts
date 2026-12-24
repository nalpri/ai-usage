/**
 * The input of a candidate in the envelope of the reference, for the stand-in. The input comes with the space that makes
 * it as long as the question of the reference, and the envelope takes that space up again, so that a limit of the
 * reference is met by the same byte. A text that is no JSON is none in an envelope either, and stays as it is.
 */
export const envelopeOf = (text: string): string => {
  try {
    JSON.parse(text);
  } catch {
    return text;
  }
  const envelope = `{"json":${text.trim()}}`;
  return envelope + ' '.repeat(Math.max(0, Buffer.byteLength(text) - Buffer.byteLength(envelope)));
};
