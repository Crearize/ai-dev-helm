'use strict';

// #263. Exercise the very same file in isolation, with no installed dependencies or project scripts.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const budget = require('../templates/hooks/review-budget.cjs');
const guard = require('../templates/hooks/owner-guard.cjs');

let dir, hook;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-questions-'));
  hook = path.join(dir, 'owner-guard.cjs');
  fs.copyFileSync(path.resolve(__dirname, '../templates/hooks/owner-guard.cjs'), hook);
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function run(input, args = [], cwd = dir) {
  const result = spawnSync(process.execPath, [hook, ...args], {
    cwd, encoding: 'utf8', input: typeof input === 'string' ? input : JSON.stringify(input),
  });
  expect(result.stderr).toBe('');
  if (!args.length) expect(result.status).toBe(0);
  return { code: result.status, out: result.stdout ? JSON.parse(result.stdout) : null };
}

const question = (title, text = 'どちらにしますか？') => ({ title, question: text });
const event = (questions, tool = 'request_user_input_async') => ({
  hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { questions },
});
const ask = (...questions) => run(event(questions)).out?.hookSpecificOutput;
const check = (questions, cwd) => run({ questions }, ['--check'], cwd);
const stop = (text, other = {}) => run({
  hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: text, ...other,
}).out;

