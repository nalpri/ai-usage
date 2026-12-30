/** The engine that the generators of this directory play for the client of the application. */
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [
  { createUsageEngineControlClient },
  { assertUsageEngineRendezvousTarget, loadUsageEngineRendezvous, parseUsageEngineRendezvous },
  { fixtureInstanceId, fixtureStatus },
] = await Promise.all([
  load('packages/usage-engine-control/src/client.ts'),
  load('packages/usage-engine-control/src/rendezvous.ts'),
  load('packages/usage-engine-control/src/test-fixtures.ts'),
]);

const SEEN = { instanceId: fixtureInstanceId, protocolVersion: 5 };
/** Where no engine ever said how to reach it. */
const NOWHERE = '/no-engine/rendezvous.json';
const told = (event) => `id: ${event.eventId}\nevent: usage-engine\ndata: ${JSON.stringify(event)}\n\n`;

/**
 * The client of the application for an engine that does as `engine` says. It keeps each command that it is sent, and the
 * name of each one that is taken back.
 */
export const clientOf = (engine, commands, takenBack = []) => {
  const status = { ...fixtureStatus(), storeSchemaVersion: 5, ...engine.status };
  const events = new TransformStream();
  const writer = events.writable.getWriter();
  const tell = (event) => writer.write(new TextEncoder().encode(told(event))).catch(() => undefined);
  const answers = {
    '/v1/events': () => {
      tell({ event: 'status', eventId: 'status:0', instanceId: fixtureInstanceId, sequence: 0, status });
      return new Response(events.readable, { headers: { 'content-type': 'text/event-stream' } });
    },
    '/v1/status': () => Response.json(status),
    '/v1/commands': ({ command, commandId }) => {
      commands.push(command);
      if (engine.isGone) {
        writer.close().catch(() => undefined);
      }
      if (engine.isUnreadable) {
        return Response.json({});
      }
      if (engine.refusal !== undefined) {
        const error = { code: engine.refusal, message: 'in /home/somebody' };
        return Response.json({ ...SEEN, commandId, error, ok: false });
      }
      const end =
        engine.code === undefined
          ? { output: engine.output, state: 'succeeded' }
          : { error: { code: engine.code, message: 'in /home/somebody' }, state: 'failed' };
      if (!engine.isPending) {
        tell({
          completion: { command: command.command, commandId, completedAt: status.generatedAt, ...end },
          event: 'command-completed',
          eventId: 'completion:1',
          instanceId: fixtureInstanceId,
          sequence: 1,
        });
      }
      return Response.json({ ...SEEN, admission: 'accepted', commandId, ok: true });
    },
  };
  const takeBack = (pathname) => {
    takenBack.push(path.basename(pathname));
    return new Response(null, { status: 404 });
  };
  return createUsageEngineControlClient({
    // Whoever takes a command back hears nothing.
    fetch: async (url, init) =>
      init.method === 'DELETE'
        ? takeBack(new URL(url).pathname)
        : answers[new URL(url).pathname](init.body === undefined ? undefined : JSON.parse(init.body)),
    resolveRendezvous: () => {
      if (engine.isAbsent || (engine.isGone && commands.length > 0)) {
        return loadUsageEngineRendezvous(NOWHERE);
      }
      const rendezvous = parseUsageEngineRendezvous({
        ...SEEN,
        port: 41_321,
        targetId: 'a'.repeat(64),
        token: 'fixture-token-with-at-least-thirty-two-bytes',
      });
      const target = (engine.isOfAnotherStore ? 'b' : 'a').repeat(64);
      return Promise.resolve(rendezvous).then((found) => {
        assertUsageEngineRendezvousTarget(found, target);
        return found;
      });
    },
  });
};
