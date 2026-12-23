/**
 * Writes fixture files from inside the sandbox: `bun write-files.ts` with the files as JSON on standard input.
 * The product may have replaced any path by a link. Followed here, a link reaches nothing the sandbox does not hold.
 */
import { lstatSync, mkdirSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = '/work';

const isLink = (target: string): boolean => lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() === true;

/** Whether `relativePath`, or a directory above it, is a link. */
const goesThroughLink = (relativePath: string): boolean => {
  const segments = relativePath.split('/');
  return segments.some((_, index) => isLink(path.join(ROOT, ...segments.slice(0, index + 1))));
};

const files = JSON.parse(await Bun.stdin.text()) as Record<string, { content: string; modifiedAt?: string }>;
const refused = Object.keys(files).filter(goesThroughLink);
if (refused.length === 0) {
  for (const [relativePath, { content, modifiedAt }] of Object.entries(files)) {
    const target = path.join(ROOT, relativePath);
    mkdirSync(path.dirname(target), { mode: 0o700, recursive: true });
    // Replaced by rename: a running process keeps the file it opened.
    const staged = `${target}.${crypto.randomUUID()}`;
    writeFileSync(staged, content, { flag: 'wx', mode: 0o600 });
    if (modifiedAt !== undefined) {
      utimesSync(staged, Date.parse(modifiedAt) / 1000, Date.parse(modifiedAt) / 1000);
    }
    renameSync(staged, target);
  }
}
process.stdout.write(`${JSON.stringify({ refused })}\n`);
