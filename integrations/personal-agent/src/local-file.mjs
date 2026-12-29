import { constants, openSync, closeSync, fstatSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, normalize } from 'node:path';

/** @param {unknown} path @returns {path is string} */
export function isLocalAbsolutePath(path) {
  return typeof path === 'string' && isAbsolute(path) && normalize(path) === path && !/[\x00-\x1f]/.test(path);
}

/** Bounded regular-file reads; never return filesystem error details.
 * @param {string} path @param {number} limit @param {boolean} [privateFile]
 */
export function readLocalFile(path, limit, privateFile = false) {
  let fd;
  try {
    if (!isLocalAbsolutePath(path) || realpathSync(path) !== path) throw new Error();
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > limit || (privateFile && ((info.mode & 0o077) !== 0 || info.nlink !== 1 || info.uid !== process.getuid?.()))) throw new Error();
    const buffer = Buffer.alloc(limit + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, null);
      if (!count) break;
      size += count;
    }
    if (size > limit) throw new Error();
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, size));
  } catch {
    throw new Error('Local file is unavailable or unsafe.');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
