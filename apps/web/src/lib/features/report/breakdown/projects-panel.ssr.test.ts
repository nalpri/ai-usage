import { afterAll, describe, expect, test } from 'bun:test';
import type { FocusedProjectGroup } from '@ai-usage/report-core/focused-report-query';
import { apiPriceMeasurement } from '@ai-usage/report-core/provenance';
import type { UsageReportProjectGroup, UsageReportProjectSource } from '@ai-usage/report-core/report-data';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import type { Component } from 'svelte';
import { createServer } from 'vite';

const LEGACY_MEASUREMENT_PATTERN = /\d+\/\d+ measured/;
const MOBILE_EMPTY_STATUS_PATTERN = /<li[^>]*><span role="status">No projects<\/span><\/li>/;

interface SvelteServerModule {
  render: (component: Component, options?: { props?: Record<string, unknown> }) => { body: string };
}

const componentFrom = (loaded: unknown): Component => {
  if (typeof loaded !== 'object' || loaded === null || !('default' in loaded) || typeof loaded.default !== 'function') {
    throw new Error('Projects panel module did not expose a Svelte component');
  }
  return loaded.default as Component;
};

const rendererFrom = (loaded: unknown): SvelteServerModule => {
  if (typeof loaded !== 'object' || loaded === null || !('render' in loaded) || typeof loaded.render !== 'function') {
    throw new Error('svelte/server did not expose render');
  }
  return loaded as SvelteServerModule;
};

const source = (
  id: string,
  machineId: string,
  machineLabel: string,
  projectName: string,
): UsageReportProjectSource => ({
  gitRemote: '',
  id,
  machineId,
  machineLabel,
  project: projectName,
  sessions: 3,
  sourcePath: `/home/alex/${projectName}`,
  tokens: 0,
});

const reportGroup = (
  id: string,
  name: string,
  grouped: boolean,
  sources: readonly UsageReportProjectSource[],
): UsageReportProjectGroup => ({
  cache: 0,
  cost: 0,
  fresh: 0,
  grouped,
  id,
  linesAdded: 0,
  linesDeleted: 0,
  name,
  priced: 0,
  sessions: 0,
  sources: [...sources],
  tokens: 0,
  tools: 0,
  turns: 0,
});

const project = (
  key: string,
  label: string,
  measuredSessions: number,
  totalSessions: number,
  linesAdded: number,
  linesDeleted: number,
): FocusedProjectGroup => ({
  cache: 0,
  cost: 0,
  fresh: 0,
  key,
  label,
  lineMeasurement: { measuredSessions, totalSessions },
  linesAdded,
  linesDeleted,
  priceMeasurement: apiPriceMeasurement({ costKnown: true, freshTokens: 0, knownCost: 0 }),
  priced: totalSessions,
  sessions: totalSessions,
  tools: 0,
  turns: 0,
  unmeasuredSessions: 0,
});

const fixtureASource = source('fixture-a|/home/alex/fixture-app', 'fixture-a', 'Fixture Machine', 'fixture-app');
const fixtureBSource = source(
  'fixture-b|/home/alex/fixture-app',
  'fixture-b',
  'Fixture Machine Secondary',
  'fixture-app',
);
const catalogue = [
  reportGroup('source:fixture-a|/home/alex/fixture-app', 'fixture-app — Fixture Machine', false, [fixtureASource]),
  reportGroup('source:fixture-b|/home/alex/fixture-app', 'fixture-app — Fixture Machine Secondary', false, [
    fixtureBSource,
  ]),
  reportGroup('group:shared', 'Shared tooling', true, [fixtureASource, fixtureBSource]),
];
const groups = [
  project(catalogue[0]!.id, catalogue[0]!.name, 1, 3, 0, 0),
  project(catalogue[1]!.id, catalogue[1]!.name, 2, 2, 860, 120),
  project(catalogue[2]!.id, catalogue[2]!.name, 0, 4, 0, 0),
];

const repositoryDirectory = new URL('../../../../../../../', import.meta.url).pathname;
const viteServer = await createServer({
  appType: 'custom',
  configFile: false,
  optimizeDeps: { exclude: ['svelte'], noDiscovery: true },
  plugins: [...svelte()],
  resolve: { conditions: ['svelte'], dedupe: ['svelte'] },
  root: repositoryDirectory,
  server: { hmr: false, middlewareMode: true, watch: null, ws: false },
  ssr: { noExternal: true },
});
afterAll(() => viteServer.close());
const [componentModule, serverModule] = await Promise.all([
  viteServer.ssrLoadModule('/apps/web/src/lib/features/report/breakdown/projects-panel.fixture.svelte'),
  viteServer.ssrLoadModule('svelte/server'),
]);
const component = componentFrom(componentModule);
const { render } = rendererFrom(serverModule);

