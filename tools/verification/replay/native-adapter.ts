import { type Adapter, adapterOf, BUN, type Places, referenceAdapter, typeScriptAdapter } from './adapter';
import { asData } from './installation';
import { restRequest, rpcResponse, withoutDeclaration } from './rest';

/** The programs of a candidate, by their path in its directory. */
export const CANDIDATE_PROGRAMS = {
  commandLine: 'bin/ai-usage',
  engine: 'bin/ai-usage-engine',
  seams: 'bin/ai-usage-seams',
  tools: 'bin/ai-usage-mcp',
  web: 'bin/ai-usage-web',
} as const;

/**
 * An application made of native programs, built with the seams of the harness: it has the interruption points in it,
 * a program that imports quota events and the module that draws the Quotas chart. A program that is not there fails
 * the scenarios that start it, as one that crashes does.
 */
export const nativeAdapter = (id: string, places: Places): Adapter => {
  const at = (file: string): string => `${places.product}/${file}`;
  return adapterOf(id, places, {
    commandLine: [at(CANDIDATE_PROGRAMS.commandLine)],
    configuration: asData,
    engine: [at(CANDIDATE_PROGRAMS.engine)],
    importQuota: [at(CANDIDATE_PROGRAMS.seams), 'import-quota'],
    interruptions: { publication: 'built-in', 'quota-import': 'built-in' },
    ownerOfSeams: 'implementation',
    plot: [...BUN, at('seams/plot.js')],
    tools: [at(CANDIDATE_PROGRAMS.tools)],
    transport: { request: restRequest, response: rpcResponse },
    web: [at(CANDIDATE_PROGRAMS.web)],
  });
};

/** At other ports and in another home than the reference, so that neither can be taken for the other. */
export const candidateAdapter = nativeAdapter('candidate', {
  ...referenceAdapter.places,
  enginePort: 6290,
  home: '/work/candidate/operator',
  logs: '/work/candidate/journal',
  product: '/srv/candidate',
  webPort: 6291,
});

/** The reference as a candidate is compared with it: with nothing in its answers that only its own library can say. */
export const comparedAdapter = typeScriptAdapter('reference', referenceAdapter.places, {
  request: (request) => request,
  response: withoutDeclaration,
});
