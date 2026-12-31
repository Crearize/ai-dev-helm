'use strict';

// 3.11.0 (#270): one model file, run in a process of its own (index.js starts it and stops it at the time limit).
// Results go to the parent call by call, so a file that is stopped keeps the calls it finished.
// Messages out: names, z3 (asks for the place of Z3), result, problem, done. Message in: z3 { dir | error }.

const path = require('node:path');
const { createRequire } = require('node:module');
const { pathToFileURL } = require('node:url');
const { ModelError } = require('./state');
const { runExplore } = require('./explore');
const { runEnumerate } = require('./enumerate');
const { runWithZ3 } = require('./prove');
const { settle } = require('./verdict');

const KINDS = ['explore', 'prove', 'compatible', 'enumerate'];
const send = (message) => new Promise((resolve) => { process.send(message, () => resolve()); });

let context = null;
let deadline = Infinity;
function loadZ3() {
  context ||= (async () => {
    const asked = Date.now();
    try {
      const answer = await new Promise((resolve) => {
        process.once('message', resolve);
        send({ type: 'z3' });
      });
      if (answer.error) throw new Error(answer.error);
      try {
        const { init } = createRequire(path.join(answer.dir, 'package.json'))('z3-solver');
        const { Context } = await init();
        return new Context('main');
      } catch (error) {
        throw new Error(`${error.message}（${answer.dir} を消して実行し直すと、入れ直します）`);
      }
    } finally {
      deadline += Date.now() - asked; // waiting for Z3 is not the model's time, whether it comes or not
    }
  })();
  return context;
}

async function main(file, budgetMs, maxStates) {
  deadline = Date.now() + budgetMs;
  const made = [];
  const api = Object.fromEntries(KINDS.map((kind) => [kind, (spec) => {
    const item = { kind, spec };
    made.push(item);
    return item;
  }]));
  const loaded = await import(pathToFileURL(file).href);
  if (typeof loaded.default !== 'function') throw new ModelError('export default ({ explore, prove, compatible, enumerate }) => [ … ] の形で書いてください');
  const calls = await loaded.default(api);
  if (!Array.isArray(calls) || !calls.length) throw new ModelError('検査の呼び出しが 1 つもありません');
  if (calls.some((item) => !made.includes(item))) throw new ModelError('返す配列には、explore・prove・compatible・enumerate の結果だけを入れてください');
  if (new Set(calls).size !== made.length || calls.length !== made.length) throw new ModelError('作った呼び出しのうち、返していないもの（または 2 回返したもの）があります');
  const names = calls.map(({ spec }) => (spec && typeof spec.name === 'string' ? spec.name : ''));
  const repeated = names.filter((name, i) => name && names.indexOf(name) !== i);
  if (repeated.length) throw new ModelError(`呼び出しの名前が重なっています: ${repeated.join('、')}`);
  await send({ type: 'names', calls: calls.map(({ kind }, i) => ({ kind, name: names[i] || `${i + 1} 番目の ${kind}` })) });
  for (const [i, { kind, spec }] of calls.entries()) {
    const started = Date.now();
    let result;
    try {
      if (kind === 'explore') result = runExplore(spec, { deadline, maxStates });
      else if (kind === 'enumerate') result = runEnumerate(spec, { deadline, maxStates });
      else result = await runWithZ3(kind, spec, { deadline: () => deadline, loadZ3 });
    } catch (error) {
      if (!(error instanceof ModelError)) throw error;
      result = { rules: [], problems: [error.message], covered: null, measure: '' };
    }
    await send({ type: 'result', i, result: { ...settle(result), scope: (spec && spec.scope) || '', notCovered: (spec && spec.notCovered) || '', ms: Date.now() - started } });
  }
}

const [file, budgetMs, maxStates] = process.argv.slice(2);
main(file, Number(budgetMs), Number(maxStates))
  .then(() => send({ type: 'done' }))
  .catch((error) => send({ type: 'problem', message: error instanceof ModelError ? error.message : `${error && error.stack ? error.stack.split('\n').slice(0, 4).join('\n') : error}` }))
  // Z3 leaves threads running that would keep the process open.
  .finally(() => process.exit(0));