const props = {
  disabled: false,
  generatedAt: '2026-08-09T12:00:00.000Z',
  groups,
  onProjectFilter: () => undefined,
  onSave: () => Promise.resolve(),
  payload: { projectGroupConfigs: [], projectGroups: catalogue },
  revision: 'revision-1',
};

describe('Projects breakdown render', () => {
  test('separates project and machine identity with semantic headers and line provenance', () => {
    const { body } = render(component, { props });
    const breakdownBody = body.slice(0, body.lastIndexOf('<details class='));

    expect(body).toContain('data-breakdown-panel="projects"');
    expect(body).toContain('aria-label="Find in projects"');
    expect(body.replace(/\s+/g, ' ')).toContain('>3 projects<');
    expect(body.match(/scope="col"/g)).toHaveLength(8);
    expect(body.match(/scope="row"/g)).toHaveLength(3);
    expect(body).toContain('>Lines changed</th>');
    expect(body).not.toContain('>Lines</th>');
    expect(body.match(/data-project-name/g)).toHaveLength(6);
    expect(breakdownBody).not.toContain('fixture-app — Fixture Machine');
    expect(body).toContain('>fixture-app</button>');
    expect(body).toContain('>Shared tooling</button>');
    expect(body).toContain('aria-label="Filter sessions by project fixture-app"');
    expect(body.match(/data-project-machine/g)).toHaveLength(6);
    expect(body).toContain('Fixture Machine');
    expect(body).toContain('Fixture Machine Secondary');
    expect(body).toContain('Fixture Machine · Fixture Machine Secondary');
    expect(body).toContain('data-project-lines="lower-bound"');
    expect(body).toContain('+0/-0');
    expect(body).not.toContain('≥ +0/-0');
    expect(body).toContain('1 of 3 sessions measured');
    expect(body).toContain('data-project-lines="exact"');
    expect(body).toContain('+860/-120');
    expect(body).toContain('data-project-lines="unknown"');
    expect(body.match(/data-project-lines-coverage/g)).toHaveLength(2);
    expect(body).not.toMatch(LEGACY_MEASUREMENT_PATTERN);
  });

  test('names the sessions without token counters of a project in both layouts, "—" where none is measured', () => {
    const mixed = { ...project(catalogue[0]!.id, catalogue[0]!.name, 1, 9, 0, 0), cost: 4, unmeasuredSessions: 2 };
    const mixedMeasurement = { ...mixed.priceMeasurement, knownCost: 4, state: 'measured' as const };
    const unmeasured = {
      ...project(catalogue[1]!.id, catalogue[1]!.name, 0, 3, 0, 0),
      priced: 0,
      unmeasuredSessions: 3,
    };
    const unmeasuredMeasurement = { ...unmeasured.priceMeasurement, state: 'zero' as const };
    const exact = project(catalogue[2]!.id, catalogue[2]!.name, 0, 4, 0, 0);
    const renderWith = (unmeasuredSessions: number) =>
      render(component, {
        props: {
          ...props,
          groups: [
            { ...mixed, priceMeasurement: mixedMeasurement },
            { ...unmeasured, priceMeasurement: unmeasuredMeasurement, unmeasuredSessions },
            exact,
          ],
        },
      }).body;
    const body = renderWith(3);

    // The table's sessions cell carries the bare mention; the summary list puts it after "N sessions".
    expect(body.match(/data-missing-counters="">2 of 9 sessions without token counters</g)).toHaveLength(1);
    expect(body).toContain('9 sessions · 2 of 9 sessions without token counters');
    expect(body.match(/data-missing-counters="">3 of 3 sessions without token counters</g)).toHaveLength(1);
    expect(body).toContain('3 sessions · 3 of 3 sessions without token counters');
    expect(body.match(/sessions without token counters/g)).toHaveLength(4);
    // A project with no measured session reads "—" in both layouts where a measured one would read $0.00.
    expect(body.match(/\$4\.00/g)).toHaveLength(2);
    const measured = renderWith(0);
    expect(measured).not.toContain('3 of 3 sessions without token counters');
    expect((body.match(/\$0\.00/g) ?? []).length).toBe((measured.match(/\$0\.00/g) ?? []).length - 2);
    expect((body.match(/>—</g) ?? []).length).toBe((measured.match(/>—</g) ?? []).length + 2);
  });

  test('keeps the shared empty status in desktop and mobile representations', () => {
    const { body } = render(component, { props: { ...props, groups: [] } });
    expect(body.match(/role="status"/g)).toHaveLength(2);
    expect(body).toMatch(MOBILE_EMPTY_STATUS_PATTERN);
    expect(body).toContain('No projects');
  });
});
