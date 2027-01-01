#!/usr/bin/env node
'use strict';

// owner-guard（#248、#263）: Claude Code と Codex 共通の質問・本人操作のガード。
//
// 目的: AI のうっかり（区分の無い質問、調べずに聞く質問、上限の内の延長を聞く質問、ユーザーに操作を頼む応答）を
// その場で差し戻す。意図的な回避は追わない。フックは読めない入力・状態を通す（fail-open）。
// 登録のラッパーが終了コードを捨てるため、フックの差し戻しは JSON と exit 0 で返す。
// 単独の --check は標準入力の {questions:[...]} を検査し JSON と exit 0（通過）/1（差し戻し）/2（未確認）。
// 問い・見出し・コマンドの中身を出力やファイルに残さない。別のスクリプトや npm 依存は不要。
//
// PreToolUse（AskUserQuestion と CODEX_QUESTION_TOOLS）。tool_input.questions の各問いを見る:
//   - header または title の先頭に区分が無い              -> deny（区分を付けて聞き直す）
//     区分: 業務 客先 費用 資源 取消 範囲 本番 差異 設計 延長 テスト その他
//     形:   「区分」だけ／「区分:…」／「区分：…」／「区分 …」／「【区分】…」など。前後の空白・BOM は除く
//   - 延長（枝の指定がなければ）                          -> 今のブランチの review-budget の状態で、オーナーの判断を待つ
//     フェーズ（requirements・design・quality・production。review-budget の OWNER_STOP_PHASES）の巡のうち最後に
//     予約・取り直しされたもの（rounds[].reservedAt と rounds[].retakes[].at の最大）のフェーズが quality か
//     production で、そのフェーズがまだ上限（limit＋オーナーが承認した extend の巡）に達していないときだけ deny。
//     plan・mutation の巡は見ない（その後でも、上限の内の quality の延長は差し戻す）。最後の巡が design・
//     requirements、上限に達した、状態が無い・読めない、別のフェーズと同時刻のときは通す。区分の後ろが 全員・
//     設計・要件 で始まる、または「停滞」を含む（延長:全員 = --full、延長:停滞・延長:構造的停滞 = X1 の停滞、
//     延長:設計・延長:要件）ときも通す。別の枝は区分直後の [wt:16桁] で特定し、特定できなければ注意に留める
//   - テスト                                             -> 通して注意（additionalContext）
//   - 業務・客先・範囲で、問いの文に「（調べたもの: 具体的な資料）」が無い -> deny
//   - questions が読めない・空・判定の途中で失敗した     -> 通す
// Stop:
//   - stop_hook_active が真                              -> 通す（ほかの Stop フックとの無限ループを防ぐ）
//   - 最後の応答で明確な承認・選択等の依頼だけを質問機能に案内する。既出の問い・区分付きの本文の例外を除く
//   - 最後の応答（last_assistant_message または transcript_path の末尾の assistant の文）に、ユーザーへの操作の依頼
//     （REQUEST_PATTERNS・BANG_REQUEST）があれば別判定。印と理由が無ければ差し戻す（質問文も同じ）
//   - 読めない                                           -> 通す

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const CODEX_QUESTION_TOOLS = ['', 'message_user.', 'message_user__', 'message_user']
  .flatMap((prefix) => [`${prefix}request_user_input`, `${prefix}request_user_input_async`]);
