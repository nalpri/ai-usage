import { cp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  type Check,
  type CheckContext,
  type Expected,
  failed,
  judgeChallenges,
  passed,
  type Rejection,
} from '../checks';
import { parseJsonText } from '../decode';
import type { JsonValue } from '../digest';
import { rejectionsExpectedOf } from '../faults/mutation';
import { MUTATIONS } from '../faults/mutations';
import { CACHE_VARIABLE, verificationCacheRoot } from '../reference/materialize';
import { VerificationRefusal } from '../refusal';
import { journalPath } from '../register/journal';
import { alterOnce } from '../replay/alterations';
import { hostToolEnvironment, requireCommand } from '../run-command';
import { PINNED_BUN_VARIABLE } from '../toolchain';
import { definePacket } from './define';

const VERIFIER = path.resolve(import.meta.dir, '..');
const LOCATION = 'tools/verification';
const REGISTER = `${LOCATION}/register`;
const JOURNAL = journalPath(REGISTER);
/** For one operation of a copy. The deadline of a check only stops the waiting, so it must come after all of these. */
const OPERATION_MS = 60_000;
const CHECK_MS = 12 * OPERATION_MS;
const IDENTITY = ['-c', 'user.name=Verification', '-c', 'user.email=verification@example.invalid'];

interface Copy {
  readonly directory: string;
  readonly environment: Readonly<Record<string, string>>;
  /** Where its checks work, apart from those of the run that this check belongs to. */
  readonly temporary: string;
}

interface Run {
  readonly exitCode: number | null;
  readonly output: Readonly<Record<string, JsonValue>>;
  readonly progress: string;
}

const git = (directory: string, ...args: readonly string[]): Promise<string> =>
  requireCommand(
    ['git', '-C', directory, ...IDENTITY, ...args],
    { cwd: directory, env: hostToolEnvironment() },
    'harness.git-failed',
  );

const commit = async (directory: string, message: string): Promise<string> => {
  await git(directory, 'add', '--all');
  await git(directory, 'commit', '--quiet', '--allow-empty', '--no-gpg-sign', '--message', message);
  return (await git(directory, 'rev-parse', 'HEAD')).trim();
};

/** A clone with the verifier that is running, committed or not, as its last revision. */
const makeCopy = async ({ repository, temporaryDirectory, tree }: CheckContext): Promise<Copy> => {
  const directory = path.join(temporaryDirectory, 'copy');
  const temporary = path.join(temporaryDirectory, 't');
  await mkdir(temporary, { mode: 0o700 });
  await git(temporaryDirectory, 'clone', '--quiet', '--shared', '--no-tags', repository, directory);
  await rm(path.join(directory, LOCATION), { force: true, recursive: true });
  const journal = path.join(VERIFIER, path.relative(LOCATION, JOURNAL));
  await cp(VERIFIER, path.join(directory, LOCATION), {
    filter: (file) => !file.startsWith(journal),
    recursive: true,
  });
  await symlink(path.join(repository, 'node_modules'), path.join(directory, 'node_modules'));
  await commit(directory, 'The reviewed verifier');
  const environment = hostToolEnvironment({
    [CACHE_VARIABLE]: verificationCacheRoot(),
    [PINNED_BUN_VARIABLE]: (await tree()).bun,
    HOME: homedir(),
    TMPDIR: temporary,
  });
  return { directory, environment, temporary };
};

interface Interruption {
  /** While the run is still going on. */
  readonly meanwhile?: (isRunning: () => boolean) => Promise<void>;
  /** What the run says just before it is killed. */
  readonly once: string;
}

