import {
  boundaryFailureMessage,
  contractSchema,
  decodeOwned,
  EmptyObject,
  handParser,
} from '@ai-usage/report-core/schema-boundary';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { custom, maxLength, minLength, pipe, regex, strictObject, string } from 'valibot';

const MAX_PUBLIC_MESSAGE_CHARACTERS = 512;
const MAX_PUBLIC_REASON_CHARACTERS = 128;
const SAFE_PUBLIC_REASON_PATTERN = /^[a-z][a-z0-9-]*$/u;

export type JsonWireValue =
  | boolean
  | null
  | number
  | string
  | readonly JsonWireValue[]
  | { readonly [key: string]: JsonWireValue };

const isPlainRecord = (value: object): value is Record<string, unknown> => {
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: legacy, plan 127
const isJsonWireValueInternal = (value: unknown, ancestors: ReadonlySet<object>): value is JsonWireValue => {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (typeof value !== 'object' || ancestors.has(value)) {
    return false;
  }

  const nextAncestors = new Set(ancestors).add(value);
  if (Array.isArray(value)) {
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== 'string') || keys.length !== value.length + 1) {
      return false;
    }
    for (const index of value.keys()) {
      const descriptor = Object.getOwnPropertyDescriptor(value, index);
      if (!(descriptor?.enumerable && 'value' in descriptor)) {
        return false;
      }
      if (!isJsonWireValueInternal(descriptor.value, nextAncestors)) {
        return false;
      }
    }
    return true;
  }
  if (!isPlainRecord(value)) {
    return false;
  }

  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') {
      return false;
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!(descriptor?.enumerable && 'value' in descriptor)) {
      return false;
    }
    if (!isJsonWireValueInternal(descriptor.value, nextAncestors)) {
      return false;
    }
  }
  return true;
};

export const isJsonWireValue = (value: unknown): value is JsonWireValue => isJsonWireValueInternal(value, new Set());

export const jsonWireValueSchema = custom<JsonWireValue>(
  isJsonWireValue,
  'Expected a finite, acyclic JSON value without files, streams, dates, class instances, or accessors.',
);

export const emptyInputSchema = strictObject({});

export const publicMessageSchema = pipe(
  string(),
  minLength(1, 'Public error messages must not be empty.'),
  maxLength(MAX_PUBLIC_MESSAGE_CHARACTERS, 'Public error messages exceed the character limit.'),
);

export const publicReasonSchema = pipe(
  string(),
  minLength(1, 'Public error reasons must not be empty.'),
  maxLength(MAX_PUBLIC_REASON_CHARACTERS, 'Public error reasons exceed the character limit.'),
  regex(SAFE_PUBLIC_REASON_PATTERN, 'Public error reasons must be stable lowercase tokens.'),
);

// Effect Schema twins (ADR 0106). The valibot schemas above stay until every family is converted
// (plan 148 packet B5); nested sub-schemas are raw, only exported contract schemas go through
// `contractSchema`.

const JSON_WIRE_VALUE_MESSAGE =
  'Expected a finite, acyclic JSON value without files, streams, dates, class instances, or accessors.';

/** A finite, acyclic JSON value: the custom check, wrapped as a schema. */
export const JsonWireValue = Schema.declare(isJsonWireValue, { message: JSON_WIRE_VALUE_MESSAGE });

/**
 * The input of a procedure that takes none: `{}` and nothing else. A copy of `EmptyObject`, so the
 * one `contractSchema` call writes its Standard Schema interface onto this constant only.
 */
export const EmptyInput = contractSchema(EmptyObject.annotate({}));

/**
 * A contract schema over a hand parser not converted yet (plan 148 decision 9): the parser's output on
 * success, one issue carrying `message` on a throw. Each call wraps a new schema exactly once.
 */
export const handParserContract = <Output>(parser: (input: unknown) => Output, message: string) =>
  contractSchema(handParser(parser, message));

/**
 * The throwing parser of a contract schema (the exported `parse*` helpers): decodes with the owned format
 * and throws an `Error` naming `label` and the first faulty path, never the refused value.
 */
export const ownedParser = <S extends Schema.ConstraintDecoder<unknown>>(schema: S, label: string) => {
  const decode = decodeOwned(schema);
  return (value: unknown): S['Type'] => {
    const decoded = decode(value);
    if (Result.isFailure(decoded)) {
      throw new Error(boundaryFailureMessage(label, decoded.failure));
    }
    return decoded.success;
  };
};

/**
 * Checks that a value is plain finite JSON before `schema` reads any of its properties. The encoded side
 * keeps the inner schema's type, so a procedure still returns its own result type.
 */
export const jsonWire = <S extends Schema.Top>(schema: S) =>
  Schema.declare((input: unknown): input is S['Encoded'] => isJsonWireValue(input), {
    message: JSON_WIRE_VALUE_MESSAGE,
  }).pipe(Schema.decodeTo(schema));

const jsonEncoder = new TextEncoder();

/** A refinement: the value, serialized as JSON, fits within `maximum` UTF-8 bytes. */
export const jsonWithinBytes = <T>(maximum: number, message: string) =>
  Schema.makeFilter<T>((value) => jsonEncoder.encode(JSON.stringify(value)).byteLength <= maximum, { message });

/** A string of `minimum` to `maximum` UTF-16 code units (valibot `minLength` and `maxLength` count the same). */
export const boundedText = (minimum: number, maximum: number) =>
  Schema.String.check(Schema.isMinLength(minimum), Schema.isMaxLength(maximum));

/** An array of at most `maximum` items. */
export const boundedArray = <S extends Schema.Top>(item: S, maximum: number) =>
  Schema.Array(item).check(Schema.isMaxLength(maximum));

/** A non-negative safe integer: `isInt` accepts only `Number.isSafeInteger` values. */
export const NonNegativeSafeInteger = Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0));

export const PublicMessage = Schema.String.check(
  Schema.isMinLength(1, { message: 'Public error messages must not be empty.' }),
  Schema.isMaxLength(MAX_PUBLIC_MESSAGE_CHARACTERS, { message: 'Public error messages exceed the character limit.' }),
);

export const PublicReason = Schema.String.check(
  Schema.isMinLength(1, { message: 'Public error reasons must not be empty.' }),
  Schema.isMaxLength(MAX_PUBLIC_REASON_CHARACTERS, { message: 'Public error reasons exceed the character limit.' }),
  Schema.isPattern(SAFE_PUBLIC_REASON_PATTERN, { message: 'Public error reasons must be stable lowercase tokens.' }),
);