const QUESTION_TOOLS = new Set(['AskUserQuestion', ...CODEX_QUESTION_TOOLS]);
const CLASSES = ['業務', '客先', '費用', '資源', '取消', '範囲', '本番', '差異', '設計', '延長', 'テスト', 'その他'];
// 調べたものを問いの文に書く区分（オーナーしか知らない事実・客先・範囲の増減）。
const LOOKED_CLASSES = new Set(['業務', '客先', '範囲']);
const BRACKETS = new Map([['【', '】'], ['[', ']'], ['［', '］'], ['（', '）'], ['(', ')']]);
const SEPARATOR = /^[:：|｜/／・\-−–—]/u;
// 延長の差し戻しの対象のフェーズ（review-budget の REVIEW_LIMIT を持つフェーズ）。
const EXTEND_PHASES = ['quality', 'production'];
// 最後の巡を探すフェーズ: オーナーの判断を待つフェーズ（review-budget の OWNER_STOP_PHASES と同じ）。plan・mutation は
// 上限でも止まらないので、延長の問いの対象にならない。
const OWNER_STOP_PHASES = ['quality', 'production', 'design', 'requirements'];
// 延長のうち、上限の内でも聞いてよいもの（全員のレビュー・設計や要件のレビューの延長は先頭、X1 の停滞は「停滞」を含む）。
const EXTEND_ASKABLE = ['全員', '設計', '要件'];
const EXTEND_STAGNATION = '停滞';
const SELF_MARK = '[本人の操作]';
const TAIL_BYTES = 2 * 1024 * 1024;

