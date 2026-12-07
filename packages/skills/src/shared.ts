import * as Schema from 'effect/Schema';
import { decodeOrThrow, required } from './validation';

export const skillNamePattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const skillTargetIdPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export const skillTokenDiagnosticCodes = [
  'SkillMarkdownTokenHigh',
  'SkillMarkdownTokenWarning',
  'SkillReferenceTokenHigh',
  'SkillReferenceTokenWarning',
  'SkillTotalTokenHigh',
  'SkillTotalTokenWarning',
] as const;

export type SkillTokenDiagnosticCode = (typeof skillTokenDiagnosticCodes)[number];

const skillNameMessage = 'skill name must be lowercase kebab-case';
const targetIdMessage = 'target id must be lowercase kebab-case';

/** A skill name: lowercase kebab-case. Every failure, a missing field included, gets one message. */
export const SkillNameSchema = required(Schema.String, skillNameMessage).check(
  Schema.isPattern(skillNamePattern, { message: skillNameMessage }),
);

/** A target or connector id: lowercase kebab-case. Every failure gets one message. */
export const TargetIdSchema = required(Schema.String, targetIdMessage).check(
  Schema.isPattern(skillTargetIdPattern, { message: targetIdMessage }),
);

export const parseSkillName: (value: unknown) => string = decodeOrThrow(SkillNameSchema, 'skill name');

export const parseTargetId: (value: unknown) => string = decodeOrThrow(TargetIdSchema, 'target id');
