/**
 * Talks to the MCP server of the TypeScript application, in a home that is made for it and removed after it.
 * `make-protocol.js`, `make-engine.js` and `make-reads.js` use it. Synthetic data only.
 */
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const root = path.resolve(import.meta.dir, '../../../..');
/** For what the server still owes when the last answer that is waited for is there. */
const SETTLED_MS = 40;

export const request = (id, method, params) => ({ id, jsonrpc: '2.0', method, params });
export const call = (id, name, args, more) => request(id, 'tools/call', { arguments: args, name, ...more });
export const INITIALIZE = {
  capabilities: {},
  clientInfo: { name: 'test', version: '1' },
  protocolVersion: '2025-11-25',
};

export const textOf = (message) => (typeof message === 'string' ? message : JSON.stringify(message));

/** What `use` gives, for a new home. */
export const withHome = async (use) => {
  const home = await realpath(await mkdtemp(path.join(tmpdir(), 'ai-usage-mcp-')));
  try {
    return await use(home);
  } finally {
    await rm(home, { force: true, recursive: true });
  }
};

/** The `options` are those of Bun. */
export const connect = (home, environment = {}, options = []) => {
  const server = Bun.spawn([process.execPath, '--no-env-file', ...options, path.join(root, 'apps/mcp/src/main.ts')], {
    cwd: home,
    env: { HOME: home, PATH: '/usr/bin:/bin', TMPDIR: home, TZ: 'Europe/Paris', ...environment },
    stderr: 'pipe',
    stdin: 'pipe',
    stdout: 'pipe',
  });
  const answers = [];
  let answered = () => undefined;
  const reading = (async () => {
    const decoder = new TextDecoder();
    let rest = '';
    for await (const chunk of server.stdout) {
      const lines = `${rest}${decoder.decode(chunk, { stream: true })}`.split('\n');
      rest = lines.pop() ?? '';
      answers.push(...lines);
      answered();
    }
    answered();
    if (rest !== '') {
      throw new Error('The server ended in the middle of a line.');
    }
  })();
  return {
    /** Sends a text, and gives the lines that came up to the `isLast` one and right after it. */
    ask: async (text, isLast) => {
      server.stdin.write(`${text}\n`);
      await server.stdin.flush();
      while (!answers.some(isLast)) {
        if (server.exitCode !== null) {
          throw new Error(`The server ended after ${text}`);
        }
        await new Promise((resolve) => {
          answered = resolve;
        });
      }
      await Bun.sleep(SETTLED_MS);
      return answers.splice(0);
    },
    /** Sends a last text and leaves at once. Gives how the server ended, and the lines that still came. */
    end: async (text = '') => {
      server.stdin.write(text);
      await server.stdin.end();
      await reading;
      const [code, errors] = await Promise.all([server.exited, new Response(server.stderr).text()]);
      return { code, errors, lines: answers.splice(0) };
    },
  };
};
