/**
 * Writes `demo.json`, one item per line, from the TypeScript application: `bun crates/ai-usage-web/tests/golden/demo.js`.
 *
 * It holds what a demo of it does with each address: every operation of the contract, what the pages ask for beside them,
 * and pages.
 */
import path from 'node:path';

const root = path.resolve(import.meta.dir, '../../../..');
const load = (file) => import(path.join(root, file));
const [{ demoRouteDecision }, { rpcProcedureRequestPolicies }] = await Promise.all([
  load('apps/web/src/lib/features/shell/demo-policy.server.ts'),
  load('apps/web/src/lib/server/rpc/request-policy.ts'),
]);

const routes = [
  ...rpcProcedureRequestPolicies.map(({ path: procedure }) => `/rpc${procedure}`).sort(),
  '/rpc',
  '/rpc/',
  '/rpc/demo-boundary-probe',
  '/rpc/workThreads',
  '/rpc/workThreads/list/',
  '/api/source-control',
  '/api/source-control/command',
  '/api/manual-merge/download',
  '/api/manual-merge/upload',
  ...['/skills', '/sync', '/sources', '/delegation', '/quotas'].flatMap((page) => [
    page,
    `${page}/`,
    `${page}/below/it`,
  ]),
  '/',
  '/campaigns',
  '/sessions/one',
  '/skillset',
  '/quotas-of-one',
  '/Skills',
  '/nowhere',
].map((address) => ({ address, decision: demoRouteDecision(address, 'demo') }));

const lines = (items) => `[\n${items.map((item) => JSON.stringify(item)).join(',\n')}\n]`;
await Bun.write(path.join(import.meta.dir, 'demo.json'), `{\n"routes": ${lines(routes)}\n}\n`);
console.log(`${routes.length} addresses`);
