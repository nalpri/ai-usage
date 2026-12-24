import { describe, expect, test } from 'bun:test';
import { nameStartedTools, startedTools } from './process-numbers';

const [ONE, OTHER] = ['10000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000002'];
const review = (process: number, marker: string) => ({
  arguments: ['exec', '-C', '/work', '-o', `/private/${marker}.txt`],
  process,
  tool: 'codex',
});
const tools = startedTools([
  { arguments: ['exec', '--help'], process: 40, tool: 'codex' },
  review(41, ONE),
  // What a tool is asked after its start is another call of the same process.
  review(41, ONE),
  review(42, OTHER),
  { arguments: [], process: 7, tool: 'git' },
  { arguments: [], process: 8, tool: 'git' },
]);
const FIRST = `<process of codex exec with ${ONE}>`;

describe('the number of a process', () => {
  test('names the start that had it, in a column, in a line of a log and in a sentence', () => {
    expect(
      nameStartedTools(
        { jobs: [{ pid: 41 }], stderr: 'job=1 pid=41\npid=7 done', why: 'still runs (pid 41, 99)' },
        tools,
      ),
    ).toEqual({
      jobs: [{ pid: FIRST }],
      stderr: `job=1 pid=${FIRST}\npid=<process of git> done`,
      why: `still runs (pid ${FIRST}, 99)`,
    });
  });

  test('is another name for each start, whatever they have in common', () => {
    const names = [40, 41, 42, 7, 8].map((pid) => nameStartedTools({ pid }, tools));
    expect(names).toEqual([
      { pid: '<process of codex exec --help>' },
      { pid: FIRST },
      { pid: `<process of codex exec with ${OTHER}>` },
      { pid: '<process of git>' },
      { pid: '<process of git, start 2>' },
    ]);
  });

  test('stays when no tool had it, and any other number does', () => {
    const others = { count: 41, pid: 39, text: 'pid=410 rapid=41 41 pid 410 pids 41' };
    expect(nameStartedTools(others, tools)).toEqual(others);
  });
});
