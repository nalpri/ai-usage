/**
 * Makes a tree of files from its description, and describes the one that is there afterwards.
 *
 * An entry has a `path` below the root and is a directory, or it has one of: `text` (`times` as often), `bytes` in base64,
 * `link` with what the link says, or `same` with the path of a file that it is another name of. `name` is the last name of
 * the path in base64 when it is no UTF-8. `mode` is the one it has in the end.
 */
import { createHash } from 'node:crypto';
import { chmod, link, lstat, mkdir, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const pathOf = (root, entry) => {
  const place = path.join(root, entry.path);
  return entry.name === undefined
    ? place
    : Buffer.concat([Buffer.from(`${place}/`), Buffer.from(entry.name, 'base64')]);
};

export const plant = async (root, entries) => {
  const modes = [];
  for (const entry of entries) {
    const place = pathOf(root, entry);
    if (entry.link !== undefined) {
      await symlink(entry.link.replaceAll('<root>', root), place);
      continue;
    }
    if (entry.same !== undefined) {
      await link(path.join(root, entry.same), place);
      continue;
    }
    const isFile = entry.text !== undefined || entry.bytes !== undefined;
    if (entry.text !== undefined) {
      await writeFile(place, entry.text.repeat(entry.times ?? 1));
    } else if (entry.bytes === undefined) {
      await mkdir(place, { recursive: true });
    } else {
      await writeFile(place, Buffer.from(entry.bytes, 'base64'));
    }
    modes.push([place, entry.mode ?? (isFile ? 0o644 : 0o755)]);
  }
  // What is below a directory comes after it, and has to be reached until it is done.
  for (const [place, mode] of modes.toReversed()) {
    await chmod(place, mode);
  }
};

const visit = async (root, directory, lines) => {
  const names = await readdir(directory, { encoding: 'buffer' });
  for (const name of names) {
    const place = Buffer.concat([directory, Buffer.from('/'), name]);
    const stat = await lstat(place);
    const mode = (stat.mode % 0o1000).toString(8);
    const shown = place.toString('latin1').slice(root.length + 1);
    if (stat.isSymbolicLink()) {
      lines.push(`${shown} -> ${(await readlink(place)).replaceAll(root, '<root>')}`);
    } else if (stat.isDirectory()) {
      lines.push(`${shown}/ ${mode}`);
      await chmod(place, 0o700);
      await visit(root, place, lines);
      await chmod(place, stat.mode % 0o1000);
    } else {
      await chmod(place, 0o600);
      const digest = createHash('sha256')
        .update(await readFile(place))
        .digest('hex');
      await chmod(place, stat.mode % 0o1000);
      lines.push(`${shown} ${mode} ${stat.nlink} ${digest}`);
    }
  }
};

/** Every entry with its mode and what it holds, and of a file how many names it has. */
export const listing = async (root) => {
  const lines = [];
  await visit(root, Buffer.from(root), lines);
  return lines;
};

export const changes = (before, after) => ({
  gone: before.filter((line) => !after.includes(line)).toSorted(),
  new: after.filter((line) => !before.includes(line)).toSorted(),
});

export const uproot = async (root) => {
  const open = async (directory) => {
    await chmod(directory, 0o700);
    for (const name of await readdir(directory, { encoding: 'buffer' })) {
      const place = Buffer.concat([directory, Buffer.from('/'), name]);
      if ((await lstat(place)).isDirectory()) {
        await open(place);
      }
    }
  };
  await open(Buffer.from(root));
  await rm(root, { force: true, recursive: true });
};