describe('questions on stdin', () => {
  test('the exact Codex names share the Claude decision and do not match unrelated notifications', () => {
    const names = ['', 'message_user.', 'message_user__', 'message_user']
      .flatMap((prefix) => ['', '_async'].map((suffix) => `${prefix}request_user_input${suffix}`));
    expect([...guard.CODEX_QUESTION_TOOLS].sort()).toEqual(names.sort());
    const questions = [{ header: '設計', question: 'いかがですか？' }, question('方針')];
    for (const name of names) {
      const result = run(event(questions, name)).out.hookSpecificOutput;
      expect(result.permissionDecision).toBe('deny');
      expect(result.permissionDecisionReason).toMatch(/問い 2.*title/);
      expect(result.permissionDecisionReason).not.toContain('問い 1');
    }
    for (const name of ['request_user_input_async_extra', 'myrequest_user_input', 'send_message_to_user_async', 'report_error']) {
      expect(run(event(questions, name)).out).toBeNull();
    }
    expect(run({ ...event([]), tool_input: { message: '作業中です。' } }).out).toBeNull();
    expect(run({ ...event([]), tool_input: JSON.stringify({ questions }) }).out.hookSpecificOutput.permissionDecision).toBe('deny');
  });

  test('only a whole initial class counts, with paired brackets, separators and whitespace', () => {
    for (const title of ['[設計]画面', '【設計】画面', '（設計）画面', '(設計) 画面', '［設計］：画面', '設計 | 画面', '設計／画面', '設計 - 画面', '設計：画面']) {
      expect(guard.headerClass(title), title).toEqual({ name: '設計', label: '画面' });
    }
    for (const title of ['[本人の操作]', '質問【設計】', '【設計', '【設計]画面', '業務量', '設計案']) {
      expect(guard.headerClass(title), title).toBeNull();
    }
    expect(ask(question('【設計】画面'), { header: '[本番] 反映', question: '公開しますか？' })).toBeUndefined();
  });

  test('every 業務 / 客先 / 範囲 question needs a non-placeholder source in the body', () => {
    const questions = ['業務', '客先', '範囲'].map((name) => question(`【${name}】`, 'どちらですか？（調べたもの： docs/use.md）'));
    expect(ask(...questions)).toBeUndefined();
    expect(ask(question('業務', '金額は？ (調べたもの: 料金表)'))).toBeUndefined();
    for (const source of ['', '　 ', '…', '...', '未調査', 'なし', 'TODO']) {
      const result = ask(...questions, question('範囲', `含めますか？（調べたもの: ${source}）`));
      expect(result.permissionDecision, source).toBe('deny');
      expect(result.permissionDecisionReason).toMatch(/問い 4.*調べたもの/);
    }
    expect(ask(question('業務', '単価は？（調べたもの: 料金表')).permissionDecision).toBe('deny');
    expect(ask(question('テスト：外部 API')).additionalContext).toContain('30 分');
  });

  test('the async tool also puts the whole question in title, while a header alone is unreadable', () => {
    const item = (title) => ({ title, options: [{ label: 'A' }, { label: 'B' }] });
    expect(ask(item('どちらにしますか？')).permissionDecision).toBe('deny');
    expect(ask(item('設計：承認しますか？'))).toBeUndefined();
    expect(ask(item('業務：単価を上げますか？')).permissionDecision).toBe('deny');
    expect(ask(item('業務：単価を上げますか？（調べたもの: 料金表）'))).toBeUndefined();
    expect(ask(item('業務：単価は？（調べたもの：料金表（2026年版））'))).toBeUndefined();
    expect(ask(item('業務：単価は？ (調べたもの: Pricing (2026))'))).toBeUndefined();
    expect(ask(item('業務：単価は？（調べたもの：料金表（2026年版）')).permissionDecision).toBe('deny');
    expect(ask(item('その他：ログインしてください。')).permissionDecision).toBe('deny');
    expect(check([item('費用：購入しますか？')]).code).toBe(0);
    expect(check([{ header: '設計' }]).code).toBe(2);
    expect(check([item('費用：購入しますか？'), item('範囲：進めますか？')]).code).toBe(1);
  });

  test('--check distinguishes failures from a question it cannot inspect, without echoing input', () => {
    const secret = 'sensitive-personal-details';
    const questions = [question('設計'), question(secret, `条件は ${secret} ですか？`)];
    for (const result of [check(questions), run(event(questions))]) {
      expect(JSON.stringify(result.out)).not.toContain(secret);
      expect(JSON.stringify(result.out)).toContain('問い 2');
    }
    expect(check(questions)).toMatchObject({ code: 1, out: { status: 'denied' } });
    expect(check([{ header: '設計', question: 'どちらですか？' }])).toEqual({ code: 0, out: { status: 'ok', messages: [] } });
    expect(check([question('テスト')]).out.messages[0]).toContain('30 分');
    for (const invalid of ['{', 'null', '[]', '{}', { questions: [] }, { questions: [question('設計'), null] },
      { questions: [{ title: '設計', question: {} }] }, { questions: [{ title: 2 }] }]) {
      const result = run(invalid, ['--check']);
      expect(result).toMatchObject({ code: 2, out: { status: 'unchecked' } });
      expect(result.out.messages[0]).toContain('未確認');
    }
    expect(run(event([null, { title: 2, question: {} }])).out).toBeNull();
    expect(ask(null, question('不明')).permissionDecision).toBe('deny');
    expect(fs.readdirSync(dir)).toEqual(['owner-guard.cjs']);
  });

  test('requesting a personal operation requires both the mark and a reason', () => {
    for (const text of ['ブラウザを開いてください。', '[本人の操作] ログインしてください。', '[本人の操作] ログインしてください。（理由: …）']) {
      expect(ask(question('その他', text)).permissionDecision, text).toBe('deny');
      expect(stop(text).reason, text).toContain('[本人の操作]');
    }
    for (const text of ['[本人の操作] MFA が必要なため、ログインしてください。', '[本人の操作] ログインしてください。（理由: SSO 本人確認）']) {
      expect(ask(question('その他', text))).toBeUndefined();
      expect(stop(text)).toBeNull();
    }
    expect(ask(question('[本人の操作]', 'MFA が必要なため、ログインしてください。')).permissionDecision).toBe('deny');
    expect(stop('`! login sensitive-command` で確認してください。').reason).not.toContain('sensitive-command');
  });
});

