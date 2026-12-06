import { describe, expect, test } from 'bun:test';
import { parseClaudeSessionFacts } from '@ai-usage/local-machine/claude-session-facts';
import { createCodexSessionParser } from '@ai-usage/local-machine/internal/codex-history';

/**
 * Real sessions reduced to their record shapes by `tools/harness-record-shapes.ts` (plan 142,
 * packet G) and committed unchanged. Every expected total is counted by hand from the committed
 * file and written as a literal; the comment above each sample is that count, one row per counted
 * record, with the file's line numbers. A parser change that reads one of these real shapes
 * differently fails here.
 */
const sampleLines = async (fileName: string): Promise<string[]> => {
  const text = await Bun.file(new URL(`./test-fixtures/shapes/${fileName}`, import.meta.url)).text();
  return text.split('\n').filter((line) => line.length > 0);
};

/**
 * Claude counts one model call per `message.id` + `requestId`. A streamed message repeats its
 * usage on each content-block record: the first record's input and cache counters are kept and
 * the largest output, so the later records add nothing. `<synthetic>` replies are not calls.
 */
const claudeSamples = [
  /*
   * | lines | message / request | input | output | cache read | cache write |
   * |-------|-------------------|------:|-------:|-----------:|------------:|
   * | 10-13 | s160 / s167       |     2 |    362 |          0 |       23114 |
   * | 19-21 | s187 / s189       |     2 |    751 |      23114 |        2760 |
   * | 25-26 | s204 / s206       |     2 |    537 |      25874 |        1667 |
   * | 29-30 | s215 / s218       |     2 |   2702 |      27541 |         831 |
   * | total |                   |     8 |   4352 |      76529 |       28372 |
   */
  { calls: 4, file: 'claude-2026-08.jsonl', tokens: { cr: 76_529, cw: 28_372, in: 8, out: 4352 } },
  /*
   * Line 21 is a `<synthetic>` reply with zero usage and is not counted.
   *
   * | lines | message / request | input | output | cache read | cache write |
   * |-------|-------------------|------:|-------:|-----------:|------------:|
   * | 35-37 | s236 / s243       |     2 |    337 |      11689 |       20099 |
   * | 47-49 | s396 / s399       |    32 |    646 |      31788 |         608 |
   * | 55-57 | s419 / s422       |    32 |    499 |      32396 |        3027 |
   * | 66    | s1056 / s1062     |    32 |    170 |      35423 |         871 |
   * | 72    | s1072 / s1078     |    32 |    126 |      36294 |         235 |
   * | 78    | s1088 / s1091     |    32 |    321 |      36529 |         201 |
   * | total |                   |   162 |   2099 |     184119 |       25041 |
   */
  { calls: 6, file: 'claude-2026-10.jsonl', tokens: { cr: 184_119, cw: 25_041, in: 162, out: 2099 } },
  /*
   * | lines | message / request | input | output | cache read | cache write |
   * |-------|-------------------|------:|-------:|-----------:|------------:|
   * | 37-38 | s969 / s976       |     2 |   1042 |      42834 |       33205 |
   * | 50-51 | s1002 / s1005     |     2 |    657 |      76039 |        1680 |
   * | 56    | s1023 / s1026     |     2 |   1322 |      77719 |         752 |
   * | total |                   |     6 |   3021 |     196592 |       35637 |
   */
  { calls: 3, file: 'claude-2026-11.jsonl', tokens: { cr: 196_592, cw: 35_637, in: 6, out: 3021 } },
];

/** The replaced session id every Claude sample's records carry. */
const CLAUDE_SAMPLE_SESSION_ID = 's3';

describe('Claude shape samples', () => {
  test.each(claudeSamples)(
    '$file parses without rejection to its hand-counted totals',
    async ({ calls, file, tokens }) => {
      // The collector names a top-level transcript by its file, which is the session id its records
      // carry. The shape tool replaced that id (`s3` in every sample) and the file was renamed, so
      // the id the records carry is the name the collector would pass. A foreign name would read
      // every record as a copy replayed from another session (ADR 0099).
      const facts = parseClaudeSessionFacts({
        records: (await sampleLines(file)).map((line) => JSON.parse(line)),
        repository: null,
        sourceSessionId: CLAUDE_SAMPLE_SESSION_ID,
      });

      // A usage session: the transcript becomes one usage row.
      expect(facts).not.toBeNull();
      expect(facts?.report.rejectedMetricRecords).toBe(0);
      expect(facts?.report.calls).toBe(calls);
      expect(facts?.report.tokens).toEqual(tokens);
    },
  );
});

