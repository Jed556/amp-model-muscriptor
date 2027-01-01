import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const maxBytes = 64 * 1024;
const formats = new Map([
  ['png', 'png'], ['jpg', 'jpeg'], ['jpeg', 'jpeg'], ['webp', 'webp'],
]);

function fileFormat(name) {
  const format = formats.get(name.split('.').at(-1).toLowerCase());
  if (!format || !name.includes('.') || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name)) {
    throw Error('Expected a PNG, JPEG or WebP icon file name without a path');
  }
  return format;
}

function checkBytes(bytes, format) {
  if (bytes.length > maxBytes) throw Error('The icon exceeds 64 KiB');
  const matches = format === 'png' ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    : format === 'jpeg' ? bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
    : bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
  if (!matches) throw Error('The icon header does not match its image format');
}

export function validateIcon(icon, published) {
  if (!icon.startsWith('data:') && !published) {
    fileFormat(icon);
    return;
  }
  if (icon.length > 'data:image/webp;base64,'.length + 4 * Math.ceil(maxBytes / 3)) throw Error('The icon exceeds 64 KiB');
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(icon);
  if (!match) throw Error('Published icons must be inline PNG, JPEG or WebP data URLs');
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.toString('base64') !== match[2]) throw Error('Invalid icon base64');
  checkBytes(bytes, match[1]);
}

// Embed artwork once in the catalog. Opening a model list needs no image server
// or worker download, and changing the artwork leaves model revisions intact.
export async function embedIcon(icon, directory) {
  if (typeof icon !== 'string') throw Error('Expected an icon file name or data URL');
  if (icon.startsWith('data:')) {
    validateIcon(icon, true);
    return icon;
  }
  const format = fileFormat(icon);
  const path = join(directory, icon);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > maxBytes) throw Error('Expected a regular icon file up to 64 KiB');
  const bytes = await readFile(path);
  checkBytes(bytes, format);
  return 'data:image/' + format + ';base64,' + bytes.toString('base64');
}
