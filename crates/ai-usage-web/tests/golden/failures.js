/**
 * Writes `failures.json`, one item per line, from the TypeScript application:
 * `bun crates/ai-usage-web/tests/golden/failures.js`.
 *
 * It holds what the handler of `/rpc` answers, and tells the log of events, when the engine does not name this machine or
 * when the page of the public announcements is of no use. The client of the engine is the one of the application and what
 * it hears is played. The page is served on the loopback.
 */
import path from 'node:path';

import { clientOf } from './engine.js';
import { inOrpc, telling, withoutOrpc } from './orpc.js';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [
  { createWebRpcHttpHandler },
  { setMachineLabelForServer },
  { createTimelineReader },
  { executeUsageEngineCommandToCompletion },
] = await Promise.all([
  load('apps/web/src/lib/server/rpc/handler.server.ts'),
  load('apps/web/src/server/machine-label.server.ts'),
  load('apps/web/src/server/reset-timeline.server.ts'),
  load('apps/web/src/server/usage-engine-command.server.ts'),
]);

const ORIGIN = 'http://127.0.0.1:3000';
const MIB = 1024 * 1024;
const machine = { id: 'machine-one', label: 'Study desk' };

/** One that is not there is waited for, so it has no place here. */
const ENGINES = {
  'an engine that names it': { output: { kind: 'machine', machine } },
  'an engine of another store': { isOfAnotherStore: true },
  'an engine whose answer is none': { isUnreadable: true },
  'an engine that takes no command now': { refusal: 'engine-busy' },
  'an engine that fails at it': { code: 'command-failed' },
  'an engine that answers without a machine': { output: { kind: 'none' } },
  'an engine that is about to stop': { status: { readiness: 'stopping' } },
  'an engine of another version of the store': { status: { storeSchemaVersion: 6 } },
};

const post = {
  announced_at: '2026-07-01T00:00:00Z',
  announcement_state: 'announced',
  group: 'reset',
  id: 'one',
  url: 'https://x.com/thsottiaux/status/123',
};
/** `isCut` is a page whose connection ends inside its text, and `isSilent` one that never answers. */
const PAGES = {
  'a page with an announcement': { text: JSON.stringify({ events: [post] }) },
  'a page that failed': { status: 500, text: 'no' },
  'a page that moved': { location: '/elsewhere', status: 302, text: '' },
  'a page that is no JSON': { text: '<html>' },
  'a page without a list': { text: '{}' },
  'a page whose events cannot be read': { text: '{"events":[{}]}' },
  'a page that is too large': { repeated: MIB },
  'a page that is cut': { isCut: true, text: '{"events":' },
  'a page that never answers': { isSilent: true },
  'no page': { isMissing: true },
};

/** Serves the page over a plain socket, as nothing else ends a connection inside an answer. */
const served = (page) => {
  const text = page.repeated === undefined ? page.text : ' '.repeat(page.repeated);
  const listener = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      data(socket) {
        if (page.isSilent) {
          return;
        }
        const length = text.length + (page.isCut ? 1 : 0);
        const location = page.location === undefined ? '' : `location: ${page.location}\r\n`;
        socket.write(
          `HTTP/1.1 ${page.status ?? 200} OK\r\n${location}content-length: ${length}\r\nconnection: close\r\n\r\n${text}`,
        );
        socket.end();
      },
    },
  });
  const url = `http://127.0.0.1:${listener.port}/api/timeline`;
  if (page.isMissing) {
    listener.stop(true);
  }
  return { stop: () => listener.stop(true), url };
};

const answered = telling(async (route, question, dependencies) => {
  const handler = createWebRpcHttpHandler({
    createDependencies: () =>
      // The router takes the skills apart when it is made.
      Promise.resolve({ report: {}, session: {}, skills: {}, sync: {}, ...dependencies }),
  });
  const request = inOrpc(ORIGIN, route, JSON.stringify(question));
  // As a page of this server sends it.
  request.headers.set('origin', ORIGIN);
  const response = await handler(request);
  return { answer: await withoutOrpc(response), status: response.status };
});

// The causes of the refusals go to the output of a server.
console.error = () => undefined;
const renames = [];
for (const [name, engine] of Object.entries(ENGINES)) {
  const commands = [];
  const setMachineLabel = (input) =>
    setMachineLabelForServer(input, (command, options) =>
      executeUsageEngineCommandToCompletion(clientOf(engine, commands), command, options),
    );
  const told = await answered('/sync/setMachineLabel', { label: 'Study desk' }, { sync: { setMachineLabel } });
  renames.push({ name, engine, commands, ...told });
}
const pages = [];
for (const [name, page] of Object.entries(PAGES)) {
  const { stop, url } = served(page);
  const getResetTimeline = createTimelineReader(
    (_, init) => fetch(url, init),
    () => Date.parse('2026-07-15T10:00:00Z'),
  );
  const told = await answered('/quota/announcements', {}, { report: { getResetTimeline } });
  pages.push({ name, page, ...told });
  stop();
}
const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
await Bun.write(
  path.join(import.meta.dir, 'failures.json'),
  `{\n"renames": ${lines(renames)},\n"pages": ${lines(pages)}\n}\n`,
);
console.log(`${renames.length} renames, ${pages.length} pages`);
