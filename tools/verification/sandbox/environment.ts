import { homedir } from 'node:os';
import { VerificationRefusal } from '../refusal';
import { CLOCK_VARIABLE, uptimeMs } from './clock';

export interface Clock {
  /** What the wall clock shows when the step starts. */
  readonly at: string;
  readonly mode: 'advancing' | 'frozen';
}

/** Paths as every process of a sandbox sees them. */
export const INNER = {
  bun: '/runtime/bun',
  effects: '/effects',
  home: '/work/home',
  product: '/product',
  temporary: '/work/tmp',
  tools: '/tools',
  verifier: '/verify',
  work: '/work',
  zones: '/usr/share/zoneinfo',
} as const;

/** Where one sandbox puts the product and its home. Two implementations run at different places on purpose. */
export interface Layout {
  readonly home: string;
  readonly product: string;
}

export const DEFAULT_LAYOUT: Layout = { home: INNER.home, product: INNER.product };

/** Bun's own cache of transpiled sources: neither product state nor evidence. */
export const TRANSPILER_CACHE = 'tmp/transpiler';
/**
 * Where a process that is to be killed keeps its log, relative to the working directory. It may leave a lock there that
 * the next one would wait for by the wall clock, which stands still.
 */
export const INTERRUPTED_LOG = 'tmp/interrupted-log';

/** The names a scenario may set. Anything else, a credential above all, is refused rather than forwarded. */
const ALLOWED_NAMES = new Set([
  'AI_USAGE_CLAUDE_EXECUTABLE',
  'AI_USAGE_CODEX_EXECUTABLE',
  'AI_USAGE_DATABASE_PATH',
  'AI_USAGE_ENGINE_PORT',
  'AI_USAGE_ENGINE_STATE_DIR',
  'AI_USAGE_HOME',
  'AI_USAGE_LOG_DIR',
  'AI_USAGE_ROOT_DIR',
  'AI_USAGE_TEMP_ROOT',
  'CODEX_HOME',
  'LOG_FORMAT',
  'LOG_LEVEL',
  'NODE_ENV',
  'NO_COLOR',
  'PORT',
  'TZ',
  'VERIFICATION_INTERRUPTION',
]);

/** Milliseconds of an instant written exactly as `2026-07-15T10:00:00.000Z`. */
export const assertCanonicalInstant = (at: string): number => {
  const epochMs = Date.parse(at);
  if (!(Number.isSafeInteger(epochMs) && epochMs >= 0 && new Date(epochMs).toISOString() === at)) {
    throw new VerificationRefusal('fixture.invalid-instant', `${JSON.stringify(at)} is not a canonical UTC instant.`);
  }
  return epochMs;
};

const clockSpec = ({ at, mode }: Clock): string => {
  const epochMs = assertCanonicalInstant(at);
  return mode === 'frozen' ? `frozen:${epochMs}` : `advancing:${epochMs}:${uptimeMs()}`;
};

/** Variables naming a coding tool. They may only select a fake. */
const EXECUTABLE_VARIABLE = /_EXECUTABLE$/;
const FAKE_EXECUTABLE = /^\/tools\/[a-z][a-z0-9-]*$/;

const assertEntry = (name: string, value: string): void => {
  if (!ALLOWED_NAMES.has(name)) {
    throw new VerificationRefusal('environment.not-allowlisted', `A scenario may not set ${name}.`);
  }
  if (EXECUTABLE_VARIABLE.test(name) && !FAKE_EXECUTABLE.test(value)) {
    throw new VerificationRefusal('provider.real-forbidden', `${name} must name a fake tool.`);
  }
  if (value.includes(homedir())) {
    throw new VerificationRefusal('environment.host-path', `${name} names a path of the operator's home.`);
  }
};

/** The whole environment of a sandboxed process, built from nothing: the runner's own is never inherited. */
export const sandboxEnvironment = (
  scenario: Readonly<Record<string, string>>,
  clock: Clock | undefined,
  home: string = INNER.home,
): Record<string, string> => {
  for (const [name, value] of Object.entries(scenario)) {
    assertEntry(name, value);
  }
  return {
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: `${INNER.work}/${TRANSPILER_CACHE}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    HOME: home,
    LANG: 'C.UTF-8',
    PATH: `${INNER.tools}:/runtime`,
    TMPDIR: INNER.temporary,
    TZDIR: INNER.zones,
    XDG_CACHE_HOME: `${home}/.cache`,
    XDG_CONFIG_HOME: `${home}/.config`,
    XDG_DATA_HOME: `${home}/.local/share`,
    XDG_STATE_HOME: `${home}/.local/state`,
    ...(clock === undefined
      ? {}
      : { BUN_OPTIONS: `--preload=${INNER.verifier}/clock.ts`, [CLOCK_VARIABLE]: clockSpec(clock) }),
    ...scenario,
  };
};
