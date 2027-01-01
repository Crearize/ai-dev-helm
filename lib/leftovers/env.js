'use strict';

/**
 * Is an `.env` of a worktree the copy of the main checkout's that the harness has its users make (3.11.1, #279): the
 * same lines but for the ports and for the name of the worktree added to a value? Every other difference is somebody's
 * work. Only the answer leaves this file, never a value.
 */

const fs = require('fs');

const ENV_FILE = /^\.env(\..+)?$/;
const MAX_BYTES = 1024 * 1024;
// Stands for a port. In no file that is compared.
const PORT = '\0';
const LOCAL_PORT = /(^|[\s,/"'])(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|host\.docker\.internal):\d{1,5}(?=$|[\s,/?#"'])/g;

/** The value with the numbers in the place of a port taken out. `admin:1111`, `postgres:16` and `09:30` are no ports. */
function withoutPorts(key, value) {
  // Only as its last word: PORT_TIMEOUT and MAX_PORT_RETRIES are no ports.
  if (/(?:^|_)ports?$/i.test(key) && /^\d{1,5}$/.test(value)) return PORT;
  const at = value.lastIndexOf('@');
  const parts = value.split('://');
  // What is before the last `@` may be a password.
  // `docker://postgres:16` is a version.
  if (parts.length === 2 && !/@|docker|oci/i.test(parts[0])) {
    const host = Math.max(at + 1, parts[0].length + 3);
    value = value.slice(0, host) + value.slice(host).replace(/^(\[[^\]]*\]|[A-Za-z0-9._-]+):\d{1,5}(?=[/?#]|$)/, `$1:${PORT}`);
  }
  return at === -1 ? value.replace(LOCAL_PORT, `$1$2:${PORT}`) : value;
}

/** Is `value` the main checkout's with the name of the worktree added, and one `-` or `_` that joins it? */
function onlyNamed(value, main, folder) {
  // `""` and `# a comment` are as empty as nothing: then the name was put there, not added.
  if (!/[A-Za-z0-9\x80-\xff]/.test(main.split('#')[0])) return false;
  return [folder, folder.replace(/-/g, '_')].some((name) => {
    for (let i = value.indexOf(name, value.lastIndexOf('@') + 1); i !== -1; i = value.indexOf(name, i + 1)) {
      const [before, after] = [value.slice(0, i), value.slice(i + name.length)];
      // A short name such as `a` is in many a word.
      if (/[A-Za-z0-9\x80-\xff]$/.test(before) || /^[A-Za-z0-9\x80-\xff]/.test(after)) continue;
      if ([before + after, before.replace(/[-_]$/, '') + after, before + after.replace(/^[-_]/, '')].includes(main)) return true;
    }
    return false;
  });
}

const linesOf = (text) => text.replace(/^\xef\xbb\xbf/, '').split('\n').map((line) => line.replace(/[ \t\r]+$/, ''));
const pairOf = (line) => { const m = /^(?:export[ \t]+)?([A-Za-z_]\w*)=(.*)$/.exec(line); return m && { key: m[1], value: m[2] }; };

/** Both texts and the name are read byte by byte (latin1), so that no two different bytes look the same. */
function isCopiedText(text, mainText, folder) {
  const mainLines = linesOf(mainText);
  const same = new Set(mainLines);
  const mainPairs = mainLines.map(pairOf).filter(Boolean);
  return linesOf(text).every((line) => {
    if (!line || same.has(line)) return true;
    const pair = pairOf(line);
    if (!pair) return false;
    const value = withoutPorts(pair.key, pair.value);
    return mainPairs.filter(({ key }) => key === pair.key).some((other) => {
      const main = withoutPorts(other.key, other.value);
      return value === main || onlyNamed(value, main, folder);
    });
  });
}

/** @param {string} folder the name of the worktree's folder */
function isCopiedEnv(file, mainFile, folder) {
  const texts = [];
  for (const at of [file, mainFile]) {
    const st = fs.lstatSync(at, { throwIfNoEntry: false });
    if (!st || !st.isFile() || st.size > MAX_BYTES) return false;
    const text = fs.readFileSync(at, 'latin1');
    if (text.includes('\0')) return false;
    texts.push(text);
  }
  return isCopiedText(...texts, Buffer.from(folder).toString('latin1'));
}

module.exports = { isCopiedEnv, isCopiedText, ENV_FILE };
