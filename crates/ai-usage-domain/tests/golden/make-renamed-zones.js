/**
 * Writes `src/time_zone/renamed.txt`: the time zones that a host may be set to and that the TypeScript application calls by
 * another name, with that name. It asks a runtime for each name of a zone database.
 * `bun crates/ai-usage-domain/tests/golden/make-renamed-zones.js /usr/share/zoneinfo`
 */
import { readdirSync } from 'node:fs';
import path from 'node:path';

const [database] = process.argv.slice(2);
const NOT_ZONES = /^(posix|right)\/|\.|^(\+VERSION|leapseconds|leap-seconds|posixrules|SECURITY)$/;
const names = readdirSync(database, { recursive: true, withFileTypes: true })
  .filter((entry) => !entry.isDirectory())
  .map((entry) => path.relative(database, path.join(entry.parentPath, entry.name)))
  .filter((name) => !NOT_ZONES.test(name))
  .toSorted();
const SCRIPT = 'process.stdout.write(Intl.DateTimeFormat().resolvedOptions().timeZone)';
const nameOnHost = (name) =>
  Bun.spawnSync([process.execPath, '--no-env-file', '-e', SCRIPT], { env: { TZ: name } }).stdout.toString();

const renamed = names.map((name) => [name, nameOnHost(name)]).filter(([name, onHost]) => name !== onHost);
await Bun.write(
  path.join(import.meta.dir, '../../src/time_zone/renamed.txt'),
  renamed.map((pair) => `${pair.join(' ')}\n`).join(''),
);
