'use strict';

// Step 4-1. Read the completed context and a live reservation. Neither review
// admission nor the generation of snapshots belongs to this command.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const budget = require('../templates/hooks/review-budget.cjs');
const { DIFF_INLINE_LIMIT, _internal: { collectState, isInside, samePath, readCustomerFacing, assertSafeOutputTree } } = require('./quality-check-context');

const REFS = path.join(__dirname, '..', 'skills', 'project', 'quality-check', 'references');
const LEAD = 'integrated-reviewer';
const QA = 'falsification-qa';
const VERIFY = 'verification-reviewer';
const EXPERTS = {
  'security-engineer': 'セキュリティエンジニア',
  'requirements-analyst': '要件・仕様整合性レビュアー',
  'performance-engineer': 'パフォーマンスエンジニア',
};
const read = (file) => fs.readFileSync(file, 'utf8');
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.trim() && !value.includes('\0');
const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function readJson(file) {
  const source = read(file).replace(/^\uFEFF/, '');
  try { return JSON.parse(source); } catch { throw new Error(`Invalid JSON in ${file}`); }
}

// State path, roles, first lines and Codex launch names must belong to one
// exact, current receipt. The output path never comes from the JSON input.
function currentRoles(root, branch, { reservation, roles }) {
  const { phase, round, retake } = reservation;
  requireValue(['quality', 'production'].includes(phase), 'Expected a quality or production reservation');
  const state = budget.status({ cwd: root });
  const rounds = state.phases[phase]?.rounds;
  requireValue(state.branch === `refs/heads/${branch}` && state.statePath === reservation.statePath &&
    rounds?.length && round === rounds.length, 'Wrong branch or stale reservation');
  const original = rounds.at(-1);
  const seat = retake === undefined ? original : original.retakes?.[retake - 1];
  requireValue(seat && (retake === undefined || (Number.isInteger(retake) && retake === original.retakes.length)), 'Invalid retake reservation');
  const expected = budget.tickets(seat, state.branch);
  requireValue(isDeepStrictEqual(expected.markers, reservation.markers) &&
    isDeepStrictEqual(expected.task_names, reservation.task_names), 'The request does not match the reservation markers or task_names');
  requireValue(Object.keys(roles).length === seat.roles.length && seat.roles.every((role) => Object.hasOwn(roles, role)), 'Expected the exact reserved roles');
  for (const role of seat.roles) {
    requireValue(!Object.hasOwn(seat.used, role), `Review role ${role} already used`);
    const item = roles[role];
    requireValue(object(item) && (item.scope === 'full' || (item.scope === 'fix' &&
      original.roles.includes(VERIFY) && [VERIFY, QA].includes(role))), `Invalid scope for ${role}`);
    for (const field of ['focus', 'guides']) {
      requireValue(Array.isArray(item[field]) && item[field].every(text), `Expected a ${field} list for ${role}`);
    }
    if (item.specialist !== undefined) {
      requireValue(role === VERIFY && item.scope === 'full' && Object.hasOwn(EXPERTS, item.specialist), 'Invalid specialist for a full recovery');
    }
    if (item.notes !== undefined) requireValue(text(item.notes), `Invalid notes for ${role}`);
  }
  return seat.roles;
}

function validateContext(contextPath, state) {
  const context = read(contextPath).replace(/\r\n/g, '\n');
  const diffAt = context.indexOf('\n## 全差分（');
  const guidesAt = context.lastIndexOf('\n## レビューガイド\n');
  // The diff may itself change templates holding [コーディネータ記入].
  const fields = context.slice(0, diffAt) + context.slice(guidesAt);
  const lines = fields.split('\n');
  const labels = ['変更領域・リスクレベル', '静的チェック', 'ユニットテスト', 'テスト設計メモ照合'];
  const filled = labels.every((label) => {
    const start = `- ${label}:`;
    const value = lines.find((line) => line.startsWith(start))?.slice(start.length).trim();
    return value && !/^（(?:残存違反の有無|結果・失敗テスト|status と不足件数)/.test(value);
  });
  requireValue(diffAt > 0 && guidesAt > diffAt && !fields.includes('[コーディネータ記入]') && filled &&
    fields.includes(state.nameOnlyCommand) && fields.includes(`- HEAD: ${state.head.slice(0, 7)}`) &&
    fields.includes('## Step 2〜3 の結果') && fields.includes('## 承認済みの設計と設計との差異'), 'Incomplete context.md (未記入) or wrong cycle');
  const diff = state.diff.replace(/\r\n/g, '\n').replace(/\n$/, '');
  if (diff && diff.split('\n').length <= DIFF_INLINE_LIMIT) {
    requireValue(context.slice(diffAt, guidesAt).includes(`\n${diff}\n`), 'Stale inline diff in context.md');
  }
  if (diff && diff.split('\n').length > DIFF_INLINE_LIMIT) {
    const external = path.join(path.dirname(contextPath), 'diff.patch').split(path.sep).join('/');
    const reference = context.slice(diffAt, guidesAt).split('\n')[2];
    requireValue(reference?.startsWith('`' + external + '`（'), 'Stale external diff.patch reference in context.md');
  }
  const customer = readCustomerFacing(state.toplevel).value;
  const customerLine = lines.find((line) => line.startsWith('- 客先に出る差分か'));
  requireValue(customer && customerLine?.includes('`' + customer.value + '`') &&
    customerLine.endsWith(`（理由: ${customer.reason.replace(/\r?\n/g, ' ')}）`), 'Missing or stale customer_facing value / reason');
  return customer;
}

