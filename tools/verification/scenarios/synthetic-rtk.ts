import { insert } from './synthetic-database';

/** Where RTK keeps what it did, on this platform and on another one. */
export const HISTORY = '.local/share/rtk/history.db';
export const HISTORY_ELSEWHERE = 'Library/Application Support/rtk/history.db';

/** SQLite keeps what a column does not expect, so a count can be anything. */
export const RTK_TABLES = `CREATE TABLE commands (
  id INTEGER PRIMARY KEY, timestamp TEXT NOT NULL, original_cmd TEXT NOT NULL, rtk_cmd TEXT NOT NULL,
  input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, saved_tokens INTEGER NOT NULL,
  savings_pct REAL NOT NULL, exec_time_ms INTEGER DEFAULT 0, project_path TEXT DEFAULT ''
);`;

/** The table with these columns alone, whatever else RTK keeps. */
export const onlyColumns = (
  ...columns: readonly string[]
): string => `CREATE TABLE fewer AS SELECT ${columns.join(', ')} FROM commands;
DROP TABLE commands;
ALTER TABLE fewer RENAME TO commands;`;

/** A command whose output RTK made shorter. */
export interface RtkCommand {
  readonly at: string;
  readonly directory: string | Uint8Array | null;
  /** What the output would have taken, and what it took. */
  readonly input?: number | string;
  readonly output?: number | string;
  readonly saved: number | string;
}

export const rtkCommand = ({ at, directory, input = 0, output = 0, saved }: RtkCommand): string =>
  insert('commands', {
    input_tokens: input,
    original_cmd: 'git status',
    output_tokens: output,
    project_path: directory,
    rtk_cmd: 'rtk git status',
    saved_tokens: saved,
    savings_pct: 50,
    timestamp: at,
  });
