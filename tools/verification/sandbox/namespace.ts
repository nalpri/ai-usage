import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { withDeadline } from '../deadline';
import type { ReferenceTree } from '../reference/materialize';
import { VerificationRefusal } from '../refusal';
import { INNER, type Layout } from './environment';
import { type HostTools, runtimeFiles, zoneDirectory } from './host-tools';
import { childrenOf, killIfRunning, namespaceMembers, pidNamespaceOf } from './processes';
import type { World } from './world';

const SETUP_SCRIPT = path.join(import.meta.dir, 'setup.sh');
const READY_TIMEOUT_MS = 10_000;
const EXIT_TIMEOUT_MS = 5000;
const POLL_MS = 10;

export interface ProductTree extends Pick<ReferenceTree, 'bun' | 'directory'> {
  /** Files seen in place of the product's own, by their path in it. The tree itself is shared and never changes. */
  readonly replacements?: Readonly<Record<string, string>>;
}

/** Every namespace not yet known to be empty, whoever opened it. */
const openNamespaces = new Set<Namespace>();

/** One isolated file system, process table, network and host name. */
export interface Namespace {
  /** Ends every process inside and refuses to return while one is left. */
  readonly destroy: () => Promise<void>;
  /** The host command that runs `command` inside, without any privilege. */
  readonly enter: (command: readonly string[], cwd: string) => string[];
  /** Ends every process inside at once. */
  readonly kill: () => void;
  /** Host PIDs of every running process inside, the idle first one excluded. */
  readonly members: () => number[];
  /** The host PID of the first process, which becomes the parent of whatever outlives its own. */
  readonly pid: number;
}

const isBelow = (candidate: string, directory: string): boolean =>
  candidate === directory || candidate.startsWith(`${directory}${path.sep}`);

/** A mount may expose the reference, the verifier or the sandbox's own files; never the operator's home. */
const assertMountable = (source: string, allowed: readonly string[]): void => {
  if (isBelow(homedir(), source) || (isBelow(source, homedir()) && !allowed.some((root) => isBelow(source, root)))) {
    throw new VerificationRefusal('sandbox.mount-forbidden', `A sandbox may not see ${path.basename(source)}.`);
  }
};

/** Each replacement as a file of this sandbox, mounted over the one it replaces. */
const placeReplacements = async (world: World, tree: ProductTree, layout: Layout) => {
  const directory = path.join(world.root, 'replacements');
  await mkdir(directory, { mode: 0o700 });
  return Promise.all(
    Object.entries(tree.replacements ?? {}).map(async ([file, content], index) => {
      if (!(await Bun.file(path.join(tree.directory, file)).exists())) {
        throw new VerificationRefusal('sandbox.replaces-nothing', `The product has no file ${file}.`);
      }
      const source = path.join(directory, String(index));
      await writeFile(source, content, { mode: 0o600 });
      return ['ro', source, path.posix.join(layout.product, file)] as const;
    }),
  );
};

const mountSpec = async (tools: HostTools, world: World, tree: ProductTree, layout: Layout): Promise<string> => {
  const mounts: (readonly [access: 'ro' | 'rw', source: string, target: string])[] = [
    ...(await runtimeFiles(tools, tree.bun)).map((file) => ['ro', file, file] as const),
    ['ro', tree.bun, INNER.bun],
    ['ro', tree.directory, layout.product],
    ...(await placeReplacements(world, tree, layout)),
    ['ro', import.meta.dir, INNER.verifier],
    ['ro', world.tools, INNER.tools],
    ['ro', world.effects, INNER.effects],
    ['ro', await zoneDirectory(), INNER.zones],
    ['rw', world.work, INNER.work],
    ['rw', path.join(world.work, 'tmp'), '/tmp'],
  ];
  for (const [, source] of mounts) {
    assertMountable(source, [tree.bun, tree.directory, import.meta.dir, world.root]);
  }
  return `${mounts.map((mount) => mount.join('\t')).join('\n')}\n`;
};

