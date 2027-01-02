import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { environmentIn, freePort, Processes } from '../processes';
import { verificationCandidateDirectory } from '../programs';
import { storeAt } from '../store';
import { CODEX_LOG, CODEX_MODE, GH_LOG, PULL_REQUESTS } from './clients/said';
import { waitForFirstCollection } from './collection-sources';
import { writeClaudeHistory, writeCodexHistories, writeDesktopSessions, writeRepository } from './histories';
import { seedCampaignContinuity } from './long-campaign';
import {
  claudeAllowance,
  codexAllowance,
  moveCodexToReviewedCheckout,
  nativeCodex,
  nativeReviewSettings,
  reviewSettings,
  writeReviewedCheckout,
} from './reviews';
import { SESSION_SCROLL_EXPECTED_COUNT } from './session-scroll-fixture';

/**
 * A machine whose engine collects what the clients left in its home, and publishes the report that its web server shows.
 * Nothing wrote into its store before. For both programs it is noon on 3 July 2026 when they start, and the time goes on
 * from there, so that the histories are always as old as the tests expect.
 */

/** What is in the home. */
export type Profile =
  /** Claude Code, 205 Sessions of Codex, and the list of Claude Desktop. */
  | 'histories'
  /** The same, and Claude Code makes reviews. */
  | 'reviews'
  /** The same, and so does Codex. */
  | 'codex-reviews'
  /** The same with the Codex of the host, and the time of the host. Nobody runs it without naming that Codex. */
  | 'native-codex'
  /** 5,000 Sessions of Codex. */
  | 'many-sessions'
  /** A campaign of Codex with 360 children, and other Sessions. */
  | 'long-campaign';

export const NOW = new Date('2026-07-03T12:00:00.000Z');
export const MACHINE = { id: 'production-e2e-machine', label: 'Production fixture machine' } as const;

const SESSIONS: Readonly<Record<Profile, number>> = {
  'codex-reviews': 205,
  histories: 205,
  'long-campaign': 2,
  'many-sessions': SESSION_SCROLL_EXPECTED_COUNT,
  'native-codex': 205,
  reviews: 205,
};
/** What no machine of a test has: an account of a provider, and a Jira. */
const WITHOUT_ACCOUNT = ['claude.usage-limits', 'codex.usage-limits', 'opencode.usage-limits', 'jira.issues'];
const DISCOVERED = {
  isDraft: false,
  number: 77,
  repository: { nameWithOwner: 'fixture/discovered' },
  title: 'Discovered fixture pull request',
  updatedAt: '2026-07-03T11:00:00Z',
  url: 'https://github.com/fixture/discovered/pull/77',
};

/** The clock that the programs of a verification candidate take: the time that it is now, and what the host counts now. */
const clockAt = async (now: Date): Promise<string> => {
  const [uptime = ''] = (await readFile('/proc/uptime', 'utf8')).split(' ');
  return `advancing:${now.getTime()}:${Math.round(Number(uptime) * 1000)}`;
};

export class CollectedMachine {
  readonly home: string;
  readonly origin: string;
  readonly repository: string;
  readonly #environment: Readonly<Record<string, string>>;
  readonly #processes: Processes;
  readonly #root: string;
  readonly #store: ReturnType<typeof storeAt>;

  readonly #now: Date;

  private constructor(root: string, port: number, now: Date, environment: Readonly<Record<string, string>>) {
    this.#now = now;
    this.#root = root;
    this.home = path.join(root, 'home');
    this.origin = `http://127.0.0.1:${port}`;
    this.repository = path.join(this.home, 'work/fixture');
    this.#environment = { ...environmentIn(root, port), ...environment };
    this.#store = storeAt(path.join(root, 'store/usage.sqlite'), this.#environment);
    this.#processes = new Processes(verificationCandidateDirectory(), root, this.#environment);
  }