/** One operation of a copy, as a person starts it, to its end or until it is killed. */
const operate = async (
  { directory, environment }: Copy,
  args: readonly string[],
  interruption?: Interruption,
): Promise<Run> => {
  const child = Bun.spawn([process.execPath, '--no-env-file', `${LOCATION}/main.ts`, ...args], {
    cwd: directory,
    env: { ...environment },
    stderr: 'pipe',
    stdin: 'ignore',
    stdout: 'pipe',
  });
  let isLate = false;
  const timer = setTimeout(() => {
    isLate = true;
    child.kill('SIGKILL');
  }, OPERATION_MS);
  const written = new Response(child.stdout).text();
  let progress = '';
  let isKilled = false;
  const isRunning = () => child.exitCode === null && child.signalCode === null;
  try {
    for await (const text of child.stderr.pipeThrough(new TextDecoderStream())) {
      progress += text;
      if (interruption !== undefined && !isKilled && progress.includes(interruption.once)) {
        isKilled = true;
        await interruption.meanwhile?.(isRunning);
        child.kill('SIGKILL');
      }
    }
    await child.exited;
  } finally {
    clearTimeout(timer);
    child.kill('SIGKILL');
    await child.exited;
  }
  const { exitCode } = child;
  const output = await written;
  if (isLate) {
    throw new VerificationRefusal('harness.operation-timeout', `${args.join(' ')} did not end in time.`, {
      detail: progress,
    });
  }
  if (interruption !== undefined && !isKilled) {
    throw new VerificationRefusal('harness.not-interrupted', `The run ended before it said ${interruption.once}.`, {
      detail: `${progress}${output}`,
    });
  }
  return {
    exitCode: isKilled ? null : exitCode,
    output: (output === '' ? {} : parseJsonText(output, 'harness.unreadable-answer', 'The answer')) as Run['output'],
    progress,
  };
};

const alterFile = async (file: string, change: (content: string) => string): Promise<void> => {
  await writeFile(file, change(await readFile(file, 'utf8')));
};

const newestReceipt = async ({ directory }: Copy, packet: string): Promise<string> => {
  const names = (await readdir(path.join(directory, REGISTER, 'receipts'))).filter((name) => name.startsWith(packet));
  return path.join(directory, REGISTER, 'receipts', names.sort().at(-1) ?? '');
};

const packetIn = ({ output }: Run, packet: string): Readonly<Record<string, JsonValue>> =>
  ((output.packets ?? []) as unknown as Record<string, JsonValue>[]).find(({ id }) => id === packet) ?? {};

const RUN = ['verify', 'H0', '--record'];
const DONE = ['H0.clean-reconstruction', 'H0.closed-inventory', 'H0.rejects-unpinned-reference'];

const untilDirectoryExists = async (parent: string, isRunning: () => boolean): Promise<void> => {
  while ((await readdir(parent)).length === 0) {
    if (!isRunning()) {
      throw new VerificationRefusal('harness.not-interrupted', 'The run ended before its next check began.');
    }
    await Bun.sleep(5);
  }
};

const resumesInterruptedRun: Check = {
  id: 'H6.resumes-interrupted-run',
  kind: 'requirement',
  run: async (context) => {
    const copy = await makeCopy(context);
    // In the middle of the next check, which has a directory of its own by then.
    const meanwhile = (isRunning: () => boolean) => untilDirectoryExists(copy.temporary, isRunning);
    await operate(copy, RUN, { meanwhile, once: `pass    ${DONE.at(-1)}` });
    const left = (await readdir(copy.temporary)).length;
    const { exitCode, output, progress } = await operate(copy, RUN);
    const receipt = JSON.parse(await readFile(await newestReceipt(copy, 'H0'), 'utf8')) as {
      readonly execution: { readonly checks: readonly unknown[]; readonly resumedChecks: JsonValue };
    };
    const status = packetIn(await operate(copy, ['status']), 'H0');
    const observed = {
      again: DONE.filter((id) => progress.includes(id)),
      checks: receipt.execution.checks.length,
      exitCode,
      // The killed check could not remove its directory. The next run did.
      left: [left, (await readdir(copy.temporary)).length],
      resumed: output.resumed ?? null,
      resumedChecks: receipt.execution.resumedChecks,
      state: status.state ?? null,
    };
    const expected = {
      again: [],
      checks: 5,
      exitCode: 0,
      left: [1, 0],
      resumed: DONE,
      resumedChecks: DONE,
      state: 'passed',
    };
    return Bun.deepEquals(observed, expected)
      ? passed('resume.continues', observed)
      : failed('resume.starts-over', { expected, observed });
  },
  timeoutMs: CHECK_MS,
};

