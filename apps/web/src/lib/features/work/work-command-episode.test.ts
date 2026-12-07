import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { plugin } from 'bun';
import { compileModule } from 'svelte/compiler';
import { createWebQueryClient } from '../../query/client';

/** Only the rune module this file tests; nothing else in the test process is compiled or redirected. */
const RUNE_MODULE = /\/work-command-episode\.svelte\.ts$/u;
const SVELTE_IMPORT = /from\s*(['"])svelte\1/gu;
const SERVER_ENTRY = /index-server\.js$/u;

/** Bun resolves `svelte` to its server entry; the client one is the runtime a browser runs the episode on. */
const svelteServerEntry = fileURLToPath(import.meta.resolve('svelte'));
if (!SERVER_ENTRY.test(svelteServerEntry)) {
  throw new Error(`Expected the svelte server entry, got ${svelteServerEntry}.`);
}
const svelteClientEntry = svelteServerEntry.replace(SERVER_ENTRY, 'index-client.js');

// The episode is compiled for the client, so its `$state` behaves as it does in the browser; the
// process-wide `svelte` entry stays the server one for the other files of the same run.
plugin({
  name: 'work command episode rune module (client)',
  setup(build) {
    build.onLoad({ filter: RUNE_MODULE }, async ({ path }) => {
      const source = await Bun.file(path).text();
      const stripped = new Bun.Transpiler({ loader: 'ts' }).transformSync(source);
      const { js } = compileModule(stripped, { filename: path, generate: 'client' });
      return {
        contents: js.code.replace(SVELTE_IMPORT, `from ${JSON.stringify(svelteClientEntry)}`),
        loader: 'js',
      };
    });
  },
});

const { createWorkCommandEpisode } = await import('./work-command-episode.svelte');

interface Command {
  readonly commandId: string;
}
type Answer = { readonly ok: true } | { readonly ok: false; readonly message: string };

/** A command sender whose answers, and the follow-up read after each, land only when the test releases them. */
const heldSender = () => {
  const sent: Command[] = [];
  const answers: ((answer: Answer) => void)[] = [];
  const failures: ((error: Error) => void)[] = [];
  const followUps: (() => void)[] = [];
  const send = async (command: Command): Promise<Answer> => {
    sent.push(command);
    const answer = await new Promise<Answer>((resolve, reject) => {
      answers.push(resolve);
      failures.push(reject);
    });
    // The read the command's success triggers: the form stays pending until it has landed.
    await new Promise<void>((resolve) => {
      followUps.push(resolve);
    });
    return answer;
  };
  return {
    answer: (answer: Answer) => {
      answers.shift()?.(answer);
      failures.shift();
    },
    fail: (error: Error) => {
      answers.shift();
      failures.shift()?.(error);
    },
    land: () => followUps.shift()?.(),
    send,
    sent,
  };
};

const commandMutations = (queryClient: ReturnType<typeof createWebQueryClient>) =>
  queryClient.getMutationCache().findAll({ mutationKey: ['web', 'mutation', 'work-thread-task-command'] });

describe('createWorkCommandEpisode', () => {
  test('a second run in the same turn as the first answers busy and sends no second command', async () => {
    const sender = heldSender();
    const episode = createWorkCommandEpisode({
      mutationFn: sender.send,
      name: 'work-thread-task-command',
      queryClient: createWebQueryClient(),
    });
    const first = episode.run({ commandId: 'first' });
    const second = episode.run({ commandId: 'second' });

    expect(await second).toEqual({ kind: 'busy' });
    await Bun.sleep(0);
    expect(sender.sent).toEqual([{ commandId: 'first' }]);

    sender.answer({ ok: true });
    await Bun.sleep(0);
    sender.land();
    expect(await first).toEqual({ kind: 'settled', result: { ok: true } });
  });

  test('pending lasts from the first run until the command and its follow-up read have both settled', async () => {
    const queryClient = createWebQueryClient();
    const sender = heldSender();
    const episode = createWorkCommandEpisode({
      mutationFn: sender.send,
      name: 'work-thread-task-command',
      queryClient,
    });
    expect(episode.pending).toBe(false);

    const run = episode.run({ commandId: 'held' });
    expect(episode.pending).toBe(true);
    expect(commandMutations(queryClient).map((mutation) => mutation.state.status)).toEqual(['pending']);

    await Bun.sleep(0);
    sender.answer({ ok: true });
    await Bun.sleep(0);
    expect(episode.pending).toBe(true);
    expect(queryClient.isMutating()).toBe(1);

    sender.land();
    await run;
    expect(episode.pending).toBe(false);
    expect(queryClient.isMutating()).toBe(0);
    expect(commandMutations(queryClient).map((mutation) => mutation.state.status)).toEqual(['success']);
  });

  test('a refused command releases the guard for the next run', async () => {
    const sender = heldSender();
    const episode = createWorkCommandEpisode({
      mutationFn: sender.send,
      name: 'work-thread-task-command',
      queryClient: createWebQueryClient(),
    });
    const refused = episode.run({ commandId: 'refused' });
    await Bun.sleep(0);
    sender.answer({ message: 'This task changed.', ok: false });
    await Bun.sleep(0);
    sender.land();
    expect(await refused).toEqual({ kind: 'settled', result: { message: 'This task changed.', ok: false } });
    expect(episode.pending).toBe(false);

    const next = episode.run({ commandId: 'next' });
    expect(episode.pending).toBe(true);
    await Bun.sleep(0);
    expect(sender.sent.map((command) => command.commandId)).toEqual(['refused', 'next']);
    sender.answer({ ok: true });
    await Bun.sleep(0);
    sender.land();
    expect(await next).toEqual({ kind: 'settled', result: { ok: true } });
  });

  test('a thrown answer rejects the run, releases the guard, and lets the caller send the same command again', async () => {
    const sender = heldSender();
    const episode = createWorkCommandEpisode({
      mutationFn: sender.send,
      name: 'work-thread-task-command',
      queryClient: createWebQueryClient(),
    });
    const command: Command = { commandId: 'uncertain' };
    const uncertain = new Error('The engine did not answer.');
    const thrown = episode.run(command);
    await Bun.sleep(0);
    sender.fail(uncertain);
    await expect(thrown).rejects.toBe(uncertain);
    expect(episode.pending).toBe(false);

    const retried = episode.run(command);
    await Bun.sleep(0);
    sender.answer({ ok: true });
    await Bun.sleep(0);
    sender.land();
    expect(await retried).toEqual({ kind: 'settled', result: { ok: true } });
    expect(sender.sent).toHaveLength(2);
    expect(sender.sent[1]).toBe(command);
    expect(sender.sent[0]).toBe(command);
  });

  test('a second episode on the same client is idle while the first is pending, and runs its own command', async () => {
    const queryClient = createWebQueryClient();
    const sender = heldSender();
    const earlier = createWorkCommandEpisode({
      mutationFn: sender.send,
      name: 'work-thread-task-command',
      queryClient,
    });
    const other = createWorkCommandEpisode({ mutationFn: sender.send, name: 'work-thread-task-command', queryClient });

    const first = earlier.run({ commandId: 'earlier' });
    expect(earlier.pending).toBe(true);
    expect(other.pending).toBe(false);

    const second = other.run({ commandId: 'other' });
    expect(other.pending).toBe(true);
    await Bun.sleep(0);
    expect(sender.sent.map((command) => command.commandId)).toEqual(['earlier', 'other']);

    sender.answer({ ok: true });
    sender.answer({ ok: true });
    await Bun.sleep(0);
    sender.land();
    sender.land();
    expect(await first).toEqual({ kind: 'settled', result: { ok: true } });
    expect(await second).toEqual({ kind: 'settled', result: { ok: true } });
    expect(earlier.pending).toBe(false);
    expect(other.pending).toBe(false);
  });
});