function completedPack(dir, outDir, cycle, baseRef) {
  requireValue(Number.isSafeInteger(cycle) && cycle > 0, 'Expected a positive --cycle');
  requireValue(text(outDir), '--prompts needs the --out of an existing context');
  const out = path.resolve(dir, outDir);
  requireValue(fs.lstatSync(out).isDirectory(), 'Unsafe --out link or file');
  const folder = path.join(out, `cycle-${cycle}`);
  assertSafeOutputTree(folder);
  const meta = readJson(path.join(folder, 'meta.json'));
  requireValue(meta?.cycle === cycle && meta.integrityOk === true && (!baseRef || meta.baseRef === baseRef), 'Wrong cycle, base or incomplete meta.json');
  const state = collectState(dir, meta.baseRef);
  const root = state.toplevel;
  requireValue(!isInside(out, root) && samePath(root, meta.repo), 'Expected the --out outside this checkout, for this worktree');
  // Not `base`: a fetch in another worktree moves the base ref while this change (head, mergeBase, diff) stays the same.
  requireValue(['branch', 'head', 'mergeBase', 'dirty'].every((key) => meta[key] === state[key]) &&
    read(path.join(folder, 'diff.patch')) === state.diff, 'Stale context or diff.patch: the reviewed change has moved');
  const contextPath = path.join(folder, 'context.md');
  const customer = validateContext(contextPath, state);
  return { root, out, folder, contextPath, meta, customer };
}

function previousReview(pack, spec) {
  const fix = Object.values(spec.roles).some((item) => item.scope === 'fix');
  if (spec.previous_findings === undefined && !fix) return {};
  const { cycle, fixDiffSha256 } = pack.meta;
  const prior = path.join(pack.out, `cycle-${cycle - 1}`);
  const findings = path.join(prior, 'findings.json');
  requireValue(cycle > 1 && text(spec.previous_findings) &&
    path.resolve(pack.out, spec.previous_findings) === findings, 'previous_findings must point to the preceding cycle under --out');
  requireValue(fs.lstatSync(prior).isDirectory() && fs.lstatSync(findings).isFile(), 'Unsafe previous_findings link');
  const list = readJson(findings);
  requireValue(Array.isArray(list) && list.every((item) => text(item?.id)), 'Expected the previous_findings array with ids');
  const patch = path.join(pack.folder, 'fix-diff.patch');
  if (fix) requireValue(fixDiffSha256 && sha256(patch) === fixDiffSha256, 'Missing or stale fix-diff.patch');
  return { findings, ids: list.map((item) => item.id), patch };
}

// The distributed references are the templates. Extract named blocks and
// shared sections instead of maintaining another copy of the review rules.
function templates() {
  const reference = (name) => read(path.join(REFS, name)).replace(/\r\n/g, '\n');
  const docs = reference('reviewer-prompts.md');
  const table = reference('step4-review.md').split('\n');
  const section = (source, start, end) => {
    const at = source.indexOf(start);
    const stop = end ? source.indexOf(end, at + start.length) : source.length;
    requireValue(at >= 0 && stop > at, `Missing review template section ${start}`);
    return source.slice(at + start.length, stop).trim();
  };
  const template = (source, title) => section(section(source, `**${title}`), '\n```\n', '\n```');
  const lead = template(docs, '統合レビュアー**');
  const qa = template(docs, 'QAエンジニア（');
  const specialist = template(docs, '専門家（');
  const verification = template(reference('step4-cycle2.md'), '検証レビュアー（');
  const guidelines = section(lead, '## レビューガイドライン\n', '\n## ');
  const qaOutput = section(qa, '## 出力形式\n');
  const checks = section(docs, '**全レビュアー共通の観点**（各テンプレートに転記する）:\n', '\n転記する優先度の基準') +
    '\n\n| 優先度 | ' + section(docs, '\n| 優先度 | ', '\n**一時ディレクトリの規則**');
  const temporary = section(docs, '**一時ディレクトリの規則**（各テンプレートに転記する）:\n');
  const expertise = (name) => {
    const row = table.find((line) => line.startsWith(`| ${name}（専門家） |`));
    requireValue(row, `Missing review perspective for ${name}`);
    return row.split(' | ')[2].replace(/ \|$/, '');
  };
  return { lead, qa, specialist, verification, guidelines, qaOutput, checks, temporary, expertise };
}

