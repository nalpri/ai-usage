import { afterAll, describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Component } from 'svelte';
import { createServer } from 'vite';
import type { NoticeProps } from './notice';

/**
 * What a server render of `Notice` shows: both live containers are always there, empty when there is
 * nothing to say, and only the message goes inside them. Hiding by itself, the button sizes and the
 * floating box run in the browser fixture (`controls.browser.ts`).
 */
const repositoryDirectory = fileURLToPath(new URL('../../../../../', import.meta.url));
const viteServer = await createServer({
  appType: 'custom',
  configFile: false,
  optimizeDeps: { exclude: ['svelte'], noDiscovery: true },
  plugins: [svelte()],
  resolve: { conditions: ['svelte'], dedupe: ['svelte'] },
  root: repositoryDirectory,
  server: { hmr: false, middlewareMode: true, ws: false },
  ssr: { noExternal: true },
});
afterAll(() => viteServer.close());

const [fixtureModule, rendererModule] = await Promise.all([
  viteServer.ssrLoadModule('/packages/design-system/src/svelte/passive/notice.fixture.svelte'),
  viteServer.ssrLoadModule('svelte/server'),
]);
const fixture = Reflect.get(fixtureModule, 'default') as Component;
const render = Reflect.get(rendererModule, 'render') as (component: Component) => { body: string };
const html = render(fixture).body.replaceAll(/<!--[^>]*-->/g, '');

const TEST_ID_PATTERN = /data-testid="([^"]+)"/g;
const ACTION_BUTTON_PATTERN = /<button[^>]*>Undo synthetic change<\/button>/;
const DISMISS_BUTTON_PATTERN = /<button[^>]*aria-label="Dismiss notification"[^>]*>/;
/** One element holding the action, then the dismiss button, and nothing else. */
const CONTROL_GROUP_PATTERN =
  /<div [^>]*>\s*<button[^>]*>\s*Undo synthetic change\s*<\/button>\s*<button[^>]*aria-label="Dismiss notification"[^>]*>\s*<span aria-hidden="true">×<\/span>\s*<\/button>\s*<\/div>/;
const sections = new Map<string, string>();
const testIds = [...html.matchAll(TEST_ID_PATTERN)];
for (const [index, match] of testIds.entries()) {
  const [, id] = match;
  const next = testIds[index + 1];
  sections.set(id ?? '', html.slice(match.index, next === undefined ? html.length : next.index));
}

const section = (id: string): string => {
  const found = sections.get(id);
  if (found === undefined) {
    throw new Error(`The notice fixture has no section ${id}`);
  }
  return found;
};

/** The inner HTML of every element carrying `role`, in document order. */
const liveContents = (markup: string, role: 'alert' | 'status'): string[] =>
  [...markup.matchAll(new RegExp(`<p [^>]*role="${role}"[^>]*>(.*?)</p>`, 'g'))].map(([, inner]) => inner ?? '');

describe('Notice during SSR', () => {
  test('with no message both live containers render, empty', () => {
    const empty = section('notice-empty');
    expect(liveContents(empty, 'status')).toEqual(['']);
    expect(liveContents(empty, 'alert')).toEqual(['']);
    expect(empty).toContain('aria-live="polite"');
    expect(empty).not.toContain('<button');
  });

  test('an error is written into the alert container only', () => {
    const error = section('notice-error');
    expect(liveContents(error, 'alert')).toEqual(['Synthetic failure.']);
    expect(liveContents(error, 'status')).toEqual(['']);
  });

  test('success and info are written into the polite status container only', () => {
    for (const [id, message] of [
      ['notice-success', 'Synthetic save finished.'],
      ['notice-info', 'Synthetic work in progress.'],
    ] as const) {
      expect(liveContents(section(id), 'status')).toEqual([message]);
      expect(liveContents(section(id), 'alert')).toEqual(['']);
    }
  });

  test('the action, the dismiss button and the details sit outside both live containers', () => {
    const controls = section('notice-controls');
    expect(liveContents(controls, 'status')).toEqual(['Synthetic change made.']);
    expect(liveContents(controls, 'alert')).toEqual(['']);
    expect(controls).toContain('data-synthetic-notice');
    expect(controls).toMatch(ACTION_BUTTON_PATTERN);
    expect(controls).toMatch(DISMISS_BUTTON_PATTERN);
    expect(controls).toContain('<li>Synthetic detail</li>');
  });

  test('the action and the dismiss button form one control group', () => {
    expect(section('notice-controls')).toMatch(CONTROL_GROUP_PATTERN);
  });

  test('a notice that hides by itself and a floating notice keep empty containers while there is nothing to say', () => {
    expect(liveContents(section('notice-auto-hide'), 'status')).toEqual(['']);
    expect(liveContents(section('notice-floating-empty'), 'status')).toEqual(['']);
  });

  test('a notice with an action cannot also hide by itself', () => {
    const accepted: NoticeProps = { autoHideMs: 5000, message: 'Synthetic refresh finished.', tone: 'success' };
    // @ts-expect-error a notice with an action stays until it is replaced or dismissed
    const refused: NoticeProps = {
      action: { label: 'Undo', onAction: () => undefined },
      autoHideMs: 5000,
      message: 'Synthetic change made.',
      tone: 'success',
    };
    expect([accepted.autoHideMs, refused.action?.label]).toEqual([5000, 'Undo']);
  });
});