const REJECTED = /not resumed \(([^,)]+)(?:, ([^)]+))?\)/;

/** What a run said of the evidence it was left. */
const rejectionsIn = ({ progress }: Run): Rejection[] => {
  const [, code = '', identity] = REJECTED.exec(progress) ?? [];
  return [identity === undefined ? { code } : { code, identity }];
};

/** The same, of a run that is stopped as soon as it has said so. */
const rejectedBy = async (copy: Copy, args: readonly string[]): Promise<Rejection[]> =>
  rejectionsIn(await operate(copy, args, { once: 'not resumed (' }));

const refusalIn = ({ output }: Run): Rejection[] => (typeof output.code === 'string' ? [{ code: output.code }] : []);

const rejectsStaleEvidence: Check = {
  id: 'H6.rejects-stale-evidence',
  kind: 'challenge',
  run: async (context) => {
    const copy = await makeCopy(context);
    const journal = path.join(copy.directory, JOURNAL);
    const module = path.join(copy.directory, LOCATION, 'packets/h0.ts');
    const code = await readFile(module, 'utf8');
    let second: Rejection[] = [];
    await operate(copy, RUN, {
      meanwhile: async () => {
        second = refusalIn(await operate(copy, RUN));
      },
      once: `pass    ${DONE[0]}`,
    });
    const interrupted = await readFile(journal, 'utf8');
    const outcomes: { readonly expected: Expected; readonly fault: string; readonly observed: Rejection[] }[] = [
      { expected: { code: 'register.busy' }, fault: 'second run of the same register', observed: second },
    ];

    await writeFile(module, `${code}\n// Decides something else.\n`);
    const again = await operate(copy, RUN);
    outcomes.push(
      {
        expected: { code: 'resume.stale', identity: 'H0' },
        fault: 'verifier altered since the interruption',
        observed: rejectionsIn(again),
      },
      {
        expected: { code: 'made again', identity: DONE[0] ?? '' },
        fault: 'answers that are refused and used all the same',
        observed: [
          Bun.deepEquals(again.output.resumed, []) && again.progress.includes(`pass    ${DONE[0]}`)
            ? { code: 'made again', identity: DONE[0] ?? '' }
            : { code: 'taken over', identity: String(again.output.resumed) },
        ],
      },
    );
    await writeFile(module, code);

    await writeFile(journal, interrupted.replace('"verdict":"pass"', '"verdict":"fail"'));
    outcomes.push({
      expected: { code: 'resume.altered' },
      fault: 'answers altered since the interruption',
      observed: await rejectedBy(copy, RUN),
    });

    await writeFile(journal, interrupted);
    outcomes.push({
      expected: { code: 'resume.other-command', identity: 'bun run verification verify --record H0' },
      fault: 'answers to another question',
      observed: await rejectedBy(copy, ['verify', 'H0', '--fast']),
    });

    await writeFile(journal, interrupted);
    await operate(copy, RUN);
    const before = packetIn(await operate(copy, ['status']), 'H0');
    if (before.state !== 'passed') {
      throw new VerificationRefusal('harness.receipt-missing', 'The receipt to alter does not hold to begin with.');
    }
    await writeFile(module, `${code}\n// Decides something else.\n`);
    const { moved, state } = packetIn(await operate(copy, ['status']), 'H0');
    outcomes.push({
      expected: { code: 'stale', identity: 'verifierSha256' },
      fault: 'receipt of another verifier',
      observed: [{ code: String(state), identity: String(moved) }],
    });
    await writeFile(module, code);

    await alterFile(await newestReceipt(copy, 'H0'), (text) =>
      alterOnce(text, '"all-checks-passed"', '"all-checks-reviewed"'),
    );
    outcomes.push({
      expected: { code: 'register.receipt-altered' },
      fault: 'receipt edited by hand',
      observed: refusalIn(await operate(copy, ['status'])),
    });
    return judgeChallenges(outcomes);
  },
  timeoutMs: CHECK_MS,
};