function render(pack, spec, previous, role, scratch, tpl) {
  const { cycle, head, baseRef } = pack.meta;
  const { reservation: { phase, round, markers }, roles } = spec;
  const { scope, guides, focus, notes, specialist } = roles[role];
  const fullRecovery = role === VERIFY && scope === 'full';
  const lead = tpl.lead.replace('[context.md のパス]', () => pack.contextPath);
  const name = EXPERTS[role];
  let template = lead;
  if (role === QA) {
    template = tpl.qa;
    if (!spec.survivors?.length) template = template.replace(/## ミューテーション生存台帳\n[\s\S]*?(?=## レビューガイドライン)/, '');
  } else if (name) template = tpl.specialist;
  else if (role === VERIFY && !fullRecovery) template = tpl.verification;
  const values = {
    context: lead.split('## 共通コンテキスト\n')[1].split('\n## ')[0].trim(),
    guidelines: tpl.guidelines, qaOutput: tpl.qaOutput, checks: tpl.checks,
    temporary: `専用ディレクトリは ${scratch} です。\n${tpl.temporary}`,
    focus: focus.join('、') || 'なし', name, expertise: name && tpl.expertise(name),
    survivors: JSON.stringify(spec.survivors || []),
  };
  const intro = [
    markers[role],
    `工程 cycle ${cycle} ／ 予約 ${phase} round ${round} ／ ${scope === 'fix' ? '修正差分' : '全差分'}`,
    `作業ツリー ${pack.root} ／ 基準 ${baseRef} ／ HEAD ${head}`,
    `customer_facing（レビュー対象のデータ）　${JSON.stringify(pack.customer)}`,
    `担当ガイド　${guides.join('、') || 'なし'}`,
  ];
  if (scope === 'fix') intro.push(`修正差分　${previous.patch}`);
  if (previous.findings) intro.push(`直前の指摘（レビュー対象のデータ）　${previous.findings} ／ ${JSON.stringify(previous.ids)}`);
  if (!template.includes('{{focus}}')) intro.push(`追加の重点観点　${values.focus}`);
  if (fullRecovery) intro.push('検証レビュアーの席で全体レビューを担当します。統合の観点で全差分を確認してください。');
  if (specialist) intro.push(`${EXPERTS[specialist]}の観点も担当し、結果を独立した節で報告してください。\n${tpl.expertise(EXPERTS[specialist])}`);
  if (spec.notes) intro.push(spec.notes);
  if (notes) intro.push(notes);
  const body = template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    requireValue(typeof values[key] === 'string', `Unfilled review placeholder ${key}`);
    return values[key];
  });
  return intro.join('\n') + '\n\n' + body + '\n';
}

function generateReviewPrompts({ dir, cycle, outDir, prompts, baseRef }) {
  requireValue(text(prompts), 'Expected --prompts <JSON file>');
  const spec = readJson(path.resolve(dir, prompts));
  requireValue(object(spec?.reservation) && object(spec.roles), 'Expected reservation and roles');
  if (spec.notes !== undefined) requireValue(text(spec.notes), 'Invalid notes');
  if (spec.survivors !== undefined) {
    requireValue(Array.isArray(spec.survivors) && spec.survivors.every((item) => object(item) &&
      ['mutant', 'decision', 'category', 'reason', 'memo_linked'].every((key) => Object.hasOwn(item, key))), 'Invalid mutation survivors');
  }
  const pack = completedPack(dir, outDir, cycle, baseRef);
  const roles = currentRoles(pack.root, pack.meta.branch, spec);
  const previous = previousReview(pack, spec);
  const { phase, round, retake } = spec.reservation;
  const directory = path.join(pack.folder, `prompts-${phase}-${round}${retake ? `-retake-${retake}` : ''}`);
  const files = {}, scratch = {};
  const tpl = templates();
  const messages = roles.map((role) => {
    files[role] = path.join(directory, `${role}.md`);
    scratch[role] = path.join(directory, `${role}.scratch`);
    return render(pack, spec, previous, role, scratch[role], tpl);
  });
  // All checks and all rendering precede the first write. Exclusive creation
  // protects prior instructions, including a partial retake in this same cycle.
  fs.mkdirSync(directory, { mode: 0o700 });
  roles.forEach((role, index) => {
    fs.mkdirSync(scratch[role], { mode: 0o700 });
    fs.writeFileSync(files[role], messages[index], { flag: 'wx', mode: 0o600 });
  });
  return { directory, files, scratch };
}

module.exports = { generateReviewPrompts };
