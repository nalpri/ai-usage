import { spawn } from 'bun';

/**
 * Runs one program of the application, which ends with whoever started this:
 * `bun --no-orphans --no-env-file tools/start-production-child.ts <program> [arguments]`.
 *
 * The programs run in process groups of their own, so a supervisor that is killed without its graceful stop cannot end
 * them, and they do not watch it themselves. Bun does for this process, and ends the program with it.
 */

// The signals of a stop reach the whole group, the program among them. One more from here would be its second signal,
// on which it ends at once. This process only has to be there until the program is not.
process.on('SIGINT', () => undefined);
process.on('SIGTERM', () => undefined);

const child = spawn(process.argv.slice(2), { stderr: 'inherit', stdin: 'ignore', stdout: 'inherit' });
process.exitCode = await child.exited;