/**
 * Codex writes cumulative `total_token_usage` snapshots. Each counted snapshot adds its difference
 * from the previous one (`detailDelta` in `internal/codex-history.ts`), input counted without its
 * cached part (`input_tokens - cached_input_tokens`). The first snapshot has no predecessor and
 * adds itself, or its `last_token_usage` in a child rollout; in every sample the two are equal. No
 * snapshot decreases, so no cumulative reset occurs. Codex records no cache write, and `total` is input + cache read +
 * output. Every snapshot falls inside a task that has its start and `turn_context` records, so all
 * of them count.
 */
const codexSamples = [
  /*
   * A guardian child rollout of three tasks.
   *
   * | line | task | total input | total cached | total output | input | cache read | output |
   * |------|------|------------:|-------------:|-------------:|------:|-----------:|-------:|
   * |   12 | s14  |       24349 |         3072 |           90 | 21277 |       3072 |     90 |
   * |   23 | s59  |       49175 |        27136 |          139 |   762 |      24064 |     49 |
   * |   33 | s66  |       74962 |        51712 |          178 |  1211 |      24576 |     39 |
   * | total|      |             |              |              | 23250 |      51712 |    178 |
   */
  {
    file: 'codex-2026-07-guardian.jsonl',
    tokens: { cacheRead: 51_712, cacheWrite: 0, input: 23_250, output: 178, total: 75_140 },
  },
  /*
   * A `codex exec` rollout of one task (s14).
   *
   * | line | total input | total cached | total output | input | cache read | output |
   * |------|------------:|-------------:|-------------:|------:|-----------:|-------:|
   * |   19 |       25820 |        12288 |          106 | 13532 |      12288 |    106 |
   * |   26 |       55070 |        38016 |          260 |  3522 |      25728 |    154 |
   * |   32 |       84497 |        67200 |          348 |   243 |      29184 |     88 |
   * |   37 |      121506 |        96512 |          483 |  7697 |      29312 |    135 |
   * |   44 |      166551 |       133504 |          643 |  8053 |      36992 |    160 |
   * |   53 |      219808 |       178560 |          911 |  8201 |      45056 |    268 |
   * |   61 |      281017 |       231936 |         1040 |  7833 |      53376 |    129 |
   * |   70 |      351388 |       293120 |         1694 |  9187 |      61184 |    654 |
   * |   78 |      422436 |       363904 |         1872 |   264 |      70784 |    178 |
   * |   85 |      501780 |       434944 |         2007 |  8304 |      71040 |    135 |
   * |   89 |      589395 |       514304 |         2206 |  8255 |      79360 |    199 |
   * |   99 |      677663 |       601728 |         2531 |   844 |      87424 |    325 |
   * |  106 |      766437 |       689792 |         5644 |   710 |      88064 |   3113 |
   * | total|             |              |              | 76645 |     689792 |   5644 |
   */
  {
    file: 'codex-2026-12-exec.jsonl',
    tokens: { cacheRead: 689_792, cacheWrite: 0, input: 76_645, output: 5644, total: 772_081 },
  },
  /*
   * A spawned subagent rollout of one task (s17).
   *
   * | line | total input | total cached | total output | input | cache read | output |
   * |------|------------:|-------------:|-------------:|------:|-----------:|-------:|
   * |   20 |       28363 |        13440 |          762 | 14923 |      13440 |    762 |
   * |   27 |       57500 |        41728 |         1246 |   849 |      28288 |    484 |
   * |   33 |       87133 |        70784 |         1740 |   577 |      29056 |    494 |
   * | total|             |              |              | 16349 |      70784 |   1740 |
   */
  {
    file: 'codex-2026-12-subagent.jsonl',
    tokens: { cacheRead: 70_784, cacheWrite: 0, input: 16_349, output: 1740, total: 88_873 },
  },
];

describe('Codex shape samples', () => {
  test.each(codexSamples)('$file parses without rejection to its hand-counted totals', async ({ file, tokens }) => {
    // The parser `readCodexSessionAnalysis` runs on each rollout, detail captured as it does.
    const parser = createCodexSessionParser(true);
    for (const line of await sampleLines(file)) {
      parser.visit(line);
    }
    const { rejectedMetricRecords, session } = parser.finish();

    expect(rejectedMetricRecords).toBe(0);
    // A session with token usage: the rollout becomes one usage row that carries usage.
    expect(session.id).not.toBeNull();
    expect(session.hasTokenUsage).toBe(true);
    expect(parser.analysis('session')?.projection.tokens).toEqual(tokens);
  });
});
