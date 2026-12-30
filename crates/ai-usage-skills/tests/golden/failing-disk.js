/**
 * `node:fs/promises`, as far as an edit of a `SKILL.md` needs it. `disturb.js` has the TypeScript code use it, to do
 * something between two calls and to have one of them fail. Nothing waits for the disk.
 */
import disk from 'node:fs/promises';

/** Called with the name of the call and the last path that it is given. When one before a call throws, the call fails. */
export const on = { afterChange: () => undefined, beforeChange: () => undefined, beforeRead: () => undefined };

const isLock = (file) => file.endsWith('.ai-usage.lock');

const changing =
  (name, call) =>
  async (...files) => {
    const file = files.at(-1);
    if (isLock(file)) {
      return await call(...files);
    }
    await on.beforeChange(name, file);
    await call(...files);
    await on.afterChange(name, file);
  };

export const link = changing('link', disk.link);
export const rename = changing('rename', disk.rename);
export const unlink = changing('unlink', disk.unlink);

export const lstat = async (file) => {
  if (!isLock(file)) {
    await on.beforeRead('lstat', file);
  }
  return await disk.lstat(file);
};

export const open = async (file, flags, mode) => {
  if (isLock(file)) {
    return await disk.open(file, flags, mode);
  }
  if (flags === 'wx') {
    await on.beforeChange('open', file);
    // It is written whole or not at all. Half a text under its last name blocks the reader, and that is known of this code.
    return await disk.open(file, flags, mode);
  }
  await on.beforeRead('open', file);
  const handle = await disk.open(file, flags, mode);
  return {
    close: () => handle.close(),
    read: (...into) => handle.read(...into),
    stat: () => handle.stat(),
    sync: () => on.beforeChange('sync', file),
  };
};
