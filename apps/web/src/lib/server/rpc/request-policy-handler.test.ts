import { describe, expect, test } from 'bun:test';
import {
  csrfRequestIsAllowed,
  enforceRequestPolicy,
  explicitPolicyForPath,
  rpcPolicyForPath,
} from './request-policy-handler';

const LISTENER_ORIGIN = 'http://127.0.0.1:3000';
const LISTENER_HOST = '127.0.0.1:3000';
const SAME_ORIGIN_REFERER = `${LISTENER_ORIGIN}/sync`;

interface CsrfCase {
  readonly allowed: boolean;
  readonly headers: Record<string, string>;
  readonly name: string;
}

const csrfCases: readonly CsrfCase[] = [
  { allowed: true, headers: { referer: SAME_ORIGIN_REFERER }, name: 'Referer on a same-origin page' },
  { allowed: true, headers: { referer: LISTENER_ORIGIN }, name: 'Referer equal to the origin' },
  { allowed: true, headers: { referer: `${LISTENER_ORIGIN}?tab=x` }, name: 'Referer with a query at the boundary' },
  { allowed: true, headers: { referer: `${LISTENER_ORIGIN}#x` }, name: 'Referer with a fragment at the boundary' },
  { allowed: false, headers: { referer: `${LISTENER_ORIGIN}.evil.example/` }, name: 'Referer on a host extension' },
  { allowed: false, headers: { referer: `${LISTENER_ORIGIN}1/` }, name: 'Referer on a longer port' },
  { allowed: false, headers: { referer: `${LISTENER_ORIGIN}@evil.example/` }, name: 'Referer with userinfo' },
  { allowed: false, headers: { referer: 'http://localhost:3000/sync' }, name: 'Referer on the localhost name' },
  { allowed: false, headers: { referer: 'https://127.0.0.1:3000/' }, name: 'Referer on https' },
  { allowed: false, headers: {}, name: 'no Fetch Metadata, Origin or Referer' },
  { allowed: true, headers: { origin: LISTENER_ORIGIN }, name: 'Origin equal to the listener origin' },
  { allowed: false, headers: { origin: 'null' }, name: 'opaque null Origin' },
  { allowed: false, headers: { origin: 'http://localhost:3000' }, name: 'Origin on the localhost name' },
  {
    allowed: false,
    headers: { origin: 'http://attacker.example', referer: SAME_ORIGIN_REFERER },
    name: 'cross-site Origin takes precedence over a same-origin Referer',
  },
  { allowed: true, headers: { 'sec-fetch-site': 'same-origin' }, name: 'same-origin Fetch Metadata' },
  ...(['none', 'same-site', 'cross-site'] as const).flatMap((fetchSite): CsrfCase[] => [
    { allowed: false, headers: { 'sec-fetch-site': fetchSite }, name: `${fetchSite} Fetch Metadata` },
    {
      allowed: false,
      headers: { origin: LISTENER_ORIGIN, 'sec-fetch-site': fetchSite },
      name: `${fetchSite} Fetch Metadata takes precedence over a same-origin Origin`,
    },
  ]),
];

describe('csrfRequestIsAllowed', () => {
  for (const csrfCase of csrfCases) {
    test(`${csrfCase.allowed ? 'admits' : 'refuses'} ${csrfCase.name}`, () => {
      const request = new Request(`${LISTENER_ORIGIN}/rpc/projectGroup/save`, {
        headers: csrfCase.headers,
        method: 'POST',
      });

      expect(csrfRequestIsAllowed(request)).toBe(csrfCase.allowed);
    });
  }
});

describe('enforceRequestPolicy on a CSRF-protected command', () => {
  const commandPolicy = explicitPolicyForPath('/api/source-control/command');
  const commandRequest = (headers: Record<string, string>) =>
    new Request(`${LISTENER_ORIGIN}/api/source-control/command`, {
      body: '{}',
      headers: { 'content-type': 'application/json', host: LISTENER_HOST, ...headers },
      method: 'POST',
    });
  const enforce = (headers: Record<string, string>) => {
    if (commandPolicy === undefined) {
      throw new Error('The source-control command policy is missing from the request-policy matrix.');
    }
    return enforceRequestPolicy(commandRequest(headers), commandPolicy, 'live');
  };

  test('declares a CSRF-required policy for the command endpoint', () => {
    expect(commandPolicy?.csrf).toBe('required');
  });

  test('admits a same-origin Referer without Origin or Fetch Metadata', async () => {
    expect(await enforce({ referer: SAME_ORIGIN_REFERER })).not.toBeInstanceOf(Response);
  });

  test('refuses a Referer on a host extension of the listener origin', async () => {
    const result = await enforce({ referer: `${LISTENER_ORIGIN}.evil.example/` });

    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { tag: 'CsrfRejected' }, ok: false });
  });

  test('refuses a typed-navigation Fetch Metadata the trust check accepts', async () => {
    const result = await enforce({ 'sec-fetch-site': 'none' });

    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { tag: 'CsrfRejected' }, ok: false });
  });

  test('runs the trust check before CSRF', async () => {
    const result = await enforce({ origin: 'http://attacker.example', 'sec-fetch-site': 'same-origin' });

    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ error: { tag: 'CrossOriginRequest' }, ok: false });
  });
});

describe('enforceRequestPolicy on a read', () => {
  test('admits a typed URL navigation to a read procedure', async () => {
    const readPolicy = rpcPolicyForPath('/report/revisionManifest');
    if (readPolicy === undefined) {
      throw new Error('The revision manifest policy is missing from the request-policy matrix.');
    }
    const request = new Request(`${LISTENER_ORIGIN}/rpc/report/revisionManifest`, {
      headers: { host: LISTENER_HOST, 'sec-fetch-site': 'none' },
      method: readPolicy.method,
    });

    expect(readPolicy.method).toBe('GET');
    expect(await enforceRequestPolicy(request, readPolicy, 'live')).not.toBeInstanceOf(Response);
  });
});