// ユーザーへの操作の依頼。比べる前に、コードブロック・インラインのコード（〔コード〕に置き換える）・「」『』""“”
// の中・引用の行（>）・表の行（|）を除く（規則や文書の文を引いて述べただけのものを拾わないため）。
// 文面を貼る・写す（コピー・貼り付け）は、オーナーが自分で送る文面の受け渡しにも使うので入れない。
const OPERATIONS = ['実行', 'ログイン', 'サインイン', '入力', 'クリック', '起動', '再起動', 'リロード', 'アクセス', 'ダウンロード', 'アップロード', 'インストール', 'ドラッグ', 'マージ', 'プッシュ', '設定', '保存'];
// 承認・許可は「〜して（ください・もらえ…）」の形だけ拾う。「承認をお願いします」は規則が出すよう求める承認の依頼
// （区分 C・X2）なので、「名詞＋お願い」の形（NOUN_VERBS）からは外す。
const VERBS = `(?:${[...OPERATIONS, '許可', '承認'].join('|')})`;
const NOUN_VERBS = `(?:${OPERATIONS.join('|')})`;
// ほしい・欲しいは文末（括弧の前を含む）だけ（「マージしてほしいと指示があった」「実行してほしい場合は」は依頼ではない）。
const END = '(?=[。．！!？?（(\\n]|$)';
const ASK = `(?:ください|下さい|もらえますか|もらえませんか|貰えますか|もらえると|いただけますでしょうか|いただけますか|いただけませんか|頂けますか|頂けませんか|くれますか|いただけると|頂けると|いただきたい|お願いしたい|ほしい(?:です)?${END}|欲しい(?:です)?${END})`;
const PLEASE = '(?:お願い(?:します|いたします|できますか|したい))';
const CODE = '〔コード〕';
const REQUEST_PATTERNS = [
  new RegExp(`${VERBS}し(?:直し)?て(?:みて)?${ASK}`),
  new RegExp(`(?:開い|押し|打っ|叩い|入れ)て(?:みて)?${ASK}`),
  new RegExp(`${NOUN_VERBS}を?(?:${PLEASE}|してください)`),
  new RegExp(`${CODE}\\s*を?${PLEASE}`),
  // 英語は文の先頭（行頭・句点の後）の Please だけ（「エラー: Please run … と出た」は拾わない）。
  /(?:^|[.!?。！？]\s*)(please (?:run|open|log ?in|sign in|click|press|type|enter|paste|restart|reload|install)\b)/im,
];
// Claude Code の `!<コマンド>`（本人がプロンプトで打つコマンド）を、同じ文の中で頼む・促すもの。元の文で探す
// （「設定ファイルに `! npm test` の例を書きました」は拾わない）。`!` の直後の空白を求める（`!user`・`!important`・
// `!Array.isArray(x)` のようなコードの否定と見分けるため）。「できます」「られます」は説明にも使うので頼む語にしない。
const BANG_REQUEST = /`!\s+[A-Za-z][^`\n]*`[^。！!？?\n]*?(?:ください|下さい|お願い|ほしい|欲しい|必要)/;

function writeJson(value) {
  process.stdout.write(JSON.stringify(value));
}

// 区分を単語の途中で切らない。「設計案」は区分なし、「【設計】案」「設計 案」は区分あり。
function headerClass(header) {
  if (typeof header !== 'string') return null;
  const text = header.trim();
  const end = BRACKETS.get(text[0]);
  const close = end ? text.indexOf(end) : -1;
  if (end && close === -1) return null;
  const head = end ? text.slice(1, close).trim() : text;
  const name = CLASSES.find((cls) => head.startsWith(cls));
  if (!name) return null;
  const rest = head.slice(name.length);
  if (rest && !/^\s/.test(rest) && !SEPARATOR.test(rest) && !(name === '延長' && /^\[wt:/i.test(rest))) return null;
  const label = (rest + (end ? text.slice(close + 1) : '')).trim().replace(SEPARATOR, '').trim();
  return { name, label };
}

// 空欄や書式の例だけの調査先・理由は受けない。内容の正しさまでは判断しない。
function concrete(value) {
  const text = value.trim();
  return /[\p{L}\p{N}]/u.test(text) && !/^(?:なし|無し|未確認|未調査|未実施|未記入|不明|未定|TODO|TBD|none|null|N\/A)[。.]?$/i.test(text);
}

function hasSource(question) {
  for (const match of question.matchAll(/([（(])[ \t　]*調べたもの[ \t　]*[:：]/g)) {
    const open = match[1], close = open === '（' ? '）' : ')';
    const start = match.index + match[0].length;
    let depth = 1;
    for (let i = start; i < question.length && !/[\r\n]/.test(question[i]); i++) {
      if (question[i] === open) depth++;
      if (question[i] === close && --depth === 0) {
        if (concrete(question.slice(start, i))) return true;
        break;
      }
    }
  }
  return false;
}

// 見出しの文字数が限られる場合、区分だけを見出しにして、枝の印を質問文の先頭に置ける。
// 印が不明・複数のときに、別の枝（親の cwd）の上限で差し戻さない。
function extensionTarget(label, question) {
  const marker = /^\[wt:([a-f0-9]{16})\]/;
  const inTitle = marker.exec(label);
  const match = inTitle || marker.exec(question.trimStart());
  const count = (`${label} ${question}`.match(/\[wt\s*:/gi) || []).length;
  if (!count) return { label, id: null };
  if (!match || count !== 1) return null;
  return { label: inTitle ? label.slice(match[0].length).trim().replace(SEPARATOR, '').trim() : label, id: match[1] };
}

const digest = (ref) => crypto.createHash('sha256').update(ref).digest('hex');
function git(cwd, ...args) {
  const output = execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
  return output.endsWith('\n') ? output.slice(0, -1) : output;
}
const commonDir = (cwd) => fs.realpathSync(path.resolve(cwd, git(cwd, 'rev-parse', '--git-common-dir')));

// id は完全な ref の SHA-256 の先頭 16 桁。入力はパスにせず Git の列挙した作業ツリーだけを照合する。
function targetBranch(cwd, common, id) {
  if (!id) return git(cwd, 'symbolic-ref', '--quiet', 'HEAD');
  const matches = [];
  for (const entry of git(cwd, 'worktree', 'list', '--porcelain', '-z').split('\0\0')) {
    const fields = entry.split('\0');
    const branch = fields.find((field) => field.startsWith('branch refs/heads/'))?.slice('branch '.length);
    if (!branch || digest(branch).slice(0, 16) !== id || !fields[0].startsWith('worktree ')) continue;
    if (!fields.some((field) => /^prunable(?: |$)/.test(field))) matches.push({ root: fields[0].slice('worktree '.length), branch });
  }
  if (matches.length !== 1) return null;
  const { root, branch } = matches[0];
  const actual = fs.realpathSync(root);
  if (path.relative(root, actual) || path.relative(actual, fs.realpathSync(git(actual, 'rev-parse', '--show-toplevel'))) ||
      path.relative(common, commonDir(actual)) || git(actual, 'symbolic-ref', '--quiet', 'HEAD') !== branch) return null;
  return branch;
}

// review-budget.cjs の location() と同じ規則で状態ファイルを読む。読めなければ null。
function readReviewState(cwd, id) {
  try {
    const common = commonDir(cwd);
    const branch = targetBranch(cwd, common, id);
    if (!branch || !branch.startsWith('refs/heads/')) return null;
    const root = path.join(common, 'ai-dev-helm-reviews');
    const file = path.join(root, `${digest(branch)}.json`);
    if (!fs.lstatSync(root).isDirectory()) return null;
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) return null;
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!state || state.version !== 1 || state.branch !== branch ||
        !state.phases || typeof state.phases !== 'object' || Array.isArray(state.phases)) return null;
    return state;
  } catch {
    return null;
  }
}

// オーナーの判断を待つフェーズの巡のうち、最後に予約・取り直しされたもののフェーズ（rounds[].reservedAt と
// rounds[].retakes[].at の最大）。巡が無い・時刻が読めない・別のフェーズと同時刻なら null。
function lastRoundPhase(state) {
  let best = null;
  let tie = false;
  const see = (phase, value) => {
    const at = typeof value === 'string' ? Date.parse(value) : NaN;
    if (!Number.isFinite(at)) return;
    if (!best || at > best.at) { best = { phase, at }; tie = false; } else if (at === best.at && phase !== best.phase) tie = true;
  };
  for (const phase of OWNER_STOP_PHASES) {
    const group = state.phases[phase];
    for (const round of (group && Array.isArray(group.rounds) ? group.rounds : [])) {
      if (!round || typeof round !== 'object') continue;
      see(phase, round.reservedAt);
      for (const retake of (Array.isArray(round.retakes) ? round.retakes : [])) see(phase, retake && retake.at);
    }
  }
  return best && !tie ? best.phase : null;
}

// 延長を差し戻すか: 最後の巡のフェーズが quality・production で、そのフェーズがまだ上限に達していないとき。
function extendBelowLimit(state) {
  if (!state) return false;
  const phase = lastRoundPhase(state);
  const group = phase && state.phases[phase];
  if (!EXTEND_PHASES.includes(phase) || !group || !Number.isInteger(group.limit) || !Array.isArray(group.rounds)) return false;
  const extensions = Array.isArray(state.extensions) ? state.extensions : [];
  const added = extensions.filter((x) => x && x.phase === phase && Number.isInteger(x.rounds)).reduce((sum, x) => sum + x.rounds, 0);
  return group.rounds.length < group.limit + added;
}

const UNCHECKED = '質問の形式が読めず未確認です。questions の各項目に質問全体を含む title、または見出しと question を文字列で指定してください。';
const TARGET_NOTE = '延長の対象の枝を特定できません。対象の作業ツリーで review-budget status を確認して聞いてください。';
const OPERATION_NOTE = `本人にしかできない操作（MFA・SSO・VPN・本人の確認を必須にしている仕組み等）なら、準備をすべて済ませたうえで、同じ応答に ${SELF_MARK} と理由を書いて、本人の操作だけを 1 回にまとめて頼んでください（区分 D）。` +
  'それ以外は、自分で実行して確かめ、その結果を報告してください（development-policy §1.0「承認後の進め方」10）。';

// request_user_input_async では title が質問そのものになる。header だけの入力は本文を確認できない。
const questionText = (q) => q?.question === undefined ? q?.title : q.question;

function inspectQuestions(questions, cwd) {
  const denies = [];
  const notes = [];
  const states = new Map();
  let unchecked = false;
  if (!Array.isArray(questions) || !questions.length) return { status: 'unchecked', messages: [UNCHECKED] };
  questions.forEach((q, index) => {
    const field = typeof q?.title === 'string' ? 'title' : 'header';
    const text = questionText(q);
    if (typeof q?.[field] !== 'string' || typeof text !== 'string' || !text.trim()) {
      unchecked = true;
      return;
    }
    const where = `問い ${index + 1}`;
    const cls = headerClass(q[field]);
    if (!cls) {
      denies.push(`${where}: ${field} の先頭に区分がありません。区分（${CLASSES.join('・')}）を「区分」「区分:…」「区分：…」の形で付けて聞き直してください（development-policy §1.0 の 9）。`);
      return;
    }
    if (unjustifiedOperation(text)) denies.push(`${where}: ${OPERATION_NOTE}`);
    if (cls.name === '延長') {
      const target = extensionTarget(cls.label, q.question ?? '');
      if (!target) {
        notes.push(`${where}: ${TARGET_NOTE}`);
        return;
      }
      if (EXTEND_ASKABLE.some((label) => target.label.startsWith(label)) || target.label.includes(EXTEND_STAGNATION)) return;
      if (!states.has(target.id)) states.set(target.id, readReviewState(cwd, target.id));
      const state = states.get(target.id);
      if (target.id && !state) notes.push(`${where}: ${TARGET_NOTE}`);
      if (extendBelowLimit(state)) {
        denies.push(`${where}: 対象のブランチで最後に予約したレビュー（quality・production）は、まだ上限の内です。上限の内なので、直した高があれば次の巡を回し、最後の報告に書いてください（聞かない）。X1 の停滞・構造的停滞（作りの見直しの後も続くもの）は「延長:停滞」「延長:構造的停滞」、設計・要件のレビューの延長は「延長:設計」「延長:要件」、全員のレビュー（--full）は「延長:全員」の見出しで聞いてください。`);
      }
      return;
    }
    if (cls.name === 'テスト') {
      notes.push(`${where}: 追加のテストが、有料の API・実 AI を呼ばず、副作用が無く、見込み 30 分以内なら、聞かずに実施して最後の報告に書いてください（quality-policy §2）。当たらないときだけ、このまま聞いてください。`);
      return;
    }
    if (LOOKED_CLASSES.has(cls.name) && !hasSource(text)) {
      denies.push(`${where}: 「${cls.name}」の問いは、聞く前に調べてください。リポジトリの文書・会話に貼られた資料・過去の会話の記録・Drive などのうち、何を見たかを問いの文に「（調べたもの: …）」の形で書いて聞き直してください。調べて答えが分かったなら、聞かずに進めてください。`);
    }
  });
  if (denies.length) return { status: 'denied', messages: denies };
  if (unchecked) return { status: 'unchecked', messages: [UNCHECKED, ...notes] };
  return { status: 'ok', messages: notes };
}

function checkQuestion(input) {
  const args = typeof input.tool_input === 'string' ? JSON.parse(input.tool_input) : input.tool_input;
  const { status, messages } = inspectQuestions(args?.questions, input.cwd || process.cwd());
  if (status === 'unchecked' || !messages.length) return;
  const reason = `ai-dev-helm owner-guard: ${messages.join(' ')}`;
  const decision = status === 'denied' ? { permissionDecision: 'deny', permissionDecisionReason: reason } : { additionalContext: reason };
  writeJson({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } });
}

function parsed(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

const childSource = (source) => source === 'subagent' || Boolean(source?.subagent);

function failedToolResult(result) {
  return result?.is_error === true || result?.isError === true || result?.success === false
    || ['error', 'failed'].includes(result?.status) || Boolean(result?.error);
}

function failedCodexOutput(value) {
  const output = parsed(value);
  if (!Array.isArray(output)) return failedToolResult(output);
  return output.some((block) => block?.type === 'input_text' && typeof block.text === 'string'
    && failedToolResult(parsed(block.text)));
}

// 同じ会話の末尾だけで照合する。最後のツール使用より前の途中報告を最終文に混ぜない。
// ツールの結果と質問への回答を越えて、そのターンで先に聞いた問いも読む。
function lastTurn(file) {
  const asked = new Set();
  const failedCalls = new Set();
  const parts = [];
  let final = true;
  const remember = (questions) => {
    if (!Array.isArray(questions)) return;
    for (const q of questions) {
      const text = questionText(q);
      if (typeof text === 'string') asked.add(questionKey(text));
    }
  };
  const stat = fs.statSync(file);
  if (!stat.isFile()) return null;
  const size = stat.size;
  const length = Math.min(size, TAIL_BYTES);
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buffer, 0, length, size - length);
  } finally {
    fs.closeSync(fd);
  }
  const lines = buffer.toString('utf8').split('\n');
  const first = parsed(lines[0]);
  if (first?.type === 'session_meta' && childSource(first.payload?.source)) return { subagent: true };
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const entry = parsed(lines[i]); // 先頭の行は途中で切れていることがある
    if (!entry || entry.isSidechain || entry.is_subagent) continue;
    const codex = entry.type === 'response_item';
    const message = codex ? entry.payload : entry.message;
    if (!message) continue;
    if (codex && message.type !== 'message') {
      if (message.type === 'function_call' || message.type === 'custom_tool_call') {
        final = false;
        if (QUESTION_TOOLS.has(message.name) && !failedCalls.has(message.call_id)) {
          remember(parsed(message.arguments ?? message.input)?.questions);
        }
      } else if ((message.type === 'function_call_output' || message.type === 'custom_tool_call_output')
        && typeof message.call_id === 'string' && (failedToolResult(message) || failedCodexOutput(message.output))) {
        failedCalls.add(message.call_id);
      }
      continue;
    }
    const role = codex ? message.role : entry.type;
    const blocks = Array.isArray(message.content) ? message.content : [];
    if (role === 'user') {
      final = false;
      if (blocks.length && blocks.every((block) => block?.type === 'tool_result')) {
        for (const block of blocks) {
          if (typeof block.tool_use_id === 'string' && block.is_error === true) failedCalls.add(block.tool_use_id);
        }
        continue;
      }
      for (const block of blocks) {
        const match = /^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>$/.exec(block?.text?.trim());
        if (match) remember(parsed(match[1]));
      }
      break;
    }
    if (role !== 'assistant' || message.phase === 'commentary') continue;
    for (const block of blocks) {
      if (block?.type !== 'tool_use') continue;
      final = false;
      if (QUESTION_TOOLS.has(block.name) && !failedCalls.has(block.id)) remember(block.input?.questions);
    }
    if (!final) continue;
    const texts = typeof message.content === 'string' ? [message.content]
      : blocks.filter((b) => ['text', 'output_text'].includes(b?.type) && typeof b.text === 'string').map((b) => b.text);
    if (texts.length) parts.push(texts.join('\n\n'));
    if (codex && texts.length) final = false;
  }
  return { text: parts.reverse().join('\n\n') || null, asked };
}

function lastAssistantText(file) {
  return typeof file === 'string' && file ? lastTurn(file)?.text ?? null : null;
}

// 依頼を探す前に引用とコードを除く。! コマンドの依頼だけはインラインコードを残して確認する。
function prose(text) {
  return text
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/~~~[\s\S]*?(?:~~~|$)/g, ' ')
    .split('\n').filter((line) => !/^\s*[>|]/.test(line)).join('\n');
}

function stripQuoted(text) {
  return text.replace(/「[^「」\n]*」|『[^『』\n]*』|"[^"\n]*"|“[^“”\n]*”/g, ' ');
}

function plainText(text) {
  return stripQuoted(text.replace(/`[^`\n]*`/g, CODE)).replace(/\*\*|__/g, '');
}

