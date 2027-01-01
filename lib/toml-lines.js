'use strict';

// 3.11.1 (#279): edits a TOML text in its own lines, so the product's comments, order and spelling stay. It only finds
// where each statement is; what the text means is toml.parse's, which the caller asks again about the result
// (codex-runtime.js writes nothing unless the values are the ones wanted).

const BARE = /[A-Za-z0-9_-]/;

/** The end of the string that starts at `at` (one line or several). */
function stringEnd(text, at) {
  const quote = text[at];
  const long = text.startsWith(quote.repeat(3), at);
  let i = at + (long ? 3 : 1);
  for (; i < text.length; i += 1) {
    if (quote === '"' && text[i] === '\\') { i += 1; continue; }
    if (!long && text[i] === '\n') break;
    if (!text.startsWith(long ? quote.repeat(3) : quote, i)) continue;
    i += long ? 3 : 1;
    // A long string may end in up to two quotes of its own.
    for (let extra = 0; long && extra < 2 && text[i] === quote; extra += 1) i += 1;
    return i;
  }
  throw new Error('unclosed string');
}

const blanks = (text, at) => { while (text[at] === ' ' || text[at] === '\t') at += 1; return at; };

/** A key, dotted or not: { path, end }. */
function keyAt(text, at) {
  const path = [];
  for (let i = blanks(text, at); ;) {
    const from = i;
    if (text[i] === '"' || text[i] === "'") {
      i = stringEnd(text, i);
      path.push(text[from] === '"' ? JSON.parse(text.slice(from, i)) : text.slice(from + 1, i - 1));
    } else {
      while (i < text.length && BARE.test(text[i])) i += 1;
      if (i === from) throw new Error('no key');
      path.push(text.slice(from, i));
    }
    i = blanks(text, i);
    if (text[i] !== '.') return { path, end: i };
    i = blanks(text, i + 1);
  }
}

/** The end of the value that starts at `at`, and whether it holds a comment (an array over several lines can). */
function valueEnd(text, at) {
  let depth = 0;
  let comment = false;
  let i = at;
  while (i < text.length) {
    const c = text[i];
    if (c === '"' || c === "'") { i = stringEnd(text, i); continue; }
    if (c === '#' || c === '\n') {
      if (!depth) break;
      if (c === '#') { comment = true; while (i < text.length && text[i] !== '\n') i += 1; continue; }
    }
    if (c === '[' || c === '{') depth += 1;
    if (c === ']' || c === '}') depth -= 1;
    i += 1;
  }
  return { end: at + text.slice(at, i).trimEnd().length, comment };
}

/**
 * The statements of `text`, in order: { kind: 'table' | 'array' | 'key' | 'other', start, end (after the line break),
 * path, tail (the comment after it, or ''), valueFrom, valueTo, innerComment }. Blank lines and comments are 'other'.
 */
function statements(text) {
  const out = [];
  for (let start = 0; start < text.length;) {
    const at = blanks(text, start);
    const item = { kind: 'other', start };
    let i = at;
    if (text[at] === '[') {
      item.kind = text[at + 1] === '[' ? 'array' : 'table';
      const key = keyAt(text, at + (item.kind === 'array' ? 2 : 1));
      item.path = key.path;
      i = key.end + (item.kind === 'array' ? 2 : 1);
    } else if (at < text.length && !'#\r\n'.includes(text[at])) {
      const key = keyAt(text, at);
      if (text[key.end] !== '=') throw new Error('no value');
      item.kind = 'key';
      item.path = key.path;
      item.valueFrom = blanks(text, key.end + 1);
      const value = valueEnd(text, item.valueFrom);
      item.valueTo = value.end;
      item.innerComment = value.comment;
      i = value.end;
    }
    const line = text.indexOf('\n', i);
    item.end = line < 0 ? text.length : line + 1;
    item.tail = text.slice(i, item.end).trim();
    out.push(item);
    start = item.end;
  }
  return out;
}

/**
 * `text` with these changes: the [[rules]] elements at the places in `removeRules` gone (their headers and keys only -
 * comments and blank lines stay, also one at the end of a removed line), an empty `rules = []` gone (dropEmptyRules),
 * and under the [agents] header the `replace` values put in and the `add` keys written (a table of its own at the end
 * when there is no such header).
 */
function editStatements(text, { removeRules = new Set(), dropEmptyRules = false, add = {}, replace = {} }) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const list = statements(text);
  const added = Object.entries(add).map(([key, value]) => `${key} = ${JSON.stringify(value)}${eol}`).join('');
  let out = '';
  let table = [];
  let rule = -1;
  let placed = added === '';
  let dotted = false;
  for (const item of list) {
    const own = text.slice(item.start, item.end);
    if (item.kind === 'table' || item.kind === 'array') table = item.path;
    if (item.kind === 'array' && item.path.length === 1 && item.path[0] === 'rules') rule += 1;
    const wholeRules = item.kind === 'key' && !table.length && item.path.length === 1 && item.path[0] === 'rules';
    const gone = item.kind !== 'other' && ((table[0] === 'rules' && removeRules.has(rule)) || (wholeRules && (dropEmptyRules || removeRules.size > 0)));
    if (gone) {
      if (item.innerComment) throw new Error('a comment inside the value would be lost');
      if (item.tail) out += item.tail + (own.endsWith('\n') ? eol : '');
      continue;
    }
    dotted ||= item.kind === 'key' && !table.length && item.path[0] === 'agents';
    const inAgents = table.length === 1 && table[0] === 'agents';
    if (item.kind === 'key' && inAgents && item.path.length === 1 && Object.hasOwn(replace, item.path[0])) {
      out += text.slice(item.start, item.valueFrom) + JSON.stringify(replace[item.path[0]]) + text.slice(item.valueTo, item.end);
      continue;
    }
    out += own;
    if (!placed && item.kind === 'table' && inAgents) {
      out += (own.endsWith('\n') ? '' : eol) + added;
      placed = true;
    }
  }
  // agents.enabled = true beside an [agents] header is not valid TOML, though toml.parse takes it: Codex would refuse the file.
  if (!placed && dotted) throw new Error('agents is written without a header');
  if (!placed) out += `${out === '' || out.endsWith('\n') ? '' : eol}${out.trim() === '' ? '' : eol}[agents]${eol}${added}`;
  return out;
}

module.exports = { editStatements };
