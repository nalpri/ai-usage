/**
 * Writes an OpenCode history of many small Sessions: `bun seed-opencode.ts` with its size as JSON on standard input.
 * One database holds them all, where other tools would keep one file for each.
 */
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

interface History {
  readonly file: string;
  readonly newestMs: number;
  readonly sessions: number;
  readonly stepMs: number;
}

const { file, newestMs, sessions, stepMs } = JSON.parse(await Bun.stdin.text()) as History;
mkdirSync(path.dirname(file), { mode: 0o700, recursive: true });
const database = new Database(file, { create: true, strict: true });
database.exec(`
  CREATE TABLE session (
    id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, summary_additions INTEGER, summary_deletions INTEGER
  );
  CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT);
  CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);
`);
const session = database.query('INSERT INTO session VALUES (?, NULL, ?, ?, 0, 0)');
const message = database.query('INSERT INTO message VALUES (?, ?, ?, ?)');
database.transaction(() => {
  for (let index = 0; index < sessions; index += 1) {
    const id = `ses_${String(index).padStart(12, '0')}`;
    const created = newestMs - index * stepMs;
    session.run(id, `Synthetic session ${index}`, '/work/repository');
    message.run(
      `msg_${String(index).padStart(12, '0')}`,
      id,
      created,
      JSON.stringify({
        cost: 0.001,
        modelID: 'claude-sonnet-4-5',
        providerID: 'anthropic',
        role: 'assistant',
        time: { completed: created + 1000, created },
        tokens: { cache: { read: 0, write: 0 }, input: 100 + (index % 50), output: 10, reasoning: 0 },
      }),
    );
  }
})();
database.close();
