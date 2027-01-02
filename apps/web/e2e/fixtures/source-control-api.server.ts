import { parseSourceControlCommand, type SourceControlView } from '@ai-usage/report-core/source-control';
import type { SourceControlFixture, SourceControlNews } from './source-control-fixture.server';

/** The two addresses of the source control, as `ai-usage-web` answers them. */

const HEARTBEAT_MS = 5000;
const RETRY_MS = 3000;

const snapshotEvent = (snapshot: SourceControlView): string =>
  `event: snapshot\nid: ${snapshot.instanceId}:${snapshot.generation}\ndata: ${JSON.stringify(snapshot)}\n\n`;

const eventOf = (news: SourceControlNews): string => {
  if (news.event === 'snapshot') {
    return snapshotEvent(news.snapshot);
  }
  const { instanceId, sourceControlGeneration } = news.publication;
  const id = `${instanceId}:report:${sourceControlGeneration}`;
  return `event: report-published\nid: ${id}\ndata: ${JSON.stringify(news.publication)}\n\n`;
};

export const sourceControlEvents = (sources: SourceControlFixture): Response => {
  const encoder = new TextEncoder();
  let end = (): void => undefined;
  const events = new ReadableStream<Uint8Array>({
    cancel: () => end(),
    start: (controller) => {
      const send = (text: string): void => controller.enqueue(encoder.encode(text));
      send(`retry: ${RETRY_MS}\n\n`);
      const snapshot = sources.snapshot();
      send(snapshotEvent(snapshot));
      const control = `${snapshot.instanceId}:control:${snapshot.generation}`;
      send(`event: control-state\nid: ${control}\ndata: {"state":"live"}\n\n`);
      const stop = sources.follow((news) => send(eventOf(news)));
      const heartbeat = setInterval(() => send(': heartbeat\n\n'), HEARTBEAT_MS);
      end = () => {
        clearInterval(heartbeat);
        stop();
      };
    },
  });
  return new Response(events, {
    headers: {
      'cache-control': 'no-cache, no-store, must-revalidate',
      'content-type': 'text/event-stream; charset=utf-8',
      'x-accel-buffering': 'no',
    },
  });
};

export const sourceControlCommand = async (sources: SourceControlFixture, request: Request): Promise<Response> => {
  const headers = { 'cache-control': 'no-store' };
  try {
    const snapshot = sources.carryOut(parseSourceControlCommand(await request.json()));
    return Response.json({ accepted: true, ok: true, snapshot }, { headers });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'Source control command is invalid.';
    const error = { message, reason: 'invalid-command', tag: 'SourceControlCommandError' };
    return Response.json({ error, ok: false }, { headers, status: 400 });
  }
};
