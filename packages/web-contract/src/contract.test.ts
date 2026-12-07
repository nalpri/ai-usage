import { expect, test } from 'bun:test';
import { EmptyObject } from '@ai-usage/report-core/schema-boundary';
import * as Schema from 'effect/Schema';
import { webContract } from './contract';
import { delegationContract } from './delegation';
import { reportContract } from './report';
import { sessionContract } from './session';
import { skillsContract } from './skills';
import { syncContract } from './sync';
import { workContract } from './work';
import { workAttemptsContract } from './work-attempts';
import { workRoutingContract } from './work-routing';
import { workThreadsContract } from './work-threads';

test('composes every RPC leaf under one root contract', () => {
  expect(webContract).toEqual({
    ...reportContract,
    delegation: delegationContract,
    session: sessionContract,
    skills: skillsContract,
    sync: syncContract,
    work: workContract,
    workAttempts: workAttemptsContract,
    workRouting: workRoutingContract,
    workThreads: workThreadsContract,
  });
});

test('wraps contract schemas without writing onto shared Effect primitives or the report-core empty object', () => {
  // `contractSchema` writes `~standard` onto its argument; a shared schema must never receive it.
  expect(webContract).toBeDefined();
  for (const shared of [Schema.Boolean, Schema.String, Schema.Number, EmptyObject]) {
    expect(Object.hasOwn(shared, '~standard')).toBe(false);
  }
});
