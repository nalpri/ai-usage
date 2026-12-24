import { describe, expect, test } from 'bun:test';
import { operationsAskedFor, storeObjectsRead } from './exercised';

const command = JSON.stringify({ command: { command: 'publish' }, commandId: 'a', protocolVersion: 5 });

describe('the operations an action asks for', () => {
  const cli = (...words: readonly string[]) => operationsAskedFor({ arguments: words, kind: 'cli' });

  test('are those of its command line, as the application reads it', () => {
    expect(cli('quota', '--json')).toEqual(['cli.command/Quota']);
    expect(cli('machine')).toEqual(['cli.command/Machine']);
    expect(cli('machine', 'set-label', 'x')).toEqual(['cli.command/MachineSetLabel']);
    // Help is asked for wherever the word stands, and the report where no command is.
    expect(cli('quota', '--help')).toEqual(['cli.command/Help']);
    expect(cli('-h')).toEqual(['cli.command/Help']);
    expect(cli('--stored', '--json')).toEqual(['cli.command/Report']);
    expect(cli()).toEqual(['cli.command/Report']);
    expect(cli('quotas')).toEqual(['cli.command/Report']);
    expect(cli('delegation', 'unheard-of')).toEqual([]);
  });

  test('are those of the engine, by its mode, its endpoint and the command it reads', () => {
    expect(operationsAskedFor({ kind: 'engine-once', request: command })).toEqual([
      'engine.mode/once',
      'engine.command/publish',
    ]);
    expect(operationsAskedFor({ kind: 'engine-once', request: command.slice(1) })).toEqual(['engine.mode/once']);
    const requests = [
      { method: 'DELETE', path: '/v1/commands/1' },
      { body: command, method: 'POST', path: '/v1/commands' },
    ] as const;
    expect(operationsAskedFor({ kind: 'engine-http', requests })).toEqual([
      'engine.mode/serve',
      'engine.endpoint/DELETE /v1/commands/{}',
      'engine.endpoint/POST /v1/commands',
      'engine.command/publish',
    ]);
  });

  test("are the tools a client uses, by the name it calls them, and not the server's other methods", () => {
    const messages = [
      'tools/call',
      { method: 'tools/list', params: { name: 'work.context' } },
      { method: 'tools/call', params: { arguments: {}, name: 'work.context' } },
    ];
    expect(operationsAskedFor({ kind: 'mcp', messages })).toEqual(['mcp.tool/work.context']);
  });

  test('are those of the pages, whichever way a question travels', () => {
    const calls = [{ input: {}, procedure: 'quota.history' }];
    expect(operationsAskedFor({ calls, kind: 'procedures' })).toEqual(['web.rpc/quota.history']);
    const requests = [
      { method: 'GET', path: '/rpc/quota/history?data=1' },
      { method: 'GET', path: '/api/source-control' },
    ] as const;
    expect(operationsAskedFor({ kind: 'web', requests })).toEqual([
      'web.http/GET /rpc/[...rest]',
      'web.rpc/quota.history',
      'web.http/GET /api/source-control',
    ]);
  });
});

test('a table without a row was defined, and nothing was read of it', () => {
  const objects = ['full', 'empty'].map((name) => ({ name, sql: '', type: 'table' }));
  expect(storeObjectsRead({ exists: true, objects, tables: { empty: [], full: [{ a: 1 }] } })).toEqual([
    'store.object/table full#definition',
    'store.object/table empty#definition',
    'store.object/table full#rows',
  ]);
});
