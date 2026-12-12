import {
  parseSessionLookupRequest,
  projectSessionLookup,
  type SessionLookupRequest,
  type SessionPresentationRow,
} from '@ai-usage/report-core/session-query';
import { flushSync } from 'svelte';
import { createWebQueryClient } from '../../../query/client';
import { createSessionClientAdapter } from '../../../rpc/session-client';
import type { SessionRoute } from '../../sessions/detail/session-route';
import type { createReportDetailLookup } from './report-detail-lookup.svelte';
import Host from './report-detail-lookup-host.fixture.svelte';

type ReportDetailLookup = ReturnType<typeof createReportDetailLookup>;
interface HostProps {
  readonly lookup: Parameters<typeof createReportDetailLookup>[0];
  readonly onLookup: (created: ReportDetailLookup) => void;
  readonly queryClient: ReturnType<typeof createWebQueryClient>;
}

/** What the detail shows at one moment: its state, and the row it opened. */
export interface DetailLookupView {
  readonly identityKnown: boolean;
  readonly kind: 'closed' | 'loading' | 'missing' | 'open';
  readonly rowId: string | null;
}

const unusedRpc = (): Promise<never> => Promise.reject(new Error('Not used by the detail lookup.'));

/**
 * A live destination's detail lookup over a session client whose transport answers each revision from its
 * own rows (tests). The route and the served revision change as the reader and the publications do;
 * `replaceRoute` replaces the route as the destination's navigation does. Every lookup is recorded; an
 * exact lookup listed in `held` never answers.
 */
export const mountReportDetailLookup = (options: {
  readonly held?: readonly SessionLookupRequest[];
  readonly rows: Readonly<Record<string, readonly SessionPresentationRow[]>>;
}) => {
  let route = $state<SessionRoute | null>(null);
  let servedRevision = $state<string | undefined>(undefined);
  const asked: SessionLookupRequest[] = [];
  const rendered: DetailLookupView['kind'][] = [];
  const replaced: SessionRoute[] = [];
  const queryClient = createWebQueryClient();
  const isHeld = (request: SessionLookupRequest): boolean =>
    request.source === undefined &&
    (options.held ?? []).some((held) => held.revision === request.revision && held.rowId === request.rowId);
  const sessionClient = createSessionClientAdapter({
    campaignChildren: unusedRpc,
    detail: unusedRpc,
    lookup: (input) => {
      const request = parseSessionLookupRequest(input);
      asked.push(request);
      if (isHeld(request)) {
        return new Promise(() => undefined);
      }
      const data = projectSessionLookup([...(options.rows[request.revision] ?? [])], request);
      return Promise.resolve({
        data,
        ok: true as const,
        requestFingerprint: data.requestFingerprint,
        revision: data.revision,
      });
    },
    neighbors: unusedRpc,
    page: unusedRpc,
    vcs: unusedRpc,
  });
  let lookup: ReportDetailLookup | undefined;
  const props: HostProps = {
    lookup: {
      acquiredRows: () => [],
      replaceRoute: (next) => {
        replaced.push(next);
        route = next;
      },
      route: () => route,
      servedRevision: () => servedRevision,
      sessionClient: () => sessionClient,
      sessionScope: () => {
        throw new Error('A session route never asks the campaign scope.');
      },
      sessionWindow: () => undefined,
    },
    onLookup: (created) => {
      lookup = created;
    },
    queryClient,
  };
  // The lookup is created where the destination creates it: during a component's initialisation.
  const mountHost = Host as unknown as (anchor: null, hostProps: HostProps) => void;
  const dispose = $effect.root(() => {
    mountHost(null, props);
    // The destination reads the detail state at every render.
    $effect.pre(() => {
      if (lookup) {
        rendered.push(lookup.state.kind);
      }
    });
  });
  flushSync();
  const current = (): ReportDetailLookup => {
    if (!lookup) {
      throw new Error('The detail lookup was not created.');
    }
    return lookup;
  };
  /** Lets every lookup that can answer settle, and the route effect run. */
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 10; turn += 1) {
      flushSync();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    flushSync();
  };
  return {
    /** Every lookup the transport received. */
    get asked(): readonly SessionLookupRequest[] {
      return asked;
    },
    /** The reader closes the detail. */
    close(): void {
      route = null;
      flushSync();
    },
    dispose(): void {
      dispose();
      queryClient.clear();
    },
    /** The reader opens a session route (from the list, a link or history). */
    async open(rowId: string): Promise<void> {
      route = { kind: 'session', rowId };
      await settle();
    },
    /** Every route replacement the lookup asked for. */
    get replaced(): readonly SessionRoute[] {
      return replaced;
    },
    /** The destination serves another revision. */
    serve(revision: string): void {
      servedRevision = revision;
      flushSync();
    },
    settle,
    /** What the detail shows now. */
    get view(): DetailLookupView {
      const { identityKnown, state } = current();
      return {
        identityKnown,
        kind: state.kind,
        rowId: state.kind === 'open' ? state.selection.row.rowId : null,
      };
    },
  };
};
