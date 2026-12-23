import { readFile } from 'node:fs/promises';
import { Schema } from 'effect';
import { errorCode, errorMessage, VerificationRefusal } from './refusal';
import { wireFaultsOf } from './replay/wire';

/** Strict decoding: an unknown property is refused, so a newer or misspelled record is never half-read. */
export const decodeRecord = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
  code: string,
  label: string,
): S['Type'] => {
  try {
    return Schema.decodeUnknownSync(schema, { onExcessProperty: 'error' })(value);
  } catch (error) {
    throw new VerificationRefusal(code, `${label} is not a valid record.`, { detail: errorMessage(error) });
  }
};

/** The part that a schema names of a message somebody else defines. What more it says is left aside. */
export const decodePart = <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
  code: string,
  label: string,
): S['Type'] => {
  try {
    return Schema.decodeUnknownSync(schema)(value);
  } catch (error) {
    throw new VerificationRefusal(code, `${label} lacks something it is read for.`, { detail: errorMessage(error) });
  }
};

export const parseJsonText = (text: string, code: string, label: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new VerificationRefusal(code, `${label} is not JSON.`, { detail: errorMessage(error) });
  }
};

/** A record whose key is there twice reads as if it held the last one only, and its reviewer may have seen the first. */
const assertNoKeyTwice = (text: string, code: string, label: string): void => {
  const twice = wireFaultsOf(text).find(({ fault }) => fault === 'duplicate-key');
  if (twice !== undefined) {
    throw new VerificationRefusal(code, `${label} holds ${twice.path} twice.`);
  }
};

export const readRecordFile = async <S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  filePath: string,
  code: string,
  label: string,
): Promise<S['Type']> => {
  let text: string;
  try {
    text = await readFile(filePath, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') {
      throw new VerificationRefusal(code, `${label} is missing.`);
    }
    if (errorCode(error) === 'EISDIR') {
      throw new VerificationRefusal(code, `${label} is a directory.`);
    }
    throw error;
  }
  const value = parseJsonText(text, code, label);
  assertNoKeyTwice(text, code, label);
  return decodeRecord(schema, value, code, label);
};
