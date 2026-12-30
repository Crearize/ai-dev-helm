'use strict';

// 3.11.0 (#270): the values a design model may use as a state, and the input checks every kind of call shares.

/** A mistake in the model itself (not a violation of the design). */
class ModelError extends Error {}

const describe = (value) => {
  if (typeof value === 'number' || value === undefined) return String(value);
  if (typeof value === 'object') return (value.constructor && value.constructor.name) || 'object';
  return typeof value;
};

/**
 * The value as JSON text with sorted keys, so two equal states are one state whatever order their keys were written in.
 * Only what JSON keeps is accepted: JSON.stringify drops or changes the rest (Set -> {}, undefined -> gone, NaN ->
 * null), which would silently make different states equal.
 */
function canonical(value, at = '状態', open = []) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (typeof value !== 'object') throw new ModelError(`${at} に使えない値があります: ${describe(value)}`);
  if (open.includes(value)) throw new ModelError(`${at} が自分自身を含んでいます`);
  const within = [...open, value];
  if (Array.isArray(value)) {
    const items = [];
    for (let i = 0; i < value.length; i += 1) items.push(canonical(value[i], `${at}[${i}]`, within));
    return `[${items.join(',')}]`;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new ModelError(`${at} に使えない値があります: ${describe(value)}`);
  if (Object.getOwnPropertySymbols(value).length) throw new ModelError(`${at} のキーに Symbol は使えません`);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key], `${at}.${key}`, within)}`).join(',')}}`;
}

function freeze(value) {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

// ----- checks of a call's input -----

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function onlyKeys(spec, allowed, at) {
  if (!isObject(spec)) throw new ModelError(`${at} はオブジェクトで渡します`);
  const unknown = Object.keys(spec).filter((key) => !allowed.includes(key));
  if (unknown.length) throw new ModelError(`${at} に知らない項目があります: ${unknown.join(', ')}（使える項目: ${allowed.join(', ')}）`);
}

function text(value, at) {
  if (typeof value !== 'string' || !value.trim()) throw new ModelError(`${at} を文で書いてください`);
  return value;
}

function fn(value, at) {
  if (typeof value !== 'function') throw new ModelError(`${at} は関数で渡します`);
  return value;
}

/** { name: function } with at least `min` entries. */
function functions(value, at, min = 1) {
  const entries = value === undefined ? [] : Object.entries(isObject(value) ? value : (() => { throw new ModelError(`${at} は「名前: 関数」で渡します`); })());
  if (entries.length < min) throw new ModelError(`${at} が 1 つもありません`);
  for (const [name, f] of entries) fn(f, `${at}「${name}」`);
  return new Map(entries);
}

/** Run a function of the model; an exception in it is a mistake of the model, reported with the place. */
function call(at, f, ...args) {
  try {
    return f(...args);
  } catch (error) {
    if (error instanceof ModelError) throw error;
    throw new ModelError(`${at} の中で例外が起きました: ${error && error.message ? error.message : error}`);
  }
}

/** A rule answers true or false only; anything else (a string, undefined, a promise) would be read as "holds". */
function judge(at, f, ...args) {
  const answer = call(at, f, ...args);
  if (answer !== true && answer !== false) throw new ModelError(`${at} は true か false を返します（返った値: ${describe(answer)}）`);
  return answer;
}

/**
 * `broken`: designs broken on purpose. Every rule has to be named by the `breaks` of at least one of them, each of them
 * replaces something, and none replaces a rule - else the check that the rules can fail would prove nothing.
 */
function brokenDesigns(list, { replaceable, ruleNames, needsBreaks = true }) {
  if (!Array.isArray(list) || !list.length) throw new ModelError('broken（わざと壊した設計）が 1 つもありません');
  const names = new Set();
  const covered = new Set();
  for (const [i, item] of list.entries()) {
    const at = `broken[${i}]`;
    onlyKeys(item, ['name', ...(needsBreaks ? ['breaks'] : []), ...replaceable], at);
    text(item.name, `${at} の name`);
    if (names.has(item.name)) throw new ModelError(`broken の名前が重なっています: ${item.name}`);
    names.add(item.name);
    if (!replaceable.some((key) => item[key] !== undefined)) throw new ModelError(`broken「${item.name}」は何も差し替えていません（差し替えられる項目: ${replaceable.join(', ')}）`);
    if (!needsBreaks) continue;
    if (!Array.isArray(item.breaks) || !item.breaks.length) throw new ModelError(`broken「${item.name}」の breaks に、破れるはずの決まりを書いてください`);
    for (const rule of item.breaks) {
      if (!ruleNames.includes(rule)) throw new ModelError(`broken「${item.name}」の breaks に無い決まりがあります: ${rule}`);
      covered.add(rule);
    }
  }
  const missing = needsBreaks ? ruleNames.filter((name) => !covered.has(name)) : [];
  if (missing.length) throw new ModelError(`どの broken の breaks にも入っていない決まりがあります: ${missing.join('、')}`);
  return list;
}

module.exports = { ModelError, canonical, freeze, isObject, onlyKeys, text, fn, functions, call, judge, brokenDesigns };