describe('extension target', () => {
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'ignore' });
  const mark = (name) => `[wt:${crypto.createHash('sha256').update('refs/heads/' + name).digest('hex').slice(0, 16)}]`;
  const begin = (cwd, limit) => budget.beginRound({ cwd, phase: 'quality', roles: ['integrated-reviewer'], limit });

  test('two open branches with opposite limits, mixed in one call, and an existing but closed branch', () => {
    const main = path.join(dir, 'main repo');
    const linked = path.join(dir, 'linked repo ');
    fs.mkdirSync(main);
    git(main, 'init', '-q', '-b', 'feat/a');
    git(main, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'base', '--allow-empty');
    git(main, 'worktree', 'add', '-qb', 'feat/b', linked);
    begin(main, 5);
    begin(linked, 1);
    const a = question(`延長${mark('feat/a')}:品質`);
    const b = question(`延長${mark('feat/b')}:品質`);
    const pre = (...questions) => run({ ...event(questions), cwd: main }).out?.hookSpecificOutput;
    expect(pre(b)).toBeUndefined();
    expect(pre({ title: `延長：${mark('feat/b')} レビューを延長しますか？` })).toBeUndefined();
    expect(pre(b, a).permissionDecisionReason).toMatch(/問い 2.*上限/);
    expect(pre(a, b).permissionDecisionReason).not.toContain('問い 2');
    expect(check([a], linked).code).toBe(1);
    expect(check([b], main).code).toBe(0);
    expect(pre(question('延長', `${mark('feat/b')} 1 巡追加しますか？`))).toBeUndefined();
    expect(pre(question(`延長${mark('feat/a')}:全員`))).toBeUndefined();
    expect(pre(question(`延長${mark('feat/a')}:構造的停滞`))).toBeUndefined();
    const duplicate = path.join(dir, 'duplicate');
    git(main, 'worktree', 'add', '--force', '-q', duplicate, 'feat/a');
    expect(pre(a).additionalContext).toContain('対象');
    git(main, 'worktree', 'remove', duplicate);
    for (const title of [`延長${mark('feat/x')}:品質`, '延長[wt:abcd]', '延長[wt:../path]', `延長${mark('feat/b')}${mark('feat/a')}`]) {
      expect(pre(question(title)).additionalContext, title).toContain('対象');
    }
    git(linked, 'switch', '-q', '-c', 'feat/c');
    expect(pre(b).additionalContext).toContain('対象');
    git(main, 'worktree', 'remove', linked);
    expect(pre(b).additionalContext).toContain('対象');
    expect(pre(question('延長')).permissionDecision).toBe('deny');
  }, 60000); // Each question starts a real Git and Node process on Windows.
});

