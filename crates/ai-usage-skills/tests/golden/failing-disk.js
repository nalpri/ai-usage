/**
 * `node:fs/promises`, as far as an edit of a `SKILL.md` needs it. `disturb.js` has the TypeScript code use it, to hear of
 * every call before it is made. Nothing waits for the disk.
 *
 * Nobody hears that a file is closed. It changes nothing on the disk, and Rust does not say whether it failed.
 */
import disk from 'node:fs/promises';
import path from 'node:path';

/**
 * `call` gets the name of the call and those of its files. When it throws, the call is not made. Of a text it also gets a
 * way to write the first half.
 */
export const on = { call: async () => undefined };

const isLock = (file) => file.endsWith('.ai-usage.lock');

const named =
  (name, call) =>
  async (...files) => {
    if (!files.some(isLock)) {
      await on.call([name, ...files.map((file) => path.basename(file))].join(' '));
    }
    return await call(...files);
  };

export const link = named('link', disk.link);
export const lstat = named('lstat', disk.lstat);
export const rename = named('rename', disk.rename);
export const unlink = named('unlink', disk.unlink);

export const open = async (file, flags, mode) => {
  if (isLock(file)) {
    return Object.assign(await disk.open(file, flags, mode), { sync: async () => undefined });
  }
  // Only a directory is opened by plain flags, to be synced.
  const name = flags === 0 ? '.' : path.basename(file);
  await on.call(`${flags === 'wx' ? 'create' : 'open'} ${name}`);
  const handle = await disk.open(file, flags, mode);
  return {
    chmod: async (own) => {
      await on.call(`chmod ${name}`);
      await handle.chmod(own);
    },
    close: () => handle.close(),
    read: async (...into) => {
      await on.call(`read ${name}`);
      return await handle.read(...into);
    },
    stat: async () => {
      await on.call(`stat ${name}`);
      return await handle.stat();
    },
    sync: () => on.call(`sync ${name}`),
    writeFile: async (text) => {
      const bytes = Buffer.from(text);
      await on.call(`write ${name}`, () => handle.writeFile(bytes.subarray(0, Math.floor(bytes.length / 2))));
      await handle.writeFile(bytes);
    },
  };
};
