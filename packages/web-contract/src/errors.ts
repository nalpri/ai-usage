import { contractSchema } from '@ai-usage/report-core/schema-boundary';
import * as Schema from 'effect/Schema';
import { PublicMessage, PublicReason } from './schema-conventions';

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

/** A closed public error: one family, a bounded message and an optional stable reason (ADR 0106). */
export const PublicError = Schema.Struct({
  message: PublicMessage,
  reason: Schema.optional(PublicReason),
  tag: Schema.Literals(publicErrorFamilies),
});

export type PublicError = typeof PublicError.Type;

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
