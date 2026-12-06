import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, link, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseUsageEngineInstanceId, USAGE_ENGINE_PROTOCOL_VERSION } from './contracts';
import {
  assertUsageEngineRendezvousTarget,
  loadStaleUsageEngineRendezvousOwner,
  loadUsageEngineRendezvous,
  parseUsageEngineLoopbackOrigin,
  parseUsageEngineRendezvous,
  UsageEngineRendezvousError,
  usageEngineLoopbackOrigin,
  usageEngineTargetIdFor,
} from './rendezvous';

const roots: string[] = [];
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { force: true, recursive: true })));
});

const rendezvousValue = {
  instanceId: '11111111-1111-4111-8111-111111111111',
  port: 41_321,
  protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION,
  targetId: 'a'.repeat(64),
  token: 'fixture-token-with-at-least-thirty-two-bytes',
};

describe('usage engine rendezvous', () => {
  test('loads an owner-only regular file and fixes the origin to numeric loopback', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-engine-rendezvous-'));
    roots.push(root);
    const filePath = path.join(root, 'engine.json');
    await writeFile(filePath, `${JSON.stringify(rendezvousValue)}\n`, { mode: 0o600 });

    const rendezvous = await loadUsageEngineRendezvous(filePath);
    expect(String(usageEngineLoopbackOrigin(rendezvous))).toBe('http://127.0.0.1:41321');
    expect(String(rendezvous.token)).toBe('[REDACTED]');
    expect(JSON.stringify(rendezvous)).not.toContain(rendezvousValue.token);
  });

  test('waits through the exact transient hard-link publication window', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-engine-rendezvous-'));
    roots.push(root);
    const filePath = path.join(root, 'engine.json');
    const temporaryPath = path.join(root, '.rendezvous-123-11111111-1111-4111-8111-111111111111.tmp');
    await writeFile(filePath, `${JSON.stringify(rendezvousValue)}\n`, { mode: 0o600 });
    await link(filePath, temporaryPath);
    const finishPublication = Bun.sleep(20).then(async () => await rm(temporaryPath));

    await expect(loadUsageEngineRendezvous(filePath)).resolves.toMatchObject({ port: 41_321 });
    await finishPublication;
  });

  test('rejects symlinks, permissive files, unknown fields, and oversized documents', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-engine-rendezvous-'));
    roots.push(root);
    const filePath = path.join(root, 'engine.json');
    const linkPath = path.join(root, 'engine-link.json');
    const hardLinkPath = path.join(root, 'engine-hard-link.json');
    await writeFile(filePath, `${JSON.stringify(rendezvousValue)}\n`, { mode: 0o600 });
    await symlink(filePath, linkPath);
    await expect(loadUsageEngineRendezvous(linkPath)).rejects.toThrow('regular');

    await link(filePath, hardLinkPath);
    await expect(loadUsageEngineRendezvous(filePath)).rejects.toThrow('regular');
    await rm(hardLinkPath);

    await chmod(filePath, 0o644);
    await expect(loadUsageEngineRendezvous(filePath)).rejects.toThrow('owner-only');

    expect(() => parseUsageEngineRendezvous({ ...rendezvousValue, host: '127.0.0.1' })).toThrow(
      'Usage engine rendezvous is invalid: host',
    );
    expect(() => parseUsageEngineRendezvous({ ...rendezvousValue, token: 'x'.repeat(5000) })).toThrow('token');
    expect(() => parseUsageEngineRendezvous({ ...rendezvousValue, token: '🔥'.repeat(32) })).toThrow('token');
    expect(() => parseUsageEngineRendezvous({ ...rendezvousValue, token: `${'x'.repeat(32)}+` })).toThrow('token');
    expect(() => parseUsageEngineRendezvous({ ...rendezvousValue, targetId: 'A'.repeat(64) })).toThrow(
      'Usage engine rendezvous is invalid: targetId',
    );
    expect(() => parseUsageEngineRendezvous({ ...rendezvousValue, targetId: 'a'.repeat(63) })).toThrow(
      'Usage engine rendezvous is invalid: targetId',
    );
    expect(() => usageEngineTargetIdFor({ configCwd: 'relative', databasePath: '/absolute/store' })).toThrow(
      'absolute',
    );
  });

  // Both directions of skew, derived from the constant so a future bump keeps testing skew
  // rather than silently re-testing the version this build already speaks.
  test.each([
    ['a superseded engine', USAGE_ENGINE_PROTOCOL_VERSION - 1],
    ['an unreleased engine', USAGE_ENGINE_PROTOCOL_VERSION + 1],
  ])('classifies %s rendezvous as a protocol mismatch without exposing its contents', (_case, protocolVersion) => {
    const parseMismatch = (): void => {
      parseUsageEngineRendezvous({ ...rendezvousValue, protocolVersion });
    };
    expect(parseMismatch).toThrow(UsageEngineRendezvousError);
    expect(parseMismatch).toThrow(expect.objectContaining({ reason: 'protocol-mismatch' }));
  });

  test('names a protocol mismatch before any structural failure of the same document', () => {
    const mismatched = {
      ...rendezvousValue,
      host: '127.0.0.1',
      port: 0,
      protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION + 1,
    };
    expect(() => parseUsageEngineRendezvous(mismatched)).toThrow(
      expect.objectContaining({ name: 'UsageEngineRendezvousError', reason: 'protocol-mismatch' }),
    );
    // A missing version or a non-object keeps its structural failure.
    const { protocolVersion: _version, ...withoutVersion } = rendezvousValue;
    expect(() => parseUsageEngineRendezvous(withoutVersion)).toThrow(
      'Usage engine rendezvous is invalid: protocolVersion',
    );
    expect(() => parseUsageEngineRendezvous(null)).toThrow('Usage engine rendezvous is invalid: (root)');
  });

  test('returns a frozen rendezvous', () => {
    const rendezvous = parseUsageEngineRendezvous(rendezvousValue);
    expect(Object.isFrozen(rendezvous)).toBe(true);
    expect(Number(rendezvous.protocolVersion)).toBe(USAGE_ENGINE_PROTOCOL_VERSION);
  });

  test('fails closed when a live client loads a previous-protocol rendezvous file', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-engine-rendezvous-'));
    roots.push(root);
    const filePath = path.join(root, 'engine.json');
    await writeFile(
      filePath,
      `${JSON.stringify({ ...rendezvousValue, protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION - 1 })}\n`,
      { mode: 0o600 },
    );

    await expect(loadUsageEngineRendezvous(filePath)).rejects.toThrow(
      expect.objectContaining({ name: 'UsageEngineRendezvousError', reason: 'protocol-mismatch' }),
    );
  });

  test.each([
    ['a superseded engine', USAGE_ENGINE_PROTOCOL_VERSION - 1],
    ['this engine', USAGE_ENGINE_PROTOCOL_VERSION],
    ['an unreleased engine', USAGE_ENGINE_PROTOCOL_VERSION + 1],
  ])('reads only the owner of a stale rendezvous published by %s', async (_case, protocolVersion) => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-engine-rendezvous-'));
    roots.push(root);
    const filePath = path.join(root, 'engine.json');
    await writeFile(filePath, `${JSON.stringify({ ...rendezvousValue, protocolVersion })}\n`, { mode: 0o600 });

    const owner = await loadStaleUsageEngineRendezvousOwner(filePath);
    expect(owner).toBe(parseUsageEngineInstanceId(rendezvousValue.instanceId));
    expect(JSON.stringify(owner)).not.toContain(rendezvousValue.token);
  });

  test('keeps every field and file check when reading a stale rendezvous owner', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-engine-rendezvous-'));
    roots.push(root);
    const filePath = path.join(root, 'engine.json');
    const previousProtocol = { ...rendezvousValue, protocolVersion: USAGE_ENGINE_PROTOCOL_VERSION - 1 };
    const { token: _token, ...withoutToken } = previousProtocol;
    const rejects = async (document: unknown, message: string): Promise<void> => {
      await writeFile(filePath, `${JSON.stringify(document)}\n`, { mode: 0o600 });
      await expect(loadStaleUsageEngineRendezvousOwner(filePath)).rejects.toThrow(message);
    };

    for (const protocolVersion of [0, -1, 3.5, '3', null, 2 ** 53]) {
      await rejects({ ...previousProtocol, protocolVersion }, 'Usage engine rendezvous is invalid: protocolVersion');
    }
    await rejects({ ...previousProtocol, host: '127.0.0.1' }, 'Usage engine rendezvous is invalid: host');
    await rejects(withoutToken, 'Usage engine rendezvous is invalid: token');
    await rejects({ ...previousProtocol, port: 0 }, 'Usage engine rendezvous is invalid: port');
    await rejects({ ...previousProtocol, instanceId: '' }, 'instance');
    await rejects({ ...previousProtocol, targetId: 'A'.repeat(64) }, 'Usage engine rendezvous is invalid: targetId');
    await rejects({ ...previousProtocol, token: `${'x'.repeat(32)}+` }, 'token');

    await writeFile(filePath, '{"instanceId":', { mode: 0o600 });
    await expect(loadStaleUsageEngineRendezvousOwner(filePath)).rejects.toThrow('valid JSON');

    await writeFile(filePath, `${JSON.stringify(previousProtocol)}\n`, { mode: 0o600 });
    const linkPath = path.join(root, 'engine-link.json');
    await symlink(filePath, linkPath);
    await expect(loadStaleUsageEngineRendezvousOwner(linkPath)).rejects.toThrow('regular');
    const hardLinkPath = path.join(root, 'engine-hard-link.json');
    await link(filePath, hardLinkPath);
    await expect(loadStaleUsageEngineRendezvousOwner(filePath)).rejects.toThrow('regular');
    await rm(hardLinkPath);
    await chmod(filePath, 0o644);
    await expect(loadStaleUsageEngineRendezvousOwner(filePath)).rejects.toThrow('owner-only');
    await chmod(filePath, 0o600);
    await chmod(root, 0o755);
    await expect(loadStaleUsageEngineRendezvousOwner(filePath)).rejects.toThrow('directory');
  });

  test('binds rendezvous discovery to an opaque database and config target', () => {
    const databasePath = '/isolated/store/usage.sqlite';
    const configCwd = '/isolated/config';
    const targetId = usageEngineTargetIdFor({ configCwd, databasePath });
    const rendezvous = parseUsageEngineRendezvous({ ...rendezvousValue, targetId });

    expect(targetId).toMatch(SHA256_PATTERN);
    expect(targetId).toBe(usageEngineTargetIdFor({ configCwd, databasePath }));
    expect(targetId).not.toBe(usageEngineTargetIdFor({ configCwd, databasePath: `${databasePath}.other` }));
    expect(targetId).not.toBe(usageEngineTargetIdFor({ configCwd: `${configCwd}.other`, databasePath }));
    expect(JSON.stringify(rendezvous)).not.toContain(databasePath);
    expect(JSON.stringify(rendezvous)).not.toContain(configCwd);
    expect(() => assertUsageEngineRendezvousTarget(rendezvous, targetId)).not.toThrow();
    expect(() => assertUsageEngineRendezvousTarget(rendezvous, 'b'.repeat(64))).toThrow(
      expect.objectContaining({ reason: 'target-mismatch' }),
    );
  });

  test('rejects invalid UTF-8 and a non-private rendezvous directory', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'usage-engine-rendezvous-'));
    roots.push(root);
    const filePath = path.join(root, 'engine.json');
    await writeFile(filePath, Uint8Array.from([0xc3, 0x28]), { mode: 0o600 });
    await expect(loadUsageEngineRendezvous(filePath)).rejects.toThrow('UTF-8');

    await writeFile(filePath, `${JSON.stringify(rendezvousValue)}\n`, { mode: 0o600 });
    await chmod(root, 0o755);
    await expect(loadUsageEngineRendezvous(filePath)).rejects.toThrow('directory');
  });

  test('accepts only the canonical numeric loopback origin', () => {
    expect(String(parseUsageEngineLoopbackOrigin('http://127.0.0.1:41321'))).toBe('http://127.0.0.1:41321');
    for (const origin of [
      'http://localhost:41321',
      'http://127.0.0.2:41321',
      'http://127.1:41321',
      'http://[::1]:41321',
      'https://127.0.0.1:41321',
      'http://user@127.0.0.1:41321',
      'http://127.0.0.1:41321/path',
    ]) {
      expect(() => parseUsageEngineLoopbackOrigin(origin)).toThrow('loopback');
    }
  });
});
