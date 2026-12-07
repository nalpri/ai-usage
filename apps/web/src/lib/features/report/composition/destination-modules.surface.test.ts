import { describe, expect, spyOn, test } from 'bun:test';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { plugin } from 'bun';
import { compileModule } from 'svelte/compiler';

const NAMESPACE = 'destination-modules-client';
const NAMESPACED = new RegExp(`^${NAMESPACE}:`, 'u');
const ANY_PATH = /.*/u;
const FIXTURE = fileURLToPath(new URL('./destination-modules.fixture.svelte.ts', import.meta.url));
const RELATIVE_IMPORT = /from\s*(['"])(\.{1,2}\/[^'"]+)\1/gu;
const SVELTE_IMPORT = /from\s*(['"])svelte\1/gu;
const SERVER_ENTRY = /index-server\.js$/u;

/** Bun resolves `svelte` to its server entry; the client one owns `flushSync` as a browser sees it. */
const svelteServerEntry = fileURLToPath(import.meta.resolve('svelte'));
if (!SERVER_ENTRY.test(svelteServerEntry)) {
  throw new Error(`Expected the svelte server entry, got ${svelteServerEntry}.`);
}
const svelteClientEntry = svelteServerEntry.replace(SERVER_ENTRY, 'index-client.js');

// The fixture and every rune module it reaches (`*.svelte.ts`) are compiled for the client under their
// own namespace, so `$state`, `$derived` and `$effect` behave as they do in the browser, in module
// instances of their own (another test file of the same run may load them as plain TypeScript).
plugin({
  name: 'destination modules rune modules (client)',
  setup(build) {
    build.onResolve({ filter: NAMESPACED }, ({ path: specifier }) => ({
      namespace: NAMESPACE,
      path: specifier.slice(NAMESPACE.length + 1),
    }));
    build.onLoad({ filter: ANY_PATH, namespace: NAMESPACE }, async ({ path: file }) => {
      const source = await Bun.file(file).text();
      const stripped = new Bun.Transpiler({ loader: 'ts' }).transformSync(source);
      const { js } = compileModule(stripped, { filename: file, generate: 'client' });
      return {
        contents: js.code
          .replace(SVELTE_IMPORT, `from ${JSON.stringify(svelteClientEntry)}`)
          .replace(RELATIVE_IMPORT, (_match, _quote: string, specifier: string) => {
            // A namespaced module resolves no relative import: each becomes absolute, and a rune module
            // (`*.svelte.ts`) joins the namespace.
            const resolved = path.resolve(path.dirname(file), specifier);
            if (resolved.endsWith('.svelte') && existsSync(`${resolved}.ts`)) {
              return `from ${JSON.stringify(`${NAMESPACE}:${resolved}.ts`)}`;
            }
            return `from ${JSON.stringify(existsSync(`${resolved}.ts`) ? `${resolved}.ts` : resolved)}`;
          }),
        loader: 'js',
      };
    });
  },
});

const { mountDestinationSurface, mountSyntheticDestinationRead } = (await import(
  `${NAMESPACE}:${FIXTURE}`
)) as typeof import('./destination-modules.fixture.svelte');

const bootstrapFailure = new Error('the bootstrap refused');
const MODULE_ANSWERED = 'Report view is temporarily unavailable.';
const MODULE_RETRY_FAILED = 'Report view is temporarily unavailable. Retry failed. Try again.';
const destinationFailure = new Error('the destination read refused');

type ModuleState = 'failed' | 'keeps failing' | 'loaded';
type Region = 'module' | 'refusal';

const cells = (['loaded', 'failed', 'keeps failing'] as const).flatMap((module) =>
  ([null, destinationFailure] as const).flatMap((destination) =>
    ([null, bootstrapFailure] as const).flatMap((bootstrap) =>
      (['refusal', 'module'] as const).map((pressed) => ({ bootstrap, destination, module, pressed })),
    ),
  ),
);

const cellName = (cell: {
  bootstrap: Error | null;
  destination: Error | null;
  module: ModuleState;
  pressed: Region;
}): string =>
  `module ${cell.module}, read ${cell.destination ? 'failed' : 'ok'}, bootstrap ${cell.bootstrap ? 'failed' : 'ok'}, ${cell.pressed} Retry`;

describe('a report destination whose module and reads can fail', () => {
  for (const cell of cells) {
    test(cellName(cell), async () => {
      const surface = await mountDestinationSurface(cell);
      try {
        // What is shown: the refusal region names the first failing read; the module failure is its own.
        const refusal = cell.bootstrap ?? cell.destination;
        const module = cell.module === 'loaded' ? null : 'breakdown';
        expect(surface.shown).toEqual({ module, refusal });
        const before = surface.asked;

        const pressed = await surface.press(cell.pressed);
        // A Retry exists only beside the failure it answers.
        expect(pressed).toBe(cell.pressed === 'module' ? module !== null : refusal !== null);
        if (!pressed) {
          expect(surface.asked).toEqual(before);
          return;
        }

        if (cell.pressed === 'refusal') {
          // The data Retry asks the read the region names, never the module.
          expect(surface.asked).toEqual({
            bootstrap: before.bootstrap + (cell.bootstrap ? 1 : 0),
            destination: before.destination + (cell.bootstrap ? 0 : 1),
            module: before.module,
          });
          // The module failure stays the same mounted region at every render.
          expect(surface.renders.every((render) => render.module === module)).toBe(true);
          expect(surface.shown).toEqual({ module, refusal });
          return;
        }

        // The module Retry asks the module again, never a read.
        expect(surface.asked).toEqual({ ...before, module: before.module + 1 });
        // The refusal region stays at every render, and the module failure stays while its load runs.
        expect(surface.renders.every((render) => render.refusal === refusal)).toBe(true);
        const after = cell.module === 'keeps failing' ? 'breakdown' : null;
        expect(surface.renders.every((render) => render.module === 'breakdown' || render.module === after)).toBe(true);
        expect(surface.renders.filter((render) => render.module === null).length).toBeLessThanOrEqual(1);
        expect(surface.shown).toEqual({ module: after, refusal });
        expect(surface.loadedBreakdown).toBe(after === null ? 'breakdown module' : undefined);
        // Every module Retry ends announced: answered (the region leaves), or failed (the region says so).
        expect(surface.announced).toBe(after === null ? MODULE_ANSWERED : MODULE_RETRY_FAILED);
      } finally {
        surface.dispose();
      }
    });
  }

  test('asks the destination read at every press while its module keeps failing', async () => {
    const surface = await mountDestinationSurface({
      bootstrap: null,
      destination: destinationFailure,
      module: 'keeps failing',
    });
    try {
      for (const press of [1, 2, 3]) {
        await surface.press('refusal');
        expect(surface.asked.destination).toBe(press);
      }
      expect(surface.asked.module).toBe(1);
      await surface.press('module');
      expect(surface.asked).toEqual({ bootstrap: 0, destination: 3, module: 2 });
      expect(surface.shown).toEqual({ module: 'breakdown', refusal: destinationFailure });
    } finally {
      surface.dispose();
    }
  });
});

// While a destination commits, the view on screen is still the previous one: a failed module that blocks
// it is shown with its Retry, whichever view the reader asked for since.
const viewSwitches = [
  { asked: 'sessions', breakdown: 'keeps failing', retried: { breakdown: 1, sessions: 0 }, sessions: 'loaded' },
  {
    asked: 'sessions',
    breakdown: 'keeps failing',
    retried: { breakdown: 1, sessions: 1 },
    sessions: 'keeps failing',
  },
  { asked: 'overview', breakdown: 'keeps failing', retried: { breakdown: 1, sessions: 0 }, sessions: 'loaded' },
  { asked: 'sessions', breakdown: 'loaded', retried: { breakdown: 0, sessions: 1 }, sessions: 'keeps failing' },
] as const;

describe('a report destination switching views while a module fails', () => {
  for (const cell of viewSwitches) {
    test(`Analysis on screen with its module ${cell.breakdown}, the reader asks ${cell.asked} (Sessions module ${cell.sessions})`, async () => {
      const surface = await mountDestinationSurface({
        bootstrap: null,
        destination: null,
        module: cell.breakdown,
        sessionsModule: cell.sessions,
      });
      try {
        await surface.navigate({ requested: cell.asked, shown: 'breakdown' });
        // The module failure is shown: the one the reader asked for first, else the one on screen.
        const askedFails = cell.asked === 'sessions' && cell.sessions === 'keeps failing';
        expect(surface.shown.module).toBe(askedFails ? 'sessions' : 'breakdown');
        const before = { breakdown: surface.asked.module, sessions: surface.askedSessions };
        expect(await surface.press('module')).toBe(true);
        // One press asks again every failed module the region stands for, and never a read.
        expect({
          breakdown: surface.asked.module - before.breakdown,
          sessions: surface.askedSessions - before.sessions,
        }).toEqual(cell.retried);
        expect(surface.asked.destination).toBe(0);
        // They keep failing: the region stays at every render.
        expect(surface.renders.every((render) => render.module !== null)).toBe(true);
      } finally {
        surface.dispose();
      }
    });
  }
});

// The synthetic destination's refusal region over its response fixture: one mounted element while a
// failure exists, through a held Retry and a Retry that fails again.
describe('the synthetic destination read refused, then retried', () => {
  const refused = 'The report request is temporarily unavailable.';
  const refusedAgain = `${refused} Retry failed. Try again.`;

  test('a held Retry that fails again keeps the refusal at every render and says the Retry failed', async () => {
    const read = await mountSyntheticDestinationRead({ answers: ['refuse'] });
    try {
      expect(read.shown).toEqual({ failure: refused, module: null, pending: false });
      read.hold();
      const request = await read.press();
      // While the Retry is held: the same refusal, busy from its own request.
      expect(read.shown).toEqual({ failure: refused, module: null, pending: true });
      await read.release();
      await request.settled;
      expect(read.renders.every((render) => render.failure !== null)).toBe(true);
      expect(read.shown).toEqual({ failure: refusedAgain, module: null, pending: false });
      expect(read.asked).toBe(2);
      expect(read.rendered).toBe(0);
      // The refusal is an expected failure: the report path receives it and keeps it off the error log.
      expect(read.reported).toHaveLength(2);
    } finally {
      read.dispose();
    }
  });

  test('two Retries in a row that fail again each change the announced refusal', async () => {
    const read = await mountSyntheticDestinationRead({ answers: ['refuse', 'refuse'] });
    try {
      await (await read.press()).settled;
      expect(read.shown).toEqual({ failure: refusedAgain, module: null, pending: false });
      read.hold();
      const request = await read.press();
      // The second Retry drops only its predecessor's "Retry failed": the region stays, its text changes.
      expect(read.shown).toEqual({ failure: refused, module: null, pending: true });
      await read.release();
      await request.settled;
      expect(read.shown).toEqual({ failure: refusedAgain, module: null, pending: false });
      expect(read.renders.every((render) => render.failure !== null)).toBe(true);
      expect(read.asked).toBe(3);
    } finally {
      read.dispose();
    }
  });

  test('a Retry that answers clears the refusal only when the read answers', async () => {
    const read = await mountSyntheticDestinationRead({ answers: ['answer'] });
    try {
      read.hold();
      const request = await read.press();
      expect(read.shown).toEqual({ failure: refused, module: null, pending: true });
      await read.release();
      await request.settled;
      expect(read.shown).toEqual({ failure: null, module: null, pending: false });
      expect(read.rendered).toBe(1);
      expect(read.renders.filter((render) => render.failure === null).length).toBeGreaterThan(0);
    } finally {
      read.dispose();
    }
  });

  test('a Retry with no refusal asks nothing', async () => {
    const read = await mountSyntheticDestinationRead({ answers: ['answer'] });
    try {
      await (await read.press()).settled;
      await read.press();
      expect(read.asked).toBe(2);
      expect(read.shown).toEqual({ failure: null, module: null, pending: false });
    } finally {
      read.dispose();
    }
  });
});

// A module Retry that leaves the module failed is a failed Retry for the region, in both destinations; the
// chunk failure is an expected, named failure, never reported as a defect.
describe('a module Retry that fails again', () => {
  const unexpected = (): { readonly calls: () => number; readonly restore: () => void } => {
    const consoleError = spyOn(console, 'error').mockImplementation(() => undefined);
    const reportError = globalThis.reportError;
    let reported = 0;
    globalThis.reportError = () => {
      reported += 1;
    };
    return {
      calls: () => consoleError.mock.calls.length + reported,
      restore: () => {
        consoleError.mockRestore();
        globalThis.reportError = reportError;
      },
    };
  };

  for (const destination of [null, destinationFailure] as const) {
    test(`live destination, read ${destination ? 'failed' : 'ok'}: the region says the Retry failed`, async () => {
      const report = unexpected();
      const surface = await mountDestinationSurface({ bootstrap: null, destination, module: 'keeps failing' });
      try {
        expect(await surface.press('module')).toBe(true);
        expect(surface.announced).toBe(MODULE_RETRY_FAILED);
        expect(surface.renders.every((render) => render.module === 'breakdown')).toBe(true);
        expect(surface.shown).toEqual({ module: 'breakdown', refusal: destination });
        expect(report.calls()).toBe(0);
      } finally {
        surface.dispose();
        report.restore();
      }
    });

    test(`synthetic destination, read ${destination ? 'failed' : 'ok'}: the region says the Retry failed`, async () => {
      const report = unexpected();
      const surface = await mountSyntheticDestinationRead({
        answers: destination ? [] : ['answer'],
        module: 'keeps failing',
      });
      try {
        if (!destination) {
          await (await surface.press()).settled;
        }
        const refusal = destination ? 'The report request is temporarily unavailable.' : null;
        expect(surface.shown).toEqual({ failure: refusal, module: 'breakdown', pending: false });
        expect(await surface.pressModule()).toBe(MODULE_RETRY_FAILED);
        expect(surface.renders.every((render) => render.module === 'breakdown' && render.failure === refusal)).toBe(
          true,
        );
        expect(report.calls()).toBe(0);
      } finally {
        surface.dispose();
        report.restore();
      }
    });
  }
});
