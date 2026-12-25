/**
 * Writes fixture files from inside the sandbox: `bun write-files.ts` with the files as JSON on standard input.
 * The product may have replaced any path by a link. Followed here, a link reaches nothing the sandbox does not hold.
 */
import { appendFileSync, chmodSync, lstatSync, mkdirSync, renameSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = '/work';

const isLink = (target: string): boolean => lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() === true;

/** Whether `relativePath`, or a directory above it, is a link. */
const goesThroughLink = (relativePath: string): boolean => {
  const segments = relativePath.split('/');
  return segments.some((_, index) => isLink(path.join(ROOT, ...segments.slice(0, index + 1))));
};

interface WrittenFile {
  readonly appended?: true;
  readonly content: string;
  readonly encoding?: 'base64';
  readonly mode?: string;
  readonly modifiedAt?: string;
}

const files = JSON.parse(await Bun.stdin.text()) as Record<string, WrittenFile>;
const refused = Object.keys(files).filter(goesThroughLink);
if (refused.length === 0) {
  for (const [relativePath, { appended = false, content, encoding = 'utf8', mode, modifiedAt }] of Object.entries(
    files,
  )) {
    const target = path.join(ROOT, relativePath);
    const bytes = Buffer.from(content, encoding);
    mkdirSync(path.dirname(target), { mode: 0o700, recursive: true });
    // Replaced by rename: a running process keeps the file it opened. One that grows stays the file it is.
    const written = appended ? target : `${target}.${crypto.randomUUID()}`;
    if (appended) {
      // Throws when there is none: adding to nothing would only write it.
      lstatSync(target);
      appendFileSync(target, bytes);
    } else {
      writeFileSync(written, bytes, { flag: 'wx', mode: 0o600 });
    }
    if (mode !== undefined) {
      chmodSync(written, Number.parseInt(mode, 8));
    }
    if (modifiedAt !== undefined) {
      // As dates: a number of seconds is a double, which puts most milliseconds a little too early.
      utimesSync(written, new Date(modifiedAt), new Date(modifiedAt));
    }
    if (!appended) {
      renameSync(written, target);
    }
  }
}
process.stdout.write(`${JSON.stringify({ refused })}\n`);
