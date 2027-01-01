'use strict';

// 3.11.1 (#279): onFailure, includeWorkspaceRoots and keys this check does not know - every combination the design's
// model counted (trust.mjs), run through the real check. Every config lives in a temp directory.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { checkCodexTrust, codexHookHash } = require('./codex-trust');

const sha = (text) => `sha256:${crypto.createHash('sha256').update(text).digest('hex')}`;
const COMMAND = 'node .codex/hooks/quality-gate.cjs';

let root;
let project;
let codexHome;
beforeAll(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'helm-codex-fields-')));
  project = path.join(root, 'project');
  codexHome = path.join(root, 'codex-home');
  fs.mkdirSync(path.join(project, '.codex'), { recursive: true });
  fs.mkdirSync(codexHome);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: project, stdio: 'ignore' });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const hooksPath = () => path.join(project, '.codex', 'hooks.json');
const LABELS = { PreToolUse: 'pre_tool_use', Stop: 'stop', SessionEnd: 'session_end', PreModelRequest: 'pre_model_request', PostModelRequest: 'post_model_request' };
/** One hook in hooks.json, with the trust Codex recorded for it (`hash` null: none). */
function check(event, group, hash, { enabled = true } = {}) {
  fs.writeFileSync(hooksPath(), JSON.stringify({ hooks: { [event]: [group] } }));
  fs.writeFileSync(path.join(codexHome, 'config.toml'), [
    `[projects.${JSON.stringify(project)}]`, 'trust_level = "trusted"',
    ...(hash ? [`[hooks.state.${JSON.stringify(`${hooksPath()}:${LABELS[event]}:0:0`)}]`, `trusted_hash = "${hash}"`, ...(enabled ? [] : ['enabled = false'])] : []), '',
  ].join('\n'));
  const result = checkCodexTrust({ projectDir: project, codexHome });
  return { code: result.exitCode, text: result.lines.join('\n') };
}

describe('the hash of onFailure and includeWorkspaceRoots', () => {
  const hook = { type: 'command', command: COMMAND, timeout: 30 };
  const plain = `{"event_name":"pre_tool_use","hooks":[{"async":false,"command":"${COMMAND}","timeout":30,"type":"command"}],"matcher":"Bash"}`;

  // Written out by hand in the key order of Codex (version_for_toml), so the test does not repeat the code it checks.
  test.each([
    ['neither', {}, plain],
    ['onFailure continue', { onFailure: 'continue' }, `{"event_name":"pre_tool_use","hooks":[{"async":false,"command":"${COMMAND}","onFailure":"continue","timeout":30,"type":"command"}],"matcher":"Bash"}`],
    ['onFailure block', { onFailure: 'block' }, `{"event_name":"pre_tool_use","hooks":[{"async":false,"command":"${COMMAND}","onFailure":"block","timeout":30,"type":"command"}],"matcher":"Bash"}`],
    ['includeWorkspaceRoots', { includeWorkspaceRoots: true }, `{"event_name":"pre_tool_use","hooks":[{"async":false,"command":"${COMMAND}","includeWorkspaceRoots":true,"timeout":30,"type":"command"}],"matcher":"Bash"}`],
    ['both, with a status message', { onFailure: 'block', includeWorkspaceRoots: true, statusMessage: 's' }, `{"event_name":"pre_tool_use","hooks":[{"async":false,"command":"${COMMAND}","includeWorkspaceRoots":true,"onFailure":"block","statusMessage":"s","timeout":30,"type":"command"}],"matcher":"Bash"}`],
    ['null and false are as good as absent', { onFailure: null, includeWorkspaceRoots: false }, plain],
  ])('%s', (_, over, json) => {
    expect(codexHookHash('PreToolUse', 'Bash', { ...hook, ...over })).toBe(sha(json));
  });

  test('the model events use no matcher', () => {
    for (const event of ['PreModelRequest', 'PostModelRequest']) {
      expect(codexHookHash(event, 'Bash', hook)).toBe(sha(`{"event_name":"${LABELS[event]}","hooks":[{"async":false,"command":"${COMMAND}","timeout":30,"type":"command"}]}`));
    }
  });

  test('a value Codex cannot read has no hash', () => {
    for (const over of [{ onFailure: 'stop' }, { onFailure: true }, { includeWorkspaceRoots: 'yes' }, { includeWorkspaceRoots: null }]) {
      expect(codexHookHash('PreToolUse', 'Bash', { ...hook, ...over }), JSON.stringify(over)).toBeNull();
    }
  });
});