describe('Stop on a decision in the final reply', () => {
  const decision = 'この設計で進めてもよいですか？';
  test.each([
    decision, '【設計】この案を承認しますか？', '本番へ反映してもよろしいでしょうか？',
    'レビューをもう1巡延長しますか？', 'レビューをもう1巡回しますか？', 'ご承認いただけますか？',
    'A と B のどちらにしますか？', 'A と B のどちらがよろしいですか？', '次のいずれかを選んでください。',
    '追加テストを実施しますか？', '完了しました。\n\n**本番**：マージしてよいですか？',
    '[本人の操作] MFA のため、ログインしてください。\n\nA と B のどちらにしますか？',
  ])('prompts once for %s', (text) => {
    expect(stop(text)).toMatchObject({ decision: 'block', reason: expect.stringContaining('質問機能') });
    expect(stop(text, { stop_hook_active: true })).toBeNull();
  });

  test.each([
    '進捗です。確認中です。', 'エラーのため停止しました。承認待ちです。', 'レビューを延長しました。',
    '承認済みです。設計どおりに実装しました。', '「この設計で進めてもよいですか？」に回答済みです。',
    '仕様に「A と B のどちらにしますか？」を追加しました。', '> 承認しますか？',
    '回答済み：この設計で進めてもよいですか？', '回答済みの質問です。Should I publish? was answered.',
    '~~~\nどちらにしますか？\n~~~', '```\nA と B のどちらにしますか？\n```', '> `! run command` で確認してください。',
    '設計：どのような条件が必要ですか？', '設計：自由記述で、どちらにしますか？',
    '範囲：前提から決め直す必要があります。どちらにしますか？',
    '質問機能が使えないため本文で伺います。\n設計：この設計で進めてもよいですか？',
  ])('does not interrupt %s', (text) => expect(stop(text)).toBeNull());

  // 3.11.1 (#279): the table of the design's formal check - the kind of sentence x what follows it x how it is dressed.
  test('a decision is found wherever it stands in its line, and only what asks for one now', () => {
    const ASKS = [
      'この設計で進めてもよいですか？', 'CI が通ったら、本番へ反映してよいですか？', '改めて、この案で進めてよいですか？', '内容をご確認いただけたら、承認をお願いします。', '内容をご確認いただけしだい、承認をお願いします。', '設計の承認をお願いします。', 'A と B のどちらにしますか？', 'この設計で進めてもよいですか？とくに問題がなければ、実装に入ります。', '本番へ反映してよいですか？ npm への公開は、その後に行います。',
      '設計を直したので、改めて承認をお願いします。', '修正しました。改めて承認をお願いします。', 'ご確認のうえ、改めて承認をお願いします。', '以上を踏まえ、改めて設計の承認をお願いします。', '内容を見ていただいてから、承認をお願いします。',
      'この設計で進めてもよいですか？のちほど結果を共有します。', '本番へ反映してよいですか？とはいえ、急ぎません。', '差分を確認してから、承認をお願いします。', '内容を確認できたら、承認をお願いします。', '確認が済んだら、承認をお願いします。', 'オーナーの判断次第ですが、A 案で進める承認をお願いします。',
    ];
    const REPORTS = [
      'この設計で進めてもよいですか？と伺いました。', '進めてよいですか？という質問に回答をいただきました。', '「この設計で進めてもよいですか？」と書いてあります。', 'レビューが終わったら、まとめて承認をお願いします。', '結果が届いたら、承認をお願いします。',
      '品質チェックの後、改めて承認をお願いします。', '実装が終わりましたら、改めて承認をお願いします。', 'CI の結果を確認してから、改めて承認をお願いします。', 'レビューの確認が済んだら、後ほど承認をお願いします。', '結果が出しだい、承認をお願いします。', '一覧から選んでください、という画面を足しました。', '実装は終わりました。',
      '質問機能で、本番へ反映してよいですか？を聞きました。', 'マージしてよいですか？の問いに、回答をいただきました。', '手順書には、マージの前に承認をお願いします。と書いてあります。',
      ...['終わった', '済んだ', '完了した', 'そろった', '揃った', 'まとまった', 'できた', '出た', '届いた', '戻った'].map((done) => `試験の結果が${done}ら、承認をお願いします。`),
      ...['後ほど', 'その時点で', 'その際に', '試験が終わり次第、', '試験を流してから、'].map((when) => `${when}承認をお願いします。`),
    ];
    const AFTER = ['', '統合すると自動で配備されます。', '変わるのは文書だけです！'];
    const DRESS = [(s) => s, (s) => `結果です。${s}`, (s) => `- **本番**：${s}`, (s) => `1. ${s}`];
    const wrong = (texts, blocked) => texts.flatMap((s) => AFTER.flatMap((after) => DRESS.map((dress) => dress(s) + after))).filter((text) => (stop(text)?.decision === 'block') !== blocked);
    expect(wrong(ASKS, true)).toEqual([]);
    expect(wrong(REPORTS, false)).toEqual([]);
    expect(stop('この中から 1 つを選んでください。').decision).toBe('block');
    expect(stop('利用者が対象を選んでください。その後に保存します。')).toBeNull(); // the word of a manual: at the end of a line only
    expect(stop('[本人の操作] 本人の認証が必要なため、画面で許可をお願いします。終わったら知らせます。')).toBeNull();
    expect(stop(`${ASKS[0]}説明です。`, { stop_hook_active: true })).toBeNull();
  }, 180000);

  test('a sentence of a question already asked with the tool is not asked again', () => {
    const file = path.join(dir, 'turn.jsonl');
    const asked = '範囲を広げてよいですか？ 対象は 3 件です。このまま進めてよいですか？（調べたもの: 設計書）';
    fs.writeFileSync(file, `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'AskUserQuestion', id: 'u1', input: { questions: [{ header: '範囲', question: asked }] } }] } })}\n`);
    expect(stop('**このまま進めてよいですか？** 返事を待ちます。', { transcript_path: file })).toBeNull();
    expect(stop('別の件も進めてよいですか？ 返事を待ちます。', { transcript_path: file }).decision).toBe('block');
  });

  test('text fallback needs a category, and never disables the separate operation check', () => {
    expect(stop(`[設計] ${decision}`, { question_tool_available: false })).toBeNull();
    expect(stop(`設計：${decision}`, { stop_hook_active: undefined })).toBeNull();
    expect(stop(`設計：${decision}`, { available_tools: ['Bash'] })).toBeNull();
    expect(stop(decision, { question_tool_available: false }).decision).toBe('block');
    expect(stop('設計：コマンドを実行してください。', { question_tool_available: false }).reason).toContain('操作');
    for (const extra of [{ is_subagent: true }, { source: 'subagent' }, { agent_id: 'child' }, { hook_event_name: 'SubagentStop' }, { stop_hook_active: true }]) {
      expect(stop(decision, extra)).toBeNull();
      expect(stop('コマンドを実行してください。', extra)).toBeNull();
    }
  });

  test.each([
    ['Claude',
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'AskUserQuestion', id: 'u1',
        input: { questions: [question('設計', decision)] } }] } },
      (id, failed) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: failed, content: failed ? 'Unavailable' : 'OK' }] } })],
    ['Codex',
      { type: 'response_item', payload: { type: 'function_call', name: 'request_user_input_async', call_id: 'u1',
        arguments: JSON.stringify({ questions: [question('設計', decision)] }) } },
      (id, failed) => ({ type: 'response_item', payload: { type: 'function_call_output', call_id: id,
        output: JSON.stringify({ isError: failed, content: [{ type: 'text', text: failed ? 'Unavailable' : 'OK' }] }) } })],
  ])('%s exempts a question unless its own tool result explicitly failed', (_runtime, request, result) => {
    const file = path.join(dir, 'turn.jsonl');
    const check = (...items) => {
      fs.writeFileSync(file, items.map((item) => JSON.stringify(item)).join('\n') + '\n');
      return stop(decision, { transcript_path: file });
    };
    expect(check(request, result('u1', false))).toBeNull();
    expect(check(request)).toBeNull();
    expect(check(request, result('unrelated', true))).toBeNull();
    expect(check(request, result('u1', true))).toMatchObject({ decision: 'block', reason: expect.stringContaining('質問機能') });
  });

  test('Codex detects explicit failures in JSON text blocks of a matching question output', () => {
    const file = path.join(dir, 'turn.jsonl');
    const item = (payload) => ({ type: 'response_item', payload });
    const request = item({ type: 'function_call', name: 'request_user_input_async', call_id: 'u1',
      arguments: JSON.stringify({ questions: [question('設計', decision)] }) });
    const check = (output, callId = 'u1') => {
      const result = item({ type: 'function_call_output', call_id: callId, output });
      fs.writeFileSync(file, [request, result].map((entry) => JSON.stringify(entry)).join('\n') + '\n');
      return stop(decision, { transcript_path: file });
    };
    const failure = [{ type: 'input_text', text: '{"isError":true}' }];
    expect(check([{ type: 'input_text', text: '{"isError":false}' }])).toBeNull();
    expect(check([{ type: 'input_text', text: 'The answer mentioned {"isError":true}.' }])).toBeNull();
    expect(check(failure, 'unrelated')).toBeNull();
    expect(check(failure)).toMatchObject({ decision: 'block', reason: expect.stringContaining('質問機能') });
  });

  test('only the same previously asked item is exempt in the current Claude or Codex turn', () => {
    const file = path.join(dir, 'turn.jsonl');
    const write = (...items) => fs.writeFileSync(file, items.map((item) => JSON.stringify(item)).join('\n') + '\n');
    const checkTurn = (text) => stop(text, { transcript_path: file });
    const user = (content) => ({ type: 'user', message: { content } });
    const askClaude = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'AskUserQuestion', id: 'u1',
      input: { questions: [{ header: '設計', question: decision }] } }] } };
    write(user('設計して'), askClaude, user([{ type: 'tool_result', tool_use_id: 'u1', content: 'OK' }]));
    expect(checkTurn(`設計：${decision}`)).toBeNull();
    expect(checkTurn('設計：別件で進めてもよいですか？').decision).toBe('block');
    write(askClaude, user('別の作業をして'));
    expect(checkTurn(decision).decision).toBe('block');
    const item = (payload) => ({ type: 'response_item', payload });
    const msg = (role, text, phase) => item({ type: 'message', role, phase, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] });
    const request = item({ type: 'function_call', name: 'request_user_input_async', arguments: JSON.stringify({ questions: [question('設計', decision)] }) });
    write(msg('user', '設計して'), request, msg('assistant', decision, 'final_answer'));
    expect(checkTurn()).toBeNull();
    expect(checkTurn(`**設計**：${decision}\nA と B のどちらにしますか？`).decision).toBe('block');
    write(item({ type: 'function_call', name: 'request_user_input_async', arguments: JSON.stringify({ questions: [{ title: `設計：${decision}` }] }) }));
    expect(checkTurn(decision)).toBeNull();
    const answer = `<send_user_message_question_reply>${JSON.stringify([{ question: decision, answer: 'OK' }])}</send_user_message_question_reply>`;
    write(msg('user', answer), msg('assistant', decision, 'final_answer'));
    expect(checkTurn(decision)).toBeNull();
    write(request, msg('user', '別の作業をして'), msg('assistant', decision, 'final_answer'));
    expect(checkTurn().decision).toBe('block');
    write(msg('user', '作業して'), msg('assistant', '実行してください。', 'commentary'), msg('assistant', '終わりました。', 'final_answer'));
    expect(checkTurn()).toBeNull();
    write({ type: 'session_meta', payload: { source: { subagent: { thread_spawn: {} } } } }, msg('user', '作業して'), msg('assistant', decision, 'final_answer'));
    expect(checkTurn(decision)).toBeNull();
  });
});