function findRequest(text) {
  const body = prose(text);
  const plain = plainText(body);
  for (const pattern of REQUEST_PATTERNS) {
    const m = pattern.exec(plain);
    if (m) return (m[1] || m[0]).trim();
  }
  return BANG_REQUEST.test(stripQuoted(body)) ? '! コマンド' : null;
}

function unjustifiedOperation(text) {
  const found = findRequest(text);
  if (!found) return null;
  const plain = plainText(prose(text));
  if (!plain.includes(SELF_MARK)) return found;
  const reason = /理由\s*[:：]([^。\n）)]*)/.exec(plain);
  if (reason && concrete(reason[1])) return null;
  return /(?:本人|認証|確認|権限|ログイン|MFA|SSO|VPN|パスキー|二要素|多要素)[^。！？\n]{0,70}(?:ため|ので|必要|必須|要る|しかでき)/i.test(plain.replaceAll(SELF_MARK, '')) ? null : found;
}

// 最終文の明確な選択・許諾の依頼だけを扱う。「…ますかと聞きました」などの報告は除く。
const DECISIONS = [
  /(?:[てで]も?|これで|このまま|この方針で)(?:よい|いい|よろしい|構いません)(?:です|でしょう)?か$/,
  /[てで]も?(?:よい|いい|よろしい)か[、,]\s*ご?確認ください$/,
  /(?:承認|許可|延長|マージ|公開|反映|デプロイ|追加テストを?(?:実施|実行)?)(?:を)?しますか$/,
  /(?:承認|許可)を?(?:お願い(?:します|いたします|できますか|したい(?:です)?)|いただけますか)$/,
  /レビューを(?:もう|あと)?\s*[\d０-９一二三]+\s*巡(?:追加|回)しますか$/,
  /(?:どちら|どれ|いずれ)(?:の(?:案|方針))?[をにがで]?(?:選びます|選択します|します|進めます|希望します|よいです|いいです|よろしい(?:です|でしょう)|です)か$/,
  /^(?:do you approve\b|should (?:i|we)\b|which (?:one|option)\b|please (?:choose|select)\b)[^!?.]*$/i,
];
// 使い方の説明にも多いので、行の終わりだけを見る。
const CHOOSE = /(?:選んで|選択して|お選び|選択をお願いして)ください$/;
// 3.11.1 (#279): 問いは行の途中にも書かれる。文の終わりで分ける。「？」の後に「と」「という」「を」などが続くのは、聞いたことの報告。
const SENTENCE_END = /(?<=[。．！!])(?!と(?:書|記|述|伝|案内|い[うっ]))|(?<=[？?])(?!\s*(?:と(?!くに|ころ|もに|りあえず|ても|はいえ)|って|[をへに]|の(?!ち))|\s+[a-z][^\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]*$)/u;
// 読み手がすることの後に続く依頼（「確認いただけたら」「確認が済んだら」「ご覧になってから」）と、済んだことを受けた依頼は、今の依頼。
const ASKED_NOW = /いただ(?:け|いて|いたら|きましたら)|(?:ので|ため)[、,]?\s*改めて|^(?!.*(?:改めて|後ほど|その時点で|その際に)).*(?:確認|ご覧|お読み|目を通)[^、。]{0,8}(?:[ただ]ら|[てで]から|しだい|次第)/;
/** 後で頼むと述べるだけの文。「CI が通ったら、マージしてよいですか」は、今の依頼。「改めて」は、いつかが書いてあるときだけ。 */
const askedLater = (sentence) => !/か$/.test(sentence) && !ASKED_NOW.test(sentence) &&
  /(?:[ただ]ら|後|次第|しだい|から|時点|とき|際)[^。]*改めて|後ほど|その時点で|その際に|(?:終わった|済んだ|完了した|そろった|揃った|まとまった|できた|出た|届いた|戻った)ら|しだい|次第(?!で)|[てで]から/.test(sentence);
