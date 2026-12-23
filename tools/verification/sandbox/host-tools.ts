import { access, constants, readlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { VerificationRefusal } from '../refusal';

const TOOL_NAMES = [
  'hostname',
  'ip',
  'mkdir',
  'mount',
  'nsenter',
  'pivot_root',
  'rmdir',
  'setpriv',
  'sh',
  'sleep',
  'umount',
  'unshare',
] as const;

type ToolName = (typeof TOOL_NAMES)[number];

export type HostTools = Readonly<Record<ToolName, string>>;

/** NixOS keeps setuid wrappers here; a wrapper refuses to run inside a user namespace. */
const SETUID_WRAPPERS = '/run/wrappers/';
const SYSTEM_DIRECTORIES = ['/run/current-system/sw/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'] as const;

const executable = async (candidate: string): Promise<boolean> => {
  try {
    await access(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * The file behind `candidate`, followed link by link while its name survives: a multi-call binary picks its
 * behavior from its name, and the sandbox sees the store the last link points into, not the profile above it.
 */
const locateTool = async (candidate: string, name: string): Promise<string> => {
  const located = path.join(await realpath(path.dirname(candidate)), path.basename(candidate));
  const link = await readlink(located).catch(() => undefined);
  if (link === undefined || path.basename(link) !== name) {
    return located;
  }
  return locateTool(path.resolve(path.dirname(located), link), name);
};

const resolveTool = async (name: ToolName): Promise<string> => {
  const directories = [...SYSTEM_DIRECTORIES, ...(process.env.PATH ?? '').split(':').filter(path.isAbsolute)];
  for (const directory of directories) {
    const candidate = path.join(directory, name);
    if (!candidate.startsWith(SETUID_WRAPPERS) && (await executable(candidate))) {
      return locateTool(candidate, name);
    }
  }
  throw new VerificationRefusal('sandbox.unavailable', `The sandbox needs \`${name}\`, which this host lacks.`);
};

export const resolveHostTools = async (): Promise<HostTools> => {
  const entries = await Promise.all(TOOL_NAMES.map(async (name) => [name, await resolveTool(name)] as const));
  return Object.fromEntries(entries) as Record<ToolName, string>;
};
