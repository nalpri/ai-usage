import { loadObservatoryPage, type ObservatoryPageData } from '#lib/features/observatory/observatory-load.ts';
import { openedWith } from '../../opening.ts';

/** The only page whose server load has no deferred form: it asks for its data here, as the server does there. */
export const load = ({ url }: { readonly url: URL }): Promise<ObservatoryPageData> =>
  openedWith((rpc) => loadObservatoryPage({ rpc, url: new URL(url.href) }, import.meta.env.RUNTIME_MODE));
