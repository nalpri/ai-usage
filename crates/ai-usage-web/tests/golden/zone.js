import { Database } from 'bun:sqlite';

/**
 * The days of a report are counted by JavaScript and by SQLite. SQLite takes the zone that the process was started in,
 * which a script cannot change, and counts in UTC where it does not find it.
 */
export const throwUnlessInNewYork = () => {
  const [{ hour }] = new Database(':memory:').query("SELECT strftime('%H', 0, 'unixepoch', 'localtime') AS hour").all();
  if (hour !== '19' || new Date(0).getHours() !== 19) {
    throw new Error(
      'Start this with TZ=America/New_York, and with TZDIR on a system that keeps its zones in another place.',
    );
  }
};
