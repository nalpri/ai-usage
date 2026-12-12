/**
 * Store-level characterization of the stored provider quota, executor observation and served local context
 * guards (plan 148, packet E2), recorded on 1ebce183 before their conversion to Effect Schema. The cases are in
 * `quota-executor-context-stored-guards.test-fixture.ts`: rows written by the store, then rewritten, then read
 * back through `queryProviderQuotaObservations`, `queryLatestProviderQuotaObservations`,
 * `queryLatestExecutorObservations`, `queryExecutorObservationHistory` and the served local context reads, and
 * captures given to the served publication. The table must pass unchanged after the conversion.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { storedGuardOutcomes } from './quota-executor-context-stored-guards.test-fixture';

let root = '';

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'usage-store-quota-executor-context-'));
});

afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

/** Dozens of stores are created and read; a loaded runner needs more than the default 5 s. */
const STORE_TABLE_TIMEOUT_MS = 120_000;

// recorded on 1ebce183, 2026-12-11
const STORED_GUARD_OUTCOMES: Readonly<Record<string, string>> = {
  'quota history | unchanged': 'read e44e255f5d9916f832aded9c',
  'quota latest | unchanged': 'read e44e255f5d9916f832aded9c',
  'quota history | unscoped': 'read a4bacf5e3492e95570021c73',
  'quota latest | unscoped': 'read a4bacf5e3492e95570021c73',
  'quota history | empty account scope': 'read 7cc29bdadbdeef931e5fd1ba',
  'quota latest | empty account scope': 'read 7cc29bdadbdeef931e5fd1ba',
  'quota history | blank account scope': 'read f3af5defbfc5b8f7c26d0e11',
  'quota latest | blank account scope': 'read f3af5defbfc5b8f7c26d0e11',
  'quota history | no machine label': 'read b07b72df345e9aae95cfddde',
  'quota latest | no machine label': 'read b07b72df345e9aae95cfddde',
  'quota history | empty machine label': 'read 9c429440a2521574c5513f77',
  'quota latest | empty machine label': 'read 9c429440a2521574c5513f77',
  'quota history | no plan': 'read 622570d0b6ab8f1be5fb9123',
  'quota latest | no plan': 'read 622570d0b6ab8f1be5fb9123',
  'quota history | blank provider label': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | blank provider label': 'read 3b484d2003090b2d5e7b3353',
  'quota history | padded provider label': 'read 9a46969e482052c403413910',
  'quota latest | padded provider label': 'read 9a46969e482052c403413910',
  'quota history | empty provider label': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | empty provider label': 'read 3b484d2003090b2d5e7b3353',
  'quota history | blank source key': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | blank source key': 'read 3b484d2003090b2d5e7b3353',
  'quota history | unknown source mode': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | unknown source mode': 'read 3b484d2003090b2d5e7b3353',
  'quota history | unknown source confidence': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | unknown source confidence': 'read 3b484d2003090b2d5e7b3353',
  'quota history | state ok': 'read 8a5ec00f087bcaf11f5cc50d',
  'quota latest | state ok': 'read 8a5ec00f087bcaf11f5cc50d',
  'quota history | state partial': 'read 296c4890fed38a74c5464269',
  'quota latest | state partial': 'read 296c4890fed38a74c5464269',
  'quota history | state auth-required': 'read 539d974e3b1ce4370016ac9e',
  'quota latest | state auth-required': 'read 539d974e3b1ce4370016ac9e',
  'quota history | state unsupported': 'read 3370dd1b7cd543137fe690f4',
  'quota latest | state unsupported': 'read 3370dd1b7cd543137fe690f4',
  'quota history | state stale': 'read 84100fc284b58493fd84e0c0',
  'quota latest | state stale': 'read 84100fc284b58493fd84e0c0',
  'quota history | state error': 'read dc672bba253de6f087f55c8e',
  'quota latest | state error': 'read dc672bba253de6f087f55c8e',
  'quota history | state unknown': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | state unknown': 'read 3b484d2003090b2d5e7b3353',
  'quota history | canonical provider time': 'read 38d6425d673e4680c9ddadf6',
  'quota latest | canonical provider time': 'read 38d6425d673e4680c9ddadf6',
  'quota history | non-canonical provider time': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | non-canonical provider time': 'read 3b484d2003090b2d5e7b3353',
  'quota history | unreadable provider time': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | unreadable provider time': 'read 3b484d2003090b2d5e7b3353',
  'quota history | non-canonical first observation': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | non-canonical first observation': 'read 3b484d2003090b2d5e7b3353',
  'quota history | blank window id': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | blank window id': 'read 3b484d2003090b2d5e7b3353',
  'quota history | padded window id': 'read d01e9b4a816da77c985a4c85',
  'quota latest | padded window id': 'read d01e9b4a816da77c985a4c85',
  'quota history | window id with a lone surrogate': 'read 5107b3c138965d23f577f1da',
  'quota latest | window id with a lone surrogate': 'read 5107b3c138965d23f577f1da',
  'quota history | blank window label': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | blank window label': 'read 3b484d2003090b2d5e7b3353',
  'quota history | blank window group': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | blank window group': 'read 3b484d2003090b2d5e7b3353',
  'quota history | unknown window scope': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | unknown window scope': 'read 3b484d2003090b2d5e7b3353',
  'quota history | window used at 100': 'read 2053d91bdb230e2c93bf373c',
  'quota latest | window used at 100': 'read 2053d91bdb230e2c93bf373c',
  'quota history | window used over 100': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | window used over 100': 'read 3b484d2003090b2d5e7b3353',
  'quota history | window remaining below 0': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | window remaining below 0': 'read 3b484d2003090b2d5e7b3353',
  'quota history | window limit 0': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | window limit 0': 'read 3b484d2003090b2d5e7b3353',
  'quota history | window limit negative': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | window limit negative': 'read 3b484d2003090b2d5e7b3353',
  'quota history | window limit as text': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | window limit as text': 'read 3b484d2003090b2d5e7b3353',
  'quota history | window reset non-canonical': 'read 335631d7a0e22788829ec198',
  'quota latest | window reset non-canonical': 'read 335631d7a0e22788829ec198',
  'quota history | window reset unreadable': 'read 3b484d2003090b2d5e7b3353',
  'quota latest | window reset unreadable': 'read 3b484d2003090b2d5e7b3353',
  'quota history | window blocked as 2': 'read 9d576e5a8a94b8f5d33dc16a',
  'quota latest | window blocked as 2': 'read 9d576e5a8a94b8f5d33dc16a',
  'executor latest | unchanged': 'read f7486dcb978f50b13146084f',
  'executor history | unchanged': 'read f7486dcb978f50b13146084f',
  'executor latest | claude-code harness': 'read 93ee71a43ecc6b54016fb195',
  'executor history | claude-code harness': 'read 93ee71a43ecc6b54016fb195',
  'executor latest | unknown harness': 'read 3b484d2003090b2d5e7b3353',
  'executor history | unknown harness': 'read 3b484d2003090b2d5e7b3353',
  'executor latest | auth state logged-in': 'read 741cf56c6a845b852c9fc963',
  'executor history | auth state logged-in': 'read 741cf56c6a845b852c9fc963',
  'executor latest | auth state logged-out': 'read 5a7101f30a90cba5feecf6a5',
  'executor history | auth state logged-out': 'read 5a7101f30a90cba5feecf6a5',
  'executor latest | auth state unknown': 'read 0ded0e019562eeee5db48e60',
  'executor history | auth state unknown': 'read 0ded0e019562eeee5db48e60',
  'executor latest | auth state expired': 'read 3b484d2003090b2d5e7b3353',
  'executor history | auth state expired': 'read 3b484d2003090b2d5e7b3353',
  'executor latest | outcome observed': 'read d8b4a734613e93d05270ec30',
  'executor history | outcome observed': 'read d8b4a734613e93d05270ec30',
  'executor latest | outcome unavailable': 'read 251260b2d8fb0fd806eae94a',
  'executor history | outcome unavailable': 'read 251260b2d8fb0fd806eae94a',
  'executor latest | outcome timeout': 'read 21dcae250a011fc62dcfd59f',
  'executor history | outcome timeout': 'read 21dcae250a011fc62dcfd59f',
  'executor latest | outcome invalid': 'read 25b95d14453edec3b4738499',
  'executor history | outcome invalid': 'read 25b95d14453edec3b4738499',
  'executor latest | outcome crashed': 'read 3b484d2003090b2d5e7b3353',
  'executor history | outcome crashed': 'read 3b484d2003090b2d5e7b3353',
  'executor latest | no auth method': 'read ccab02af9bef43dd4c6aa4ca',
  'executor history | no auth method': 'read ccab02af9bef43dd4c6aa4ca',
  'executor latest | blank auth method': 'read 3b484d2003090b2d5e7b3353',
  'executor history | blank auth method': 'read 3b484d2003090b2d5e7b3353',
  'executor latest | auth method at its bound': 'read 22e371bc206c75d897f29998',
  'executor history | auth method at its bound': 'read 22e371bc206c75d897f29998',
  'executor latest | auth method over its bound': 'read 3b484d2003090b2d5e7b3353',
  'executor history | auth method over its bound': 'read 3b484d2003090b2d5e7b3353',
  'executor latest | no fingerprint': 'read 11bcb9a09c014fa8956b6cf5',
  'executor history | no fingerprint': 'read 11bcb9a09c014fa8956b6cf5',
  'executor latest | uppercase fingerprint': 'read 3b484d2003090b2d5e7b3353',
  'executor history | uppercase fingerprint': 'read 3b484d2003090b2d5e7b3353',
  'executor latest | short fingerprint': 'read 3b484d2003090b2d5e7b3353',
  'executor history | short fingerprint': 'read 3b484d2003090b2d5e7b3353',
  'executor latest | no binary path': 'read 8d398f88eda8b029630168c6',
  'executor history | no binary path': 'read 8d398f88eda8b029630168c6',
  'executor latest | blank binary path': 'read 3b484d2003090b2d5e7b3353',
  'executor history | blank binary path': 'read 3b484d2003090b2d5e7b3353',
  'executor latest | binary path with a control character': 'read 3b484d2003090b2d5e7b3353',
  'executor history | binary path with a control character': 'read 3b484d2003090b2d5e7b3353',
  'executor latest | no version': 'read 76518102008ffd5da69f0b48',
  'executor history | no version': 'read 76518102008ffd5da69f0b48',
  'executor latest | version over its bound': 'read 3b484d2003090b2d5e7b3353',
  'executor history | version over its bound': 'read 3b484d2003090b2d5e7b3353',
  'executor latest | blank evidence': 'read 3b484d2003090b2d5e7b3353',
  'executor history | blank evidence': 'read 3b484d2003090b2d5e7b3353',
  'executor latest | evidence at its bound': 'read 0368d5a8c0992e836ddf6e96',
  'executor history | evidence at its bound': 'read 0368d5a8c0992e836ddf6e96',
  'executor latest | observed with an offset': 'read 4178bae1a919bfffc5be7f79',
  'executor history | observed with an offset': 'read 4178bae1a919bfffc5be7f79',
  'executor latest | observed without milliseconds': 'read 766696f0645927aea4d2b82f',
  'executor history | observed without milliseconds': 'read 766696f0645927aea4d2b82f',
  'executor latest | observed unreadable': 'read 3b484d2003090b2d5e7b3353',
  'executor history | observed unreadable': 'read 3b484d2003090b2d5e7b3353',
  'executor latest | observed as a number': 'read 3b484d2003090b2d5e7b3353',
  'executor history | observed as a number': 'read 3b484d2003090b2d5e7b3353',
  'served publication | as published': 'read dd2653c12a35c69d362d327a',
  'served publication config | as published': 'read f31f1c0310d83440f53dbf06',
  'served publication | no alias and no group': 'read dd2653c12a35c69d362d327a',
  'served publication config | no alias and no group': 'read e642579741a6d5f6eefbb3c9',
  'served publication | an alias with an unknown key':
    'failed storage-failure: Error: Served report local context contains an invalid project alias',
  'served publication config | an alias with an unknown key':
    'failed revision-unavailable: Revision revision-publication is unavailable',
  'served publication | an alias with an empty pattern':
    'failed storage-failure: Error: Served report local context contains an invalid project alias',
  'served publication config | an alias with an empty pattern':
    'failed revision-unavailable: Revision revision-publication is unavailable',
  'served publication | aliases not a list':
    'failed storage-failure: Error: Served report local context contains invalid project aliases',
  'served publication config | aliases not a list':
    'failed revision-unavailable: Revision revision-publication is unavailable',
  'served publication | a group with an unknown key': 'read dd2653c12a35c69d362d327a',
  'served publication config | a group with an unknown key': 'read 6c216f70fcc043bbbd741ec2',
  'served publication | a group selector with an unknown key': 'read dd2653c12a35c69d362d327a',
  'served publication config | a group selector with an unknown key': 'read bd2088f013b3ba69d1899d18',
  'served publication | duplicate group ids':
    'failed storage-failure: Error: Invalid project groups: duplicate id "group-a"',
  'served publication config | duplicate group ids':
    'failed revision-unavailable: Revision revision-publication is unavailable',
  'served publication | overlapping groups':
    'failed storage-failure: Error: Invalid project groups: overlapping selectors between "group-a" and "group-b"',
  'served publication config | overlapping groups':
    'failed revision-unavailable: Revision revision-publication is unavailable',
  'served publication | a group with no source':
    'failed storage-failure: Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'served publication config | a group with no source':
    'failed revision-unavailable: Revision revision-publication is unavailable',
  'served publication | groups not a list':
    'failed storage-failure: Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'served publication config | groups not a list':
    'failed revision-unavailable: Revision revision-publication is unavailable',
  'served config | as published': 'read 4539e95d83fc9141bd9833f6',
  'served snapshot | as published': 'read 51149f12a03467aa449a1d93',
  'served config | keys in another order': 'read 4539e95d83fc9141bd9833f6',
  'served snapshot | keys in another order': 'read 46046f666e09e4d3f4febcd0',
  'served config | no alias and no group': 'read 2bc0cc52f2c5ca1af08bbc89',
  'served snapshot | no alias and no group': 'read 51149f12a03467aa449a1d93',
  'served config | an unknown key':
    'failed corrupt: Error: Served report local context contains unknown or missing fields',
  'served snapshot | an unknown key':
    'failed corrupt: Error: Served report local context contains unknown or missing fields',
  'served config | an own __proto__ key':
    'failed corrupt: Error: Served report local context contains unknown or missing fields',
  'served snapshot | an own __proto__ key':
    'failed corrupt: Error: Served report local context contains unknown or missing fields',
  'served config | no machine': 'failed corrupt: Error: Served report local context contains unknown or missing fields',
  'served snapshot | no machine':
    'failed corrupt: Error: Served report local context contains unknown or missing fields',
  'served config | a machine with an unknown key':
    'failed corrupt: Error: Served report local context contains an invalid machine',
  'served snapshot | a machine with an unknown key':
    'failed corrupt: Error: Served report local context contains an invalid machine',
  'served config | a machine with an empty id':
    'failed corrupt: Error: Served report local context contains an invalid machine',
  'served snapshot | a machine with an empty id':
    'failed corrupt: Error: Served report local context contains an invalid machine',
  'served config | a machine with an empty label':
    'failed corrupt: Error: Served report local context machine identity is inconsistent',
  'served snapshot | a machine with an empty label':
    'failed corrupt: Error: Served report local context machine identity is inconsistent',
  'served config | a machine with a numeric label':
    'failed corrupt: Error: Served report local context contains an invalid machine',
  'served snapshot | a machine with a numeric label':
    'failed corrupt: Error: Served report local context contains an invalid machine',
  'served config | another machine':
    'failed corrupt: Error: Served report local context machine identity is inconsistent',
  'served snapshot | another machine':
    'failed corrupt: Error: Served report local context machine identity is inconsistent',
  'served config | a machine as a list':
    'failed corrupt: Error: Served report local context contains an invalid machine',
  'served snapshot | a machine as a list':
    'failed corrupt: Error: Served report local context contains an invalid machine',
  'served config | aliases not a list':
    'failed corrupt: Error: Served report local context contains invalid project aliases',
  'served snapshot | aliases not a list':
    'failed corrupt: Error: Served report local context contains invalid project aliases',
  'served config | an alias with an empty name':
    'failed corrupt: Error: Served report local context contains an invalid project alias',
  'served snapshot | an alias with an empty name':
    'failed corrupt: Error: Served report local context contains an invalid project alias',
  'served config | an alias with a blank name': 'read b33c59c9d857006fe6c3adfd',
  'served snapshot | an alias with a blank name': 'read 51149f12a03467aa449a1d93',
  'served config | an alias with no pattern': 'read 56369818dcf5a3690d34b1d6',
  'served snapshot | an alias with no pattern': 'read 51149f12a03467aa449a1d93',
  'served config | an alias with an empty pattern':
    'failed corrupt: Error: Served report local context contains an invalid project alias',
  'served snapshot | an alias with an empty pattern':
    'failed corrupt: Error: Served report local context contains an invalid project alias',
  'served config | an alias with an unknown key':
    'failed corrupt: Error: Served report local context contains an invalid project alias',
  'served snapshot | an alias with an unknown key':
    'failed corrupt: Error: Served report local context contains an invalid project alias',
  'served config | an alias as a list':
    'failed corrupt: Error: Served report local context contains an invalid project alias',
  'served snapshot | an alias as a list':
    'failed corrupt: Error: Served report local context contains an invalid project alias',
  'served config | an alias that is null':
    'failed corrupt: Error: Served report local context contains an invalid project alias',
  'served snapshot | an alias that is null':
    'failed corrupt: Error: Served report local context contains an invalid project alias',
  'served config | groups not a list':
    'failed corrupt: Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'served snapshot | groups not a list':
    'failed corrupt: Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'served config | a group with an unknown key': 'read 74ed17e79f7b43194642ac37',
  'served snapshot | a group with an unknown key': 'read 51149f12a03467aa449a1d93',
  'served config | a group selector with an unknown key': 'read d02d4d310041b0636b766c3b',
  'served snapshot | a group selector with an unknown key': 'read 51149f12a03467aa449a1d93',
  'served config | a group with no source':
    'failed corrupt: Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'served snapshot | a group with no source':
    'failed corrupt: Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'served config | a group with an empty selector':
    'failed corrupt: Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'served snapshot | a group with an empty selector':
    'failed corrupt: Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'served config | a group selector with a null source':
    'failed corrupt: Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'served snapshot | a group selector with a null source':
    'failed corrupt: Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'served config | duplicate group ids': 'failed corrupt: Error: Invalid project groups: duplicate id "group-a"',
  'served snapshot | duplicate group ids': 'failed corrupt: Error: Invalid project groups: duplicate id "group-a"',
  'served config | overlapping groups':
    'failed corrupt: Error: Invalid project groups: overlapping selectors between "group-a" and "group-b"',
  'served snapshot | overlapping groups':
    'failed corrupt: Error: Invalid project groups: overlapping selectors between "group-a" and "group-b"',
  'served config | a group that is null':
    'failed corrupt: Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'served snapshot | a group that is null':
    'failed corrupt: Error: Invalid project groups: every group must have an id, name, and at least one source selector',
  'served config | a context that is a list': 'failed corrupt: Error: Served report local context is invalid',
  'served snapshot | a context that is a list': 'failed corrupt: Error: Served report local context is invalid',
  'served config | a context that is null': 'failed corrupt: Error: Served report local context is invalid',
  'served snapshot | a context that is null': 'failed corrupt: Error: Served report local context is invalid',
};

describe('stored provider quota, executor observation and served local context rows', () => {
  test(
    'read back with their recorded outcomes',
    async () => {
      expect(await storedGuardOutcomes(root)).toEqual(STORED_GUARD_OUTCOMES);
    },
    STORE_TABLE_TIMEOUT_MS,
  );
});