  /** A machine whose programs run already, and whose report is the one of its home. */
  static async start(profile: Profile): Promise<CollectedMachine> {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'ai-usage-collected-')));
    const now = profile === 'native-codex' ? new Date() : NOW;
    const machine = new CollectedMachine(root, await freePort(), now, {
      AI_USAGE_VERIFICATION_CLOCK: await clockAt(now),
      // The web server tells how long it reads, for the benchmark.
      ...(profile === 'many-sessions' ? { AI_USAGE_PERF: '1' } : {}),
    });
    try {
      for (const directory of ['home/.config/ai-usage', 'installation', 'programs', 'temporary']) {
        await mkdir(path.join(root, directory), { mode: 0o700, recursive: true });
      }
      await machine.#furnish(profile);
      await machine.#startPrograms();
      return machine;
    } catch (failure) {
      await machine.dispose();
      throw failure;
    }
  }

  async dispose(): Promise<void> {
    try {
      await this.#processes.stopAll();
    } finally {
      await rm(this.#root, { force: true, recursive: true });
    }
  }

  /** The operator wrote one more pull request. */
  async writesPullRequest(pullRequest: typeof DISCOVERED): Promise<void> {
    const file = path.join(this.home, PULL_REQUESTS);
    await writeFile(file, JSON.stringify([pullRequest, ...JSON.parse(await readFile(file, 'utf8'))]));
  }

  /** What `gh` was asked, each time that it was started. */
  async ghCalls(): Promise<readonly (readonly string[])[]> {
    return await this.#noted(GH_LOG);
  }

  /** What Codex does with the next review: `success` hands in a result, `hold` goes on until it is told to stop. */
  async setCodexMode(mode: 'hold' | 'success'): Promise<void> {
    await writeFile(path.join(this.home, CODEX_MODE), mode);
  }

  /** Says whose account the Codex of the host has, and that something is left of it. The programs start again. */
  async declareNativeCodex(account: string): Promise<void> {
    await this.#processes.stopAll();
    await this.#configure(nativeReviewSettings(this.repository, this.#now, nativeCodex(), account), true);
    await this.#store([codexAllowance(MACHINE, this.#now, account)]);
    await this.#startPrograms();
  }

  /** What the app server of Codex was asked. */
  async codexRequests(): Promise<
    readonly { readonly method: string; readonly params?: { readonly model?: string } }[]
  > {
    return await this.#noted(CODEX_LOG);
  }

  async #noted<Note>(name: string): Promise<readonly Note[]> {
    const notes = (await readFile(path.join(this.home, name), 'utf8')).trim().split('\n');
    return notes.map((line) => JSON.parse(line));
  }

  async #startPrograms(): Promise<void> {
    await this.#processes.startEngine();
    await this.#processes.startWeb();
    await waitForFirstCollection(this.origin);
  }

  async #furnish(profile: Profile): Promise<void> {
    await writeRepository(this.repository);
    const rollout = await writeCodexHistories(this.home, this.repository, SESSIONS[profile]);
    await this.#install('gh');
    await writeFile(path.join(this.home, PULL_REQUESTS), JSON.stringify([DISCOVERED]));
    await this.#link('git');
    if (profile === 'long-campaign' || profile === 'many-sessions') {
      if (profile === 'long-campaign') {
        await seedCampaignContinuity(this.home);
      }
      await this.#configure({}, false);
      return;
    }
    await writeClaudeHistory(this.home, this.repository);
    await writeDesktopSessions(this.home, this.repository, this.#now);
    if (profile === 'histories') {
      await this.#configure({}, false);
      return;
    }
    await this.#install('claude');
    await writeReviewedCheckout(this.repository);
    if (profile === 'native-codex') {
      const codex = nativeCodex();
      await this.#install('codex', 'codex-native', codex.binary, codex.home);
      await this.#configure(nativeReviewSettings(this.repository, this.#now, codex), true);
      return;
    }
    const withCodex = profile === 'codex-reviews';
    await this.#configure(reviewSettings(this.repository, NOW, withCodex), true);
    await this.#store([claudeAllowance(MACHINE, NOW)]);
    if (withCodex) {
      await this.#install('codex');
      await this.setCodexMode('success');
      await moveCodexToReviewedCheckout(this.home, this.repository, rollout);
      await this.#store([codexAllowance(MACHINE, NOW)]);
    }
  }

  async #configure(settings: Readonly<Record<string, unknown>>, canReview: boolean): Promise<void> {
    const sourcePolicies = {
      ...Object.fromEntries(WITHOUT_ACCOUNT.map((source) => [source, { enabled: false }])),
      'executors.capabilities': { enabled: canReview },
    };
    for (const [name, value] of [
      ['machine.json', MACHINE],
      ['config.json', { ...settings, sourcePolicies }],
    ] as const) {
      await writeFile(path.join(this.home, '.config/ai-usage', name), `${JSON.stringify(value)}\n`, { mode: 0o600 });
    }
  }

  /** Puts a stand-in for a client where the programs of the machine look for theirs. Nothing else is there. */
  async #install(name: 'claude' | 'codex' | 'gh', stand = name as string, ...args: readonly string[]): Promise<void> {
    const source = path.join(import.meta.dirname, 'clients', `${stand}.ts`);
    const command = [process.execPath, '--no-env-file', source, this.home, ...args]
      .map((word) => `'${word}'`)
      .join(' ');
    const program = path.join(this.#root, 'programs', name);
    await writeFile(program, `#!/bin/sh\nexec ${command} "$@"\n`);
    await chmod(program, 0o700);
  }

  /** Lets the programs of the machine have one of the host. */
  async #link(name: string): Promise<void> {
    const program = Bun.which(name);
    if (program === null) {
      throw new Error(`There is no ${name}.`);
    }
    await symlink(program, path.join(this.#root, 'programs', name));
  }
}