describe('what the check says, over every combination', () => {
  const B = [true, false];
  // Block where nothing can be blocked: an event that cannot be stopped, or a hook that runs beside the work.
  const BLOCK = {
    none: [{}], block: [{ onFailure: 'block' }], continue: [{ onFailure: 'continue' }],
    useless: [{ onFailure: 'block', async: true }, { onFailure: 'block', event: 'SessionEnd' }, { onFailure: 'block', event: 'PreModelRequest' }, { onFailure: 'block', event: 'PostModelRequest' }],
    unreadable: [{ onFailure: 'stop' }],
  };
  const cases = Object.keys(BLOCK).flatMap((kind) => BLOCK[kind].flatMap((form) => B.flatMap((recorded) => B.flatMap((same) => B.flatMap((enabled) => B.flatMap((roots) => B.map((unknown) => ({ kind, form, recorded, same, enabled, roots, unknown }))))))))
    .filter((c) => c.recorded || c.same);

  test(`${cases.length} combinations: never "trusted" for a hook that does not run, never "not run" for one that does`, () => {
    const seen = new Set();
    for (const c of cases) {
      const { event = 'PreToolUse', ...over } = c.form;
      const handler = { type: 'command', command: COMMAND, timeout: 30, ...over, ...(c.roots ? { includeWorkspaceRoots: true } : {}) };
      // Codex's record. A key this check does not know is in the hash of a newer Codex, so it computes another one.
      const now = codexHookHash(event, 'Bash', c.kind === 'unreadable' ? { ...handler, onFailure: 'block' } : handler);
      const recorded = !c.recorded ? null : !c.same ? sha('an earlier registration') : c.unknown ? sha(`${now} with the new key`) : now;
      const { code, text } = check(event, { matcher: 'Bash', hooks: [{ ...handler, ...(c.unknown ? { aNewKey: 1 } : {}) }] }, recorded, { enabled: c.enabled });
      const runs = !['useless', 'unreadable'].includes(c.kind) && c.recorded && c.same && c.enabled;
      const label = JSON.stringify(c);
      const says = code === 0 ? 'runs' : code === 2 ? 'cannot confirm' : 'does not run';
      seen.add(`${says}/${runs}`);
      if (says === 'runs') expect(runs, label).toBe(true);
      if (says === 'does not run') expect(runs, label).toBe(false);
      if (runs) expect(says, label).toBe(c.unknown ? 'cannot confirm' : 'runs');
      if (says === 'cannot confirm') {
        expect(c.unknown && c.recorded && c.enabled, label).toBe(true);
        expect(text, label).toMatch(/CANNOT CONFIRM: .*"aNewKey"[^]*Result: CANNOT CONFIRM$/);
      }
    }
    expect([...seen].sort()).toEqual(['cannot confirm/false', 'cannot confirm/true', 'does not run/false', 'runs/true']);
  }, 120000);

  test('a key this check does not know, with the hash still right, is trusted', () => {
    const handler = { type: 'command', command: COMMAND, timeout: 30 };
    const hash = codexHookHash('PreToolUse', 'Bash', handler);
    expect(check('PreToolUse', { matcher: 'Bash', hooks: [{ ...handler, note: 'ours' }] }, hash).code).toBe(0);
    expect(check('PreToolUse', { matcher: 'Bash', note: 'ours', hooks: [handler] }, sha('other'))).toMatchObject({ code: 2, text: expect.stringContaining('"note"') });
  });

  test('a hook that needs action wins over one that cannot be confirmed (exit 1)', () => {
    const handler = { type: 'command', command: COMMAND, aNewKey: 1 };
    const { code, text } = check('PreToolUse', { matcher: 'Bash', hooks: [handler, { type: 'command', command: 'node other.js' }] }, sha('other'));
    expect(code).toBe(1);
    expect(text).toMatch(/not trusted: .*pre_tool_use:0:1[^]*CANNOT CONFIRM: .*pre_tool_use:0:0/);
  });

  test('a useless block is named with the way out, and an unreadable value takes the whole file', () => {
    const block = check('SessionEnd', { hooks: [{ type: 'command', command: COMMAND, onFailure: 'block' }] }, null);
    expect(block).toMatchObject({ code: 1, text: expect.stringMatching(/does not run these hooks, trusted or not: session_end:0:0.*Take onFailure or async out/) });
    expect(block.text).not.toContain('not trusted:');
    expect(check('PreToolUse', { matcher: 'Bash', hooks: [{ type: 'command', command: COMMAND, onFailure: 'stop' }] }, null))
      .toMatchObject({ code: 1, text: expect.stringMatching(/unknown "onFailure" "stop"/) });
  });

  test('the model events are known: trusted without a matcher in the hash, and no note', () => {
    for (const event of ['PreModelRequest', 'PostModelRequest']) {
      const handler = { type: 'command', command: COMMAND };
      const { code, text } = check(event, { hooks: [handler] }, codexHookHash(event, undefined, handler));
      expect(code, text).toBe(0);
      expect(text).not.toContain('unknown event');
    }
  });
});