const waitUntil = async (holds: () => boolean, code: string, message: string): Promise<void> => {
  const deadline = performance.now() + EXIT_TIMEOUT_MS;
  while (!holds()) {
    if (performance.now() > deadline) {
      throw new VerificationRefusal(code, message);
    }
    await Bun.sleep(POLL_MS);
  }
};

const toolPath = (tools: HostTools): string =>
  [...new Set(Object.values(tools).map((tool) => path.dirname(tool)))].join(':');

export const openNamespace = async (
  tools: HostTools,
  world: World,
  tree: ProductTree,
  layout: Layout,
): Promise<Namespace> => {
  const mountPoint = path.join(world.root, 'mount');
  const specPath = path.join(world.root, 'mounts');
  await mkdir(mountPoint, { mode: 0o700 });
  await writeFile(specPath, await mountSpec(tools, world, tree, layout), { mode: 0o600 });
  const isolation = ['--user', '--mount', '--pid', '--net', '--uts', '--ipc'];
  const holder = Bun.spawn(
    [
      tools.unshare,
      ...isolation,
      '--map-root-user',
      '--fork',
      '--kill-child',
      tools.sh,
      SETUP_SCRIPT,
      mountPoint,
      specPath,
    ],
    {
      cwd: world.root,
      // A process group of its own: `kill(0)` inside a sandbox reaches its whole group, whatever the namespace.
      detached: true,
      env: { PATH: toolPath(tools) },
      stderr: 'pipe',
      stdin: 'pipe',
      stdout: 'pipe',
    },
  );
  const abandon = async (): Promise<never> => {
    holder.kill('SIGKILL');
    const detail = (await new Response(holder.stderr).text()).trim();
    throw new VerificationRefusal('sandbox.unavailable', 'This host cannot create the isolated namespaces.', {
      detail,
    });
  };
  const reader = holder.stdout.getReader();
  const ready = await withDeadline(
    reader.read().then(({ value }) => value !== undefined && new TextDecoder().decode(value).startsWith('ready')),
    READY_TIMEOUT_MS,
    false,
  );
  const [init] = ready ? childrenOf(holder.pid) : [];
  const namespaceId = init === undefined ? undefined : pidNamespaceOf(init);
  if (init === undefined || namespaceId === undefined) {
    return abandon();
  }
  // A sandbox nobody closed must not keep the runner alive; the closed pipe then ends the sandbox.
  holder.unref();
  const everyone = (): number[] => namespaceMembers(namespaceId, init);
  // The kernel ends every other process of a PID namespace with its first one. Its number may belong to another
  // process by now, which its namespace tells.
  const kill = (): void => {
    if (pidNamespaceOf(init) === namespaceId) {
      killIfRunning(init);
    }
  };
  const namespace: Namespace = {
    destroy: async () => {
      kill();
      await waitUntil(() => everyone().length === 0, 'sandbox.survivors', 'A sandboxed process outlived its sandbox.');
      // Held until here: the sandbox lives as long as the pipe to this process does.
      await waitUntil(
        () => holder.exitCode !== null || holder.signalCode !== null,
        'sandbox.survivors',
        'A sandbox helper is left.',
      );
      openNamespaces.delete(namespace);
    },
    enter: (command, cwd) => [
      tools.nsenter,
      '--preserve-credentials',
      ...isolation,
      `--target=${init}`,
      `--wdns=${cwd}`,
      tools.setpriv,
      '--bounding-set=-all',
      '--inh-caps=-all',
      '--no-new-privs',
      ...command,
    ],
    kill,
    members: () => everyone().filter((pid) => pid !== init),
    pid: init,
  };
  openNamespaces.add(namespace);
  return namespace;
};

/**
 * Ends what a check given up at its deadline left running. Refuses while a process is left: the files of a sandbox
 * may not be touched from the host as long as the product can still move them.
 */
export const destroyOpenNamespaces = async (): Promise<void> => {
  await Promise.all([...openNamespaces].map((namespace) => namespace.destroy()));
};
