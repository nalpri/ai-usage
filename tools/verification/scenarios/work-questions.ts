import type { JsonValue } from '../digest';
import type { ProcedureCall } from '../replay/action';
import type { Row } from './projections';

const EVERYTHING = { cursor: null, limit: 50, project: null, search: null, tab: 'open' } as const;

export const list = (input: Row = {}, answered: readonly string[] = []): ProcedureCall => ({
  ...(answered.length === 0 ? {} : { answered }),
  input: { ...EVERYTHING, ...input },
  procedure: 'workThreads.list',
});
export const detail = (threadId: string): ProcedureCall => ({ input: { threadId }, procedure: 'workThreads.detail' });

export const cursorOf = (value: JsonValue): string => Buffer.from(JSON.stringify(value)).toString('base64url');
