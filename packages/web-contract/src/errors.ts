import { contractSchema } from '@ai-usage/report-core/schema-boundary';
import * as Schema from 'effect/Schema';
import { type InferOutput, optional, picklist, strictObject } from 'valibot';
import { PublicMessage, PublicReason, publicMessageSchema, publicReasonSchema } from './schema-conventions';

export const publicErrorFamilies = [
  'Conflict',
  'EngineUnavailable',
  'Forbidden',
  'ForbiddenDemo',
  'IncompatibleStore',
  'InvalidInput',
  'RevisionExpired',
  'SkillsConflict',
  'Unavailable',
] as const;

export type PublicErrorFamily = (typeof publicErrorFamilies)[number];

export const publicErrorSchema = strictObject({
  message: publicMessageSchema,
  reason: optional(publicReasonSchema),
  tag: picklist(publicErrorFamilies),
});

export type PublicError = InferOutput<typeof publicErrorSchema>;
export const publicErrorDataSchema = strictObject({
  reason: optional(publicReasonSchema),
});

/** A closed public error: one family, a bounded message and an optional stable reason (ADR 0106 twin). */
export const PublicError = Schema.Struct({
  message: PublicMessage,
  reason: Schema.optional(PublicReason),
  tag: Schema.Literals(publicErrorFamilies),
});

/** The data every shared public error family carries: at most a stable reason. */
export const PublicErrorData = Schema.Struct({
  reason: Schema.optional(PublicReason),
});

// oRPC reads error `data` through Standard Schema, so the families take the Effect schema as is.
const publicErrorDataContract = contractSchema(PublicErrorData);

export const publicErrorMap = {
  Conflict: { data: publicErrorDataContract },
  EngineUnavailable: { data: publicErrorDataContract },
  Forbidden: { data: publicErrorDataContract },
  ForbiddenDemo: { data: publicErrorDataContract },
  IncompatibleStore: { data: publicErrorDataContract },
  InvalidInput: { data: publicErrorDataContract },
  RevisionExpired: { data: publicErrorDataContract },
  SkillsConflict: { data: publicErrorDataContract },
  Unavailable: { data: publicErrorDataContract },
} as const satisfies Readonly<Record<PublicErrorFamily, { readonly data: typeof publicErrorDataContract }>>;

export const isPublicErrorFamily = (value: unknown): value is PublicErrorFamily =>
  typeof value === 'string' && (publicErrorFamilies as readonly string[]).includes(value);
