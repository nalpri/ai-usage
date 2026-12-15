import { expect, test } from 'bun:test';
import { createTimelineReader, getResetTimeline } from './reset-timeline.server';

const post = {
  announced_at: '2026-07-01T00:00:00Z',
  group: 'reset',
  announcement_state: 'announced',
  id: '1',
  url: 'https://x.com/thsottiaux/status/123',
};
test('only allows public post links, distinguishes grants and ignores forecasts', async () => {
  const read = createTimelineReader((url, init) => {
    expect(url).toBe('https://codex-reset.com/api/timeline');
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
    return Promise.resolve(
      Response.json({
        events: [
          post,
          post,
          { ...post, id: '2', group: 'credits', url: 'https://unknown.example/' },
          { ...post, id: '3', announcement_state: 'none' },
        ],
      }),
    );
  });
  const result = await read();
  expect(result.events).toEqual([
    { announcedAt: '2026-07-01T00:00:00.000Z', id: '1', url: post.url, kind: 'automatic' },
    { announcedAt: '2026-07-01T00:00:00.000Z', id: '2', url: null, kind: 'banked' },
  ]);
});
test('shares one bounded read, honors Retry-After and labels cached data', async () => {
  let now = 0;
  let requests = 0;
  const read = createTimelineReader(
    () => {
      requests++;
      if (requests === 1) {
        return Promise.resolve(Response.json({ events: [post] }));
      }
      return Promise.resolve(new Response(null, { status: 429, headers: { 'retry-after': '600' } }));
    },
    () => now,
  );
  await Promise.all([read(), read()]);
  expect(requests).toBe(1);
  now = 301_000;
  expect((await read()).stale).toBe(true);
  now += 400_000;
  expect((await read()).events).toHaveLength(1);
  expect(requests).toBe(2);
});
test('fails visibly for invalid or oversized feeds and stays offline in demo', async () => {
  await expect(getResetTimeline('demo')).rejects.toThrow('demo');
  for (const payload of [{}, { events: [{}] }, { events: [], text: 'x'.repeat(600_000) }]) {
    const read = createTimelineReader(() => Promise.resolve(Response.json(payload)));
    await expect(read()).rejects.toThrow();
  }
});
