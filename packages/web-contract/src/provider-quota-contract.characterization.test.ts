/**
 * The public answers of the provider quota history procedure (plan 148, packet E2), recorded on 1ebce183 on the
 * bridges over `parseProviderQuotaHistoryRequest` and `parseProviderQuotaHistoryResult`, before the schemas
 * that replace them. Every case (in `provider-quota-contract.characterization.test-fixture.ts`) goes through
 * the Standard Schema seam oRPC calls; the table must pass unchanged after the conversion.
 */
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { providerQuotaContractOutcomes } from './provider-quota-contract.characterization.test-fixture';

const digest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 24);

// recorded on 1ebce183, 2026-12-11
const PROVIDER_QUOTA_CONTRACT_OUTCOMES: Readonly<Record<string, string>> = {
  'request | valid': 'accepted 42a434a823265141746baf2b',
  'request | only the range': 'accepted d0473913addeeba9f8df305b',
  'request | maximumPoints absent': 'accepted e4dffa08afe977583dbccd5a',
  'request | maximumPoints undefined': 'accepted e4dffa08afe977583dbccd5a',
  'request | maximumPoints null': 'accepted e4dffa08afe977583dbccd5a',
  'request | maximumPoints at 2': 'accepted 9d242a75c5fdb13f398ffbb7',
  'request | maximumPoints at 1': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | maximumPoints at 5000': 'accepted eb2e71293617ef17b35e124b',
  'request | maximumPoints at 5001': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | maximumPoints fractional': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | maximumPoints -0': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | maximumPoints as text': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | machineId padded': 'accepted 42a434a823265141746baf2b',
  'request | machineId blank': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | machineId undefined': 'accepted 61973e0dbb0d1de78a00199f',
  'request | providerKey padded': 'accepted 42a434a823265141746baf2b',
  'request | providerKey empty': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | from equal to': 'accepted f7cf98a6ff85bd1721e20f71',
  'request | from after to': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | from without milliseconds': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | to with an offset': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | from absent': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | to as a Date': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | an unknown key': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | an own __proto__ key': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | a class instance': 'accepted 42a434a823265141746baf2b',
  'request | a list': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | null': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'request | a string': 'refused [{"message":"Invalid provider quota history request.","path":""}]',
  'result | valid': 'accepted a181203e65483136f1f30d49',
  'result | empty': 'accepted e2eb2e32bff479dc00d2fba0',
  'result | truncated with skipped rows': 'accepted c87807d9db6dbc226e615d53',
  'result | skipped -1': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | skipped fractional': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | skipped unsafe': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | a point over 100 percent': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | a point with NaN percent': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | a point with an unknown key': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | a point with a blank window label':
    'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | a point as a class instance': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | a point with a Date': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | a point with an accessor': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | points with a hole': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | coverage with a fractional count':
    'refused [{"message":"Invalid provider quota history result.","path":""}]',
  // Same single issue as the hand parser bridge gave; a vocabulary filter that threw made the contract throw.
  'result | coverage with an unreadable source confidence':
    'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | a point with an unreadable source confidence':
    'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | coverage with a gap of Infinity':
    'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | latest without a window list': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | latest with an unknown key': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | generatedAt non-canonical': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | truncated absent': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | an unknown key': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | at the byte bound': 'accepted 189a4047d702287ff530df87',
  'result | one byte over the byte bound': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | a list': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
  'result | null': 'refused [{"message":"Invalid provider quota history result.","path":""}]',
};

describe('the provider quota history procedure', () => {
  test('answers each request and result as recorded', () => {
    expect(providerQuotaContractOutcomes(digest)).toEqual(PROVIDER_QUOTA_CONTRACT_OUTCOMES);
  });
});
