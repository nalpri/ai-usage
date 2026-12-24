import { access, constants, readlink, realpath } from 'node:fs/promises';
import path from 'node:path';
import { VerificationRefusal } from '../refusal';
import { runCommand } from '../run-command';
import { isSystemLibrary, readElf } from './elf';

const TOOL_NAMES = [
  'cat',
  'env',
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

/** Under a key that no listing of the tools shows: none of these files is a tool, and none is ever run on the host. */
const LIBRARIES = Symbol('libraries of the product');

export type HostTools = Readonly<Record<ToolName, string>> & { readonly [LIBRARIES]?: readonly string[] };

/** The same tools, for sandboxes that also hold these shared libraries, each at its own path. */
export const withLibraries = (tools: HostTools, libraries: readonly string[]): HostTools => ({
  ...tools,
  [LIBRARIES]: libraries,
});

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

const ZONE_DIRECTORIES = ['/usr/share/zoneinfo', '/etc/zoneinfo'] as const;

/** The time zone files of this host. SQLite's `localtime` reads them, where JavaScript has a copy of its own. */
export const zoneDirectory = async (): Promise<string> => {
  for (const candidate of ZONE_DIRECTORIES) {
    if (await executable(path.join(candidate, 'Europe'))) {
      return realpath(candidate);
    }
  }
  throw new VerificationRefusal('sandbox.unavailable', 'This host has no time zone files.');
};

/** What still runs once the host's own files are out of reach. */
const INNER_TOOLS = ['cat', 'env', 'mount', 'setpriv', 'umount'] as const satisfies readonly ToolName[];

/** The dynamic loader a 64-bit ELF program names, or nothing when it is linked statically. */
export const programInterpreter = async (binary: string): Promise<string | undefined> => {
  const elf = await readElf(binary);
  if (elf === undefined) {
    throw new VerificationRefusal('sandbox.unavailable', `${path.basename(binary)} is not a 64-bit ELF program.`);
  }
  return elf.interpreter;
};

/** A line of the loader's trace: `name => path (address)` or `path (address)`. */
const LOADED_OBJECT = /^\s*(?:(\S+) => )?(\S+) \(0x[0-9a-f]+\)$/;
const TRACE_TIMEOUT_MS = 10_000;

/**
 * The loader and every library `binary` would load. The loader is asked by name: asked through the environment, it
 * ignores the request for a setuid program, as `mount` is on most distributions, and runs that program instead.
 */
export const loadedObjects = async (binary: string): Promise<string[]> => {
  const interpreter = await programInterpreter(binary);
  if (interpreter === undefined) {
    return [];
  }
  const { exitCode, stdout } = await runCommand([interpreter, '--list', binary], {
    cwd: '/',
    env: {},
    timeoutMs: TRACE_TIMEOUT_MS,
  });
  const libraries = stdout.split('\n').flatMap((line) => {
    const [, name, file] = LOADED_OBJECT.exec(line) ?? [];
    return [name, file].filter((candidate) => candidate !== undefined && path.isAbsolute(candidate)) as string[];
  });
  if (exitCode !== 0 || stdout.includes('not found') || libraries.length === 0) {
    throw new VerificationRefusal('sandbox.unavailable', `The libraries of ${path.basename(binary)} are unknown.`);
  }
  return [interpreter, ...libraries];
};

/**
 * The only host programs a sandbox sees beside its own directories: five system tools and the libraries they and Bun
 * load, file by file, and the libraries of a product that is made of native programs. An installed provider is
 * therefore absent, not merely off the search path.
 */
export const runtimeFiles = async (tools: HostTools, bun: string): Promise<string[]> => {
  const programs = INNER_TOOLS.map((name) => tools[name]);
  const ofProduct = tools[LIBRARIES] ?? [];
  // Looked at again where they are given away: whoever found them read files that nobody trusts.
  for (const library of ofProduct) {
    if (!(await isSystemLibrary(library))) {
      throw new VerificationRefusal(
        'sandbox.mount-forbidden',
        'What the product is given is not a library of this system.',
      );
    }
  }
  const libraries = await Promise.all([bun, ...programs].map(loadedObjects));
  return [...new Set([...programs, ...libraries.flat(), ...ofProduct])].sort();
};
