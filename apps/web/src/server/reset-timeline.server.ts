import { isRecord } from '@ai-usage/report-core/datasets';
import type { ResetTimeline } from '@ai-usage/web-contract/report';
import type { RuntimeMode } from '../lib/foundation/runtime-mode';

const TIMELINE = 'https://codex-reset.com/api/timeline';
const MINUTE = 60_000;
const MAX_BYTES = 512 * 1024;
const MAX_EVENTS = 256;
const POST = /^https:\/\/x\.com\/thsottiaux\/status\/\d+$/;
const ID = /^[a-zA-Z0-9_-]{1,100}$/;
type Announcement = ResetTimeline['events'][number];

function announcement(value: unknown): Announcement | null {
  if (
    !isRecord(value) ||
    typeof value.id !== 'string' ||
    !ID.test(value.id) ||
    typeof value.announced_at !== 'string' ||
    !Number.isFinite(Date.parse(value.announced_at))
  ) {
    return null;
  }
  const automatic = value.group === 'reset' && value.announcement_state === 'announced';
  if (!automatic && value.group !== 'credits') {
    return null;
  }
  const url = typeof value.url === 'string' && POST.test(value.url) && value.url.length < 256 ? value.url : null;
  return {
    id: value.id,
    announcedAt: new Date(value.announced_at).toISOString(),
    kind: automatic ? 'automatic' : 'banked',
    url,
  };
}

async function readEvents(response: Response) {
  if (!(response.ok && response.body)) {
    throw new Error('Reset timeline unavailable');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let json = '';
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) {
      break;
    }
    length += chunk.value.byteLength;
    if (length > MAX_BYTES) {
      await reader.cancel();
      throw new Error('Reset timeline is too large');
    }
    json += decoder.decode(chunk.value, { stream: true });
  }
  const payload: unknown = JSON.parse(json + decoder.decode());
  if (!(isRecord(payload) && Array.isArray(payload.events))) {
    throw new Error('Invalid reset timeline');
  }
  const events = new Map<string, Announcement>();
  for (const value of payload.events) {
    const event = announcement(value);
    if (event) {
      events.set(event.id, event);
    }
    if (events.size >= MAX_EVENTS) {
      break;
    }
  }
  if (payload.events.length && !events.size) {
    throw new Error('No readable announcements');
  }
  return [...events.values()].sort((a, b) => b.announcedAt.localeCompare(a.announcedAt));
}

const retryDelay = (value: string | null, now: number) => {
  if (!value) {
    return MINUTE;
  }
  const milliseconds = Number.isFinite(Number(value)) ? Number(value) * 1000 : Date.parse(value) - now;
  if (!Number.isFinite(milliseconds)) {
    return MINUTE;
  }
  return Math.max(MINUTE, milliseconds);
};

// Public metadata only. Never pass through browser headers, account identifiers or provider cookies.
// A shared request outlives any individual viewer and has its own deadline.
export function createTimelineReader(request: (url: string, init: RequestInit) => Promise<Response>, now = Date.now) {
  let cache: ResetTimeline | undefined;
  let pending: Promise<ResetTimeline> | undefined;
  let retryAt = 0;
  const load = async (): Promise<ResetTimeline> => {
    retryAt = now() + MINUTE;
    try {
      const response = await request(TIMELINE, {
        redirect: 'error',
        credentials: 'omit',
        headers: { 'User-Agent': 'ai-usage/0.1 (+https://github.com/nalpri/ai-usage)' },
        signal: AbortSignal.timeout(5000),
      });
      if (response.status === 429) {
        retryAt = now() + retryDelay(response.headers.get('retry-after'), now());
      }
      const events = await readEvents(response);
      cache = { checkedAt: new Date(now()).toISOString(), events, stale: false };
      retryAt = now() + 5 * MINUTE;
      return cache;
    } catch (error) {
      if (!cache) {
        throw error;
      }
      cache = { ...cache, stale: true };
      return cache;
    }
  };
  return async () => {
    if (pending !== undefined) {
      return await pending;
    }
    if (now() < retryAt) {
      if (cache) {
        return cache;
      }
      throw new Error('Waiting to retry public announcements');
    }
    pending = load().finally(() => {
      pending = undefined;
    });
    return await pending;
  };
}

const timeline = createTimelineReader((url, init) => fetch(url, init));
export async function getResetTimeline(mode: RuntimeMode): Promise<ResetTimeline> {
  if (mode === 'e2e') {
    return {
      checkedAt: '2026-07-15T10:40:00.000Z',
      events: [{ id: 'fixture', announcedAt: '2026-07-15T09:32:00.000Z', kind: 'automatic', url: null }],
      stale: false,
    };
  }
  if (mode !== 'live') {
    throw new Error('Public announcements unavailable in demo');
  }
  return await timeline();
}