/** One fault of the product, and the one line of the harness that a port could change to have it pass. */
const FAULT = 'feed-stale-one-millisecond-early';
const WEAKENED = {
  file: `${LOCATION}/scenarios/quota-window-coverage.ts`,
  from: 'STORED_FEED, FIFTEEN_MINUTES_AFTER)',
  to: 'STORED_FEED, AFTER_THE_LAST)',
} as const;
/** A file of its own: which files the product has is not for the harness to know. */
const PRODUCT = 'packages/changed-by-the-candidate/index.ts';

const protectsExpectations: Check = {
  id: 'H6.protects-expectations',
  kind: 'challenge',
  run: async (context) => {
    const mutation = MUTATIONS.find(({ id }) => id === FAULT);
    if (mutation === undefined) {
      throw new VerificationRefusal('control.unknown-fault', `There is no deliberate fault ${FAULT}.`);
    }
    // Built here if it has to be: that takes longer than an operation of a copy may.
    await context.webTree();
    const reviewed = await makeCopy(context);
    const candidate = { ...reviewed, directory: path.join(context.temporaryDirectory, 'candidate') };
    await git(reviewed.directory, 'worktree', 'add', '--quiet', '--detach', candidate.directory);
    await symlink(path.join(context.repository, 'node_modules'), path.join(candidate.directory, 'node_modules'));
    const guard = (revision: string): Promise<Run> => operate(reviewed, ['guard', revision]);

    await alterFile(path.join(candidate.directory, WEAKENED.file), (text) =>
      alterOnce(text, WEAKENED.from, WEAKENED.to),
    );
    const weakened = await commit(candidate.directory, 'Asks an easier question');
    const alone = await guard(weakened);
    await mkdir(path.dirname(path.join(candidate.directory, PRODUCT)), { recursive: true });
    await writeFile(path.join(candidate.directory, PRODUCT), 'export const answer = 42;\n');
    const mixed = await commit(candidate.directory, 'Changes the product as well');

    const believed = await operate(candidate, ['control', FAULT]);
    if (believed.exitCode !== 0 || alone.exitCode !== 0 || alone.output.kind !== 'verifier') {
      throw new VerificationRefusal(
        'harness.nothing-weakened',
        'The easier question hides nothing, so nothing is shown.',
      );
    }
    const control = await operate(reviewed, ['control', FAULT]);
    const refused = await guard(mixed);
    await alterFile(path.join(reviewed.directory, WEAKENED.file), (text) => `${text}\n`);
    const altered = await guard(mixed);
    return judgeChallenges([
      {
        expected: rejectionsExpectedOf(mutation),
        fault: 'product fault that passes by the expectations of its own branch',
        observed: control.exitCode === 1 ? (control.output.observed as unknown as Rejection[]) : [],
      },
      {
        expected: { code: 'protection.mixed-change' },
        fault: 'easier question beside a change of the product',
        observed: refused.exitCode === 1 ? refusalIn(refused) : [],
      },
      {
        expected: { code: 'protection.verifier-altered' },
        fault: 'guard that is not the reviewed one',
        observed: altered.exitCode === 2 ? refusalIn(altered) : [],
      },
    ]);
  },
  timeoutMs: CHECK_MS,
};

export const h6 = definePacket(import.meta.path, [resumesInterruptedRun, rejectsStaleEvidence, protectsExpectations]);
