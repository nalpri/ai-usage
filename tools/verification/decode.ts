import { readFile } from 'node:fs/promises';
import { Schema } from 'effect';
import { errorCode, errorMessage, VerificationRefusal } from './refusal';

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

export const parseJsonText = (text: string, code: string, label: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new VerificationRefusal(code, `${label} is not JSON.`, { detail: errorMessage(error) });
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
    throw error;
  }
  return decodeRecord(schema, parseJsonText(text, code, label), code, label);
};
