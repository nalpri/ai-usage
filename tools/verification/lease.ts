import { createServer, type Server } from 'node:net';
import { sha256 } from './digest';
import { errorCode, VerificationRefusal } from './refusal';

const NAME_LENGTH = 40;

/**
 * An abstract Unix socket: the kernel lets one process bind the name and releases it when that process dies,
 * however it dies. Nothing is written to disk, so nothing stale can be left or taken over.
 */
const bindName = (name: string): Promise<Server | undefined> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', (error) => {
      if (errorCode(error) === 'EADDRINUSE') {
        resolve(undefined);
      } else {
        reject(error);
      }
    });
    server.listen({ path: `\0ai-usage-verification-${name}` }, () => resolve(server));
  });

/** Run while no other process of this machine holds `resource`, a path or any other name. A live holder is refused. */
export const withLease = async <Value>(resource: string, code: string, run: () => Promise<Value>): Promise<Value> => {
  const held = await bindName(sha256(resource).slice(0, NAME_LENGTH));
  if (held === undefined) {
    throw new VerificationRefusal(code, 'Another process of this machine holds the same resource.');
  }
  try {
    return await run();
  } finally {
    held.close();
  }
};
