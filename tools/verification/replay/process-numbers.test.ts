import { describe, expect, test } from 'bun:test';
import { nameStartedTools, startedTools } from './process-numbers';

const tools = startedTools([
  { arguments: ['exec', '-C', '/work'], method: null, parameters: null, process: 41, tool: 'codex' },
  { arguments: [], method: null, parameters: null, process: 7, tool: 'git' },
]);

describe('the number of a process', () => {
  test('names the tool that had it, in a column and in a line of a log', () => {
    expect(nameStartedTools({ jobs: [{ pid: 41 }], stderr: 'job=1 pid=41\npid=7 done' }, tools)).toEqual({
      jobs: [{ pid: '<process of codex exec>' }],
      stderr: 'job=1 pid=<process of codex exec>\npid=<process of git > done',
    });
  });

  test('stays when no tool had it, and any other number does', () => {
    const others = { count: 41, pid: 40, text: 'pid=410 rapid=41 41' };
    expect(nameStartedTools(others, tools)).toEqual(others);
  });
});
