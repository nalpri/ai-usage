import { access, constants, readlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { VerificationRefusal } from '../refusal';
import { runCommand } from '../run-command';

const TOOL_NAMES = [
  'cat',
  'hostname',
  'ip',
  'mkdir',
  'mount',
  'nsenter',
  'pivot_root',
  'setpriv',
  'sh',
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

/** What still runs once the host's own files are out of reach. */
const INNER_TOOLS = ['cat', 'mount', 'setpriv', 'umount'] as const satisfies readonly ToolName[];

/** A line of the loader's trace: `name => path (address)` or `path (address)`. */
const LOADED_OBJECT = /^\s*(?:(\S+) => )?(\S+) \(0x[0-9a-f]+\)$/;
const TRACE_TIMEOUT_MS = 10_000;

const loadedObjects = async (binary: string): Promise<string[]> => {
  // The dynamic loader lists what it would load and stops before the program itself.
  const { stdout } = await runCommand([binary], {
    cwd: '/',
    env: { LD_TRACE_LOADED_OBJECTS: '1' },
    timeoutMs: TRACE_TIMEOUT_MS,
  });
  if (stdout.includes('not found')) {
    throw new VerificationRefusal('sandbox.unavailable', `${path.basename(binary)} misses a library on this host.`);
  }
  return stdout.split('\n').flatMap((line) => {
    const [, name, file] = LOADED_OBJECT.exec(line) ?? [];
    return [name, file].filter((candidate) => candidate !== undefined && path.isAbsolute(candidate)) as string[];
  });
};

/**
 * The only host files a sandbox sees beside its own directories: four system tools and the libraries they and Bun
 * load, file by file. An installed provider is therefore absent, not merely off the search path.
 */
export const runtimeFiles = async (tools: HostTools, bun: string): Promise<string[]> => {
  const programs = INNER_TOOLS.map((name) => tools[name]);
  const libraries = await Promise.all([bun, ...programs].map(loadedObjects));
  return [...new Set([...programs, ...libraries.flat()])].sort();
};