const TEXT_ONLY = /自由(?:記述|回答)|(?:前提|範囲)[^。！？\n]{0,24}(?:決め直|見直|再検討)|複合判断/;
const UNAVAILABLE = /(?:質問機能|質問ツール|AskUserQuestion|request_user_input(?:_async)?)[^\n。]{0,12}(?:使えな|使えません|利用できな|利用できません|利用不可|使用できな|ないため|ありません)/;
const unformat = (text) => text.replace(/\*\*|__/g, '').trim().replace(/^(?:[-*+#]+|\d+[.)])\s+/, '');

// 区分と空白・句読点の違いだけを吸収する。別の対象を誤って同一視しないよう引用・コードの中身は残す。
function questionKey(text) {
  const body = unformat(text);
  return (headerClass(body)?.label || body).normalize('NFKC').replace(/[\s。?!]+/g, '');
}

function decisionInText(text, input, asked) {
  const body = prose(text);
  const unavailable = input.question_tool_available === false ||
    (Array.isArray(input.available_tools) && !input.available_tools.some((tool) => QUESTION_TOOLS.has(tool?.name ?? tool))) ||
    UNAVAILABLE.test(plainText(body));
  for (const line of body.split('\n')) {
    const plain = unformat(plainText(line));
    if (!plain || line.includes(SELF_MARK) || (headerClass(plain) && (unavailable || TEXT_ONLY.test(plain)))) continue;
    if (/^(?:【|\[)?(?:回答|確認|承認|質問|送信)済み?(?:】|\]|[:：])/.test(plain)) continue;
    if (asked?.has(questionKey(line))) continue;
    const sentences = plain.split(SENTENCE_END).map((sentence) => sentence.replace(/[。．.!！?？]+$/, '').trim()).filter(Boolean);
    for (const [i, sentence] of sentences.entries()) {
      if (!DECISIONS.some((pattern) => pattern.test(sentence)) && !(i === sentences.length - 1 && CHOOSE.test(sentence))) continue;
      const key = questionKey(sentence);
      if (!askedLater(sentence) && ![...(asked || [])].some((question) => question.includes(key))) return true;
    }
  }
  return false;
}

function checkStop(input) {
  if (input.stop_hook_active || input.is_subagent || input.isSidechain || input.agent_id || childSource(input.source)) return;
  let turn;
  if (typeof input.transcript_path === 'string' && input.transcript_path) {
    try { turn = lastTurn(input.transcript_path); } catch { /* last_assistant_message は単独でも検査できる */ }
  }
  const text = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : turn?.text;
  if (!text || turn?.subagent) return;
  const found = unjustifiedOperation(text);
  if (found) {
    writeJson({ decision: 'block', reason: `ai-dev-helm owner-guard: 最後の応答で、ユーザーに操作を頼んでいます（該当: 「${found}」）。` +
      '承認が要る操作（マージ・本番への反映・取り消せない操作）なら、操作を頼まずに「〜してよいか」と承認を求めてください（確認の区分 C）。' +
      OPERATION_NOTE });
  } else if (input.stop_hook_active === false && decisionInText(text, input, turn?.asked)) {
    // 再入の印を持たない環境では、質問機能を推定して差し戻しを繰り返さない。
    writeJson({ decision: 'block', reason: 'ai-dev-helm owner-guard: 承認・延長・選択の依頼は、上位の指示に従い、使える質問機能で区分を付けてまとめてください。' +
      '自由回答、前提から決め直す複合判断、質問機能が使えない場合は区分付きの本文で聞いてください。既に聞いた項目は再送しないでください（development-policy §1.0 の 9）。' });
  }
}

function main() {
  const cli = process.argv[2] === '--check';
  try {
    const input = JSON.parse(fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
    if (cli) {
      const result = inspectQuestions(input?.questions, process.cwd());
      process.exitCode = { ok: 0, denied: 1, unchecked: 2 }[result.status];
      writeJson(result);
    } else if (input?.hook_event_name === 'PreToolUse' && QUESTION_TOOLS.has(input.tool_name)) {
      checkQuestion(input);
    } else if (input?.hook_event_name === 'Stop') {
      checkStop(input);
    }
  } catch {
    // フックが読めない入力で会話を止めない。単独の検査では合格と区別する。
    if (cli) {
      process.exitCode = 2;
      writeJson({ status: 'unchecked', messages: [UNCHECKED] });
    }
  }
}

module.exports = { headerClass, extendBelowLimit, lastRoundPhase, findRequest, lastAssistantText, CLASSES, CODEX_QUESTION_TOOLS };
if (require.main === module) main();
