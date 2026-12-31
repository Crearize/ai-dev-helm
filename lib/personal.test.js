const path = require('path');
const os = require('os');
const fs = require('fs');
const childProcess = require('child_process');
const utils = require('./utils');
const mergeSettingsModule = require('./merge-settings');
const { doPersonal, _setupClaudeCodeGlobal, _setupCursorGlobal, _setupCodexGlobal, _detectModelUpgrade, _detectCodexModelUpgrade } = require('./personal');
const mergeTomlModule = require('./merge-toml');

describe('personal module', () => {
  // Every test gets a home of its own: a selection that installs something must never reach the developer's real one.
  let testHome;
  beforeEach(() => {
    vi.restoreAllMocks();
    testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-personal-home-'));
    vi.spyOn(os, 'homedir').mockReturnValue(testHome);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(testHome, { recursive: true, force: true });
  });

  // 3.7.0: the owner's global context-handoff (harness-hooks "全体設定と重ねるとき"), installed by personal.
  describe('setupContextHandoffGlobal', () => {
    const { _setupContextHandoffGlobal } = require('./personal');
    const { HANDOFF_EVENTS } = require('./runtime-hooks');
    let home;
    beforeEach(() => {
      home = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-personal-handoff-'));
      vi.spyOn(os, 'homedir').mockReturnValue(home);
    });
    afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
    const settingsFile = () => path.join(home, '.claude', 'settings.json');
    const hookFile = () => path.join(home, '.claude', 'hooks', 'context-handoff.cjs');
    const command = () => `node "${hookFile().replace(/\\/g, '/')}" --scope=global`;
    const registrations = (settings) => Object.entries(settings.hooks || {}).flatMap(([event, entries]) =>
      entries.flatMap((entry) => entry.hooks.filter((h) => /context-handoff/.test(h.command)).map((h) => ({ event, matcher: entry.matcher, timeout: h.timeout, command: h.command }))));

    it('copies the hook and registers it once per event, keeping other hooks, also on a re-run', async () => {
      fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
      fs.writeFileSync(settingsFile(), JSON.stringify({ model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node mine.js' }] }] } }));
      for (let n = 0; n < 2; n++) await captureConsole(() => _setupContextHandoffGlobal());
      expect(fs.readFileSync(hookFile(), 'utf8')).toBe(fs.readFileSync(path.join(utils.PACKAGE_ROOT, 'templates', 'hooks', 'context-handoff.cjs'), 'utf8'));
      const settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
      expect(settings.model).toBe('opus');
      expect(settings.hooks.Stop.flatMap((e) => e.hooks).map((h) => h.command)).toContain('node mine.js');
      const byEvent = (list) => [...list].sort((a, b) => a.event.localeCompare(b.event));
      expect(byEvent(registrations(settings))).toEqual(byEvent(HANDOFF_EVENTS.map(({ event, matcher, timeout }) => ({ event, matcher, timeout, command: command() }))));
    });

    it('creates the settings file when there is none, and leaves an unreadable one untouched', async () => {
      await captureConsole(() => _setupContextHandoffGlobal());
      expect(registrations(JSON.parse(fs.readFileSync(settingsFile(), 'utf8')))).toHaveLength(HANDOFF_EVENTS.length);
      fs.writeFileSync(settingsFile(), '{ not json');
      const logs = await captureConsole(() => _setupContextHandoffGlobal());
      expect(fs.readFileSync(settingsFile(), 'utf8')).toBe('{ not json');
      expect(logs.join('\n')).toMatch(/could not be read as JSON/);
    });
  });

  async function captureConsole(fn) {
    const logs = [];
    const origLog = console.log;
    console.log = (...args) => logs.push(args.join(' '));
    try {
      await fn();
    } finally {
      console.log = origLog;
    }
    return logs;
  }

  describe('setupClaudeCodeGlobal', () => {
    it('calls mergeSettings with correct paths', async () => {
      const spy = vi.spyOn(mergeSettingsModule, 'mergeSettings').mockImplementation(() => {});

      const expectedSettingsPath = path.join(os.homedir(), '.claude', 'settings.json');
      const expectedTemplatePath = path.join(utils.PACKAGE_ROOT, 'templates', 'settings-global.json.template');

      await captureConsole(() => _setupClaudeCodeGlobal());

      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(expectedSettingsPath, expectedTemplatePath, { upgradeKeys: [] });
    });

    it('logs setup message', async () => {
      vi.spyOn(mergeSettingsModule, 'mergeSettings').mockImplementation(() => {});

      const logs = await captureConsole(() => _setupClaudeCodeGlobal());
      expect(logs.some((l) => l.includes('Claude Code global settings'))).toBe(true);
    });

    it('template file exists in package', () => {
      const templatePath = path.join(utils.PACKAGE_ROOT, 'templates', 'settings-global.json.template');
      expect(fs.existsSync(templatePath)).toBe(true);
    });
  });

  describe('detectModelUpgrade', () => {
    let tmpDir;
    let targetPath;
    let templatePath;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'detect-model-test-'));
      targetPath = path.join(tmpDir, 'settings.json');
      templatePath = path.join(tmpDir, 'template.json');
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    function writeJson(filePath, data) {
      fs.writeFileSync(filePath, JSON.stringify(data), 'utf8');
    }

    it('returns empty when target file does not exist', async () => {
      writeJson(templatePath, { model: 'claude-opus-4-7' });
      const result = await captureConsole(() =>
        _detectModelUpgrade(targetPath, templatePath, { upgradeModel: false, prompter: null })
      );
      // No output expected since detection short-circuits
      expect(result).toEqual([]);
    });

    it('returns empty when models match', async () => {
      writeJson(targetPath, { model: 'claude-opus-4-7' });
      writeJson(templatePath, { model: 'claude-opus-4-7' });
      let result;
      await captureConsole(async () => {
        result = await _detectModelUpgrade(targetPath, templatePath, { upgradeModel: false, prompter: null });
      });
      expect(result).toEqual([]);
    });

    it('returns ["model"] when upgradeModel flag is set', async () => {
      writeJson(targetPath, { model: 'claude-opus-4-6' });
      writeJson(templatePath, { model: 'claude-opus-4-7' });
      let result;
      const logs = await captureConsole(async () => {
        result = await _detectModelUpgrade(targetPath, templatePath, { upgradeModel: true, prompter: null });
      });
      expect(result).toEqual(['model']);
      expect(logs.some((l) => l.includes('claude-opus-4-6'))).toBe(true);
      expect(logs.some((l) => l.includes('claude-opus-4-7'))).toBe(true);
    });

    it('returns empty without prompter when models differ and flag is off', async () => {
      writeJson(targetPath, { model: 'claude-opus-4-6' });
      writeJson(templatePath, { model: 'claude-opus-4-7' });
      let result;
      const logs = await captureConsole(async () => {
        result = await _detectModelUpgrade(targetPath, templatePath, { upgradeModel: false, prompter: null });
      });
      expect(result).toEqual([]);
      expect(logs.some((l) => l.includes('--upgrade-model'))).toBe(true);
    });

    it('returns ["model"] when prompter answers yes', async () => {
      writeJson(targetPath, { model: 'claude-opus-4-6' });
      writeJson(templatePath, { model: 'claude-opus-4-7' });
      const prompter = { promptInput: vi.fn().mockResolvedValue('y') };
      let result;
      await captureConsole(async () => {
        result = await _detectModelUpgrade(targetPath, templatePath, { upgradeModel: false, prompter });
      });
      expect(result).toEqual(['model']);
      expect(prompter.promptInput).toHaveBeenCalled();
    });

    it('returns empty when prompter answers no', async () => {
      writeJson(targetPath, { model: 'claude-opus-4-6' });
      writeJson(templatePath, { model: 'claude-opus-4-7' });
      const prompter = { promptInput: vi.fn().mockResolvedValue('n') };
      let result;
      const logs = await captureConsole(async () => {
        result = await _detectModelUpgrade(targetPath, templatePath, { upgradeModel: false, prompter });
      });
      expect(result).toEqual([]);
      expect(logs.some((l) => l.includes('Skipped'))).toBe(true);
    });
  });

  describe('setupCodexGlobal', () => {
    it('installs global runtime defaults and safety into an explicit isolated Codex directory', async () => {
      const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-codex-home-'));
      const codexDir = path.join(tempHome, 'alternate-codex-home');
      const configPath = path.join(codexDir, 'config.toml');
      fs.mkdirSync(codexDir, { recursive: true });
      fs.writeFileSync(configPath, [
        'model = "custom-model"',
        'model_reasoning_effort = "max"',
        'approval_policy = "never"',
        'sandbox_mode = "danger-full-access"',
        'rules = []',
      ].join('\n'), 'utf8');
      vi.spyOn(os, 'homedir').mockReturnValue(tempHome);

      await captureConsole(() => _setupCodexGlobal({ codexDir }));

      const config = require('@iarna/toml').parse(fs.readFileSync(configPath, 'utf8'));
      expect(config).toMatchObject({
        model: 'custom-model',
        model_reasoning_effort: 'max',
        approval_policy: 'never',
        sandbox_mode: 'danger-full-access',
        agents: {
          enabled: true,
          default_subagent_model: 'gpt-6.2-sol',
          default_subagent_reasoning_effort: 'medium',
        },
      });
      expect(config).not.toHaveProperty('rules');
      expect(fs.existsSync(path.join(codexDir, 'rules', 'ai-dev-helm-safety.rules'))).toBe(true);
      fs.rmSync(tempHome, { recursive: true, force: true });
    });

    it('template file exists in package', () => {
      const templatePath = path.join(utils.PACKAGE_ROOT, 'templates', 'codex-config-global.toml.template');
      expect(fs.existsSync(templatePath)).toBe(true);
    });
  });

  describe('detectCodexModelUpgrade', () => {
    let tmpDir;
    let targetPath;
    let templatePath;
    const toml = require('@iarna/toml');

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'detect-codex-model-test-'));
      targetPath = path.join(tmpDir, 'config.toml');
      templatePath = path.join(tmpDir, 'template.toml');
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    function writeToml(filePath, data) {
      fs.writeFileSync(filePath, toml.stringify(data), 'utf8');
    }

    it('returns empty when target file does not exist', async () => {
      writeToml(templatePath, { model: 'gpt-5.5' });
      let result;
      await captureConsole(async () => {
        result = await _detectCodexModelUpgrade(targetPath, templatePath, { upgradeModel: false, prompter: null });
      });
      expect(result).toEqual([]);
    });

    it('returns empty when models match', async () => {
      writeToml(targetPath, { model: 'gpt-5.5' });
      writeToml(templatePath, { model: 'gpt-5.5' });
      let result;
      await captureConsole(async () => {
        result = await _detectCodexModelUpgrade(targetPath, templatePath, { upgradeModel: false, prompter: null });
      });
      expect(result).toEqual([]);
    });

    it('returns ["model"] when upgradeModel flag is set', async () => {
      writeToml(targetPath, { model: 'gpt-5.4' });
      writeToml(templatePath, { model: 'gpt-5.5' });
      let result;
      const logs = await captureConsole(async () => {
        result = await _detectCodexModelUpgrade(targetPath, templatePath, { upgradeModel: true, prompter: null });
      });
      expect(result).toEqual(['model']);
      expect(logs.some((l) => l.includes('gpt-5.4'))).toBe(true);
      expect(logs.some((l) => l.includes('gpt-5.5'))).toBe(true);
    });

    it('returns ["model"] when prompter answers yes', async () => {
      writeToml(targetPath, { model: 'gpt-5.4' });
      writeToml(templatePath, { model: 'gpt-5.5' });
      const prompter = { promptInput: vi.fn().mockResolvedValue('y') };
      let result;
      await captureConsole(async () => {
        result = await _detectCodexModelUpgrade(targetPath, templatePath, { upgradeModel: false, prompter });
      });
      expect(result).toEqual(['model']);
      expect(prompter.promptInput).toHaveBeenCalled();
    });

    it('returns empty when prompter answers no', async () => {
      writeToml(targetPath, { model: 'gpt-5.4' });
      writeToml(templatePath, { model: 'gpt-5.5' });
      const prompter = { promptInput: vi.fn().mockResolvedValue('n') };
      let result;
      const logs = await captureConsole(async () => {
        result = await _detectCodexModelUpgrade(targetPath, templatePath, { upgradeModel: false, prompter });
      });
      expect(result).toEqual([]);
      expect(logs.some((l) => l.includes('Skipped'))).toBe(true);
    });
  });

  describe('setupCursorGlobal', () => {
    it('copies rules to clipboard on supported platform', async () => {
      const spy = vi.spyOn(childProcess, 'execSync').mockImplementation(() => {});

      const logs = await captureConsole(() => { _setupCursorGlobal(); return Promise.resolve(); });

      expect(spy).toHaveBeenCalled();
      const clipCmd = spy.mock.calls[0][0];
      expect(['pbcopy', 'clip', 'xclip -selection clipboard']).toContain(clipCmd);
      expect(logs.some((l) => l.includes('clipboard'))).toBe(true);
    });

    it('falls back to printing rules when clipboard is unavailable', async () => {
      vi.spyOn(childProcess, 'execSync').mockImplementation(() => { throw new Error('no clipboard'); });

      const logs = await captureConsole(() => { _setupCursorGlobal(); return Promise.resolve(); });

      expect(logs.some((l) => l.includes('Safety Rules'))).toBe(true);
      expect(logs.some((l) => l.includes('Clipboard not available'))).toBe(true);
    });

    it('rules content includes expected sections', async () => {
      vi.spyOn(childProcess, 'execSync').mockImplementation(() => { throw new Error('no clipboard'); });

      const logs = await captureConsole(() => { _setupCursorGlobal(); return Promise.resolve(); });

      expect(logs.some((l) => l.includes('Development Rules'))).toBe(true);
      expect(logs.some((l) => l.includes('git push --force'))).toBe(true);
    });
  });

  describe('doPersonal', () => {
    it('handles option 1 selection correctly', async () => {
      const mockPrompter = {
        promptMultiple: vi.fn().mockResolvedValue(['1']),
        promptInput: vi.fn(),
        close: vi.fn(),
      };
      vi.spyOn(utils, 'createPrompter').mockReturnValue(mockPrompter);
      // Short-circuit detectModelUpgrade by reporting target file as missing
      vi.spyOn(fs, 'existsSync').mockReturnValue(false);
      const mergeSpy = vi.spyOn(mergeSettingsModule, 'mergeSettings').mockImplementation(() => {});

      await captureConsole(() => doPersonal());

      expect(mergeSpy).toHaveBeenCalledTimes(1);
      expect(mockPrompter.close).toHaveBeenCalled();
    });

    it('passes upgradeModel option through to setupClaudeCodeGlobal', async () => {
      const mockPrompter = {
        promptMultiple: vi.fn().mockResolvedValue(['1']),
        promptInput: vi.fn(),
        close: vi.fn(),
      };
      vi.spyOn(utils, 'createPrompter').mockReturnValue(mockPrompter);
      vi.spyOn(fs, 'existsSync').mockReturnValue(false);
      const mergeSpy = vi.spyOn(mergeSettingsModule, 'mergeSettings').mockImplementation(() => {});

      await captureConsole(() => doPersonal({ upgradeModel: true }));

      expect(mergeSpy).toHaveBeenCalledTimes(1);
      // upgradeKeys is [] here because target file is mocked as missing,
      // but the option is still threaded through (verified separately in detectModelUpgrade tests)
      expect(mergeSpy.mock.calls[0][2]).toEqual({ upgradeKeys: [] });
    });

    it('handles option 3 (Codex) selection correctly', async () => {
      const mockPrompter = {
        promptMultiple: vi.fn().mockResolvedValue(['3']),
        promptInput: vi.fn(),
        close: vi.fn(),
      };
      vi.spyOn(utils, 'createPrompter').mockReturnValue(mockPrompter);
      const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'personal-codex-selection-'));
      vi.spyOn(os, 'homedir').mockReturnValue(tempHome);
      const mergeSpy = vi.spyOn(mergeTomlModule, 'mergeToml').mockImplementation(() => {});

      // CODEX_HOME takes precedence over os.homedir() in a live Codex session.
      // A mocked home alone used to install roles/rules into the developer's profile.
      const sandbox = path.join(tempHome, '.codex');
      try {
        await captureConsole(() => doPersonal({ codexDir: sandbox }));
        expect(mergeSpy).toHaveBeenCalledTimes(1);
        expect(mergeSpy.mock.calls[0][0]).toBe(path.join(sandbox, 'config.toml'));
        expect(mockPrompter.close).toHaveBeenCalled();
        expect(fs.existsSync(path.join(sandbox, 'agents', 'helm-explorer.toml'))).toBe(true);
      } finally {
        fs.rmSync(tempHome, { recursive: true, force: true });
      }
    });

    it('handles option 2 selection correctly', async () => {
      const mockPrompter = {
        promptMultiple: vi.fn().mockResolvedValue(['2']),
        close: vi.fn(),
      };
      vi.spyOn(utils, 'createPrompter').mockReturnValue(mockPrompter);
      vi.spyOn(childProcess, 'execSync').mockImplementation(() => {});

      const logs = await captureConsole(() => doPersonal());

      expect(logs.some((l) => l.includes('clipboard'))).toBe(true);
      expect(mockPrompter.close).toHaveBeenCalled();
    });

    // 3.11.0 (#269)
    it('option 5 puts command-guard and the body it reads the conversation with into the global settings', async () => {
      const { COMMAND_GUARD_EVENTS } = require('./runtime-hooks');
      vi.spyOn(utils, 'createPrompter').mockReturnValue({ promptMultiple: vi.fn().mockResolvedValue(['5']), close: vi.fn() });
      const claude = path.join(testHome, '.claude');
      fs.mkdirSync(claude);
      fs.writeFileSync(path.join(claude, 'settings.json'), JSON.stringify({ model: 'opus', hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node mine.js' }] }] } }));
      for (let n = 0; n < 2; n++) await captureConsole(() => doPersonal());
      for (const name of ['command-guard.cjs', 'context-handoff.cjs']) {
        expect(fs.readFileSync(path.join(claude, 'hooks', name))).toEqual(fs.readFileSync(path.join(utils.PACKAGE_ROOT, 'templates', 'hooks', name)));
      }
      const settings = JSON.parse(fs.readFileSync(path.join(claude, 'settings.json'), 'utf8'));
      expect(settings.model).toBe('opus');
      expect(settings.hooks.PreToolUse[0].hooks[0].command).toBe('node mine.js');
      const command = `node "${path.join(claude, 'hooks', 'command-guard.cjs').replace(/\\/g, '/')}" --scope=global`;
      for (const { event, matcher, timeout } of COMMAND_GUARD_EVENTS) {
        expect(settings.hooks[event].filter((entry) => entry.hooks.some((h) => /command-guard/.test(h.command)))).toEqual([{ matcher, hooks: [{ type: 'command', command, timeout }] }]);
      }
      // context-handoff is only read by it here; registering it stays option 4.
      expect(JSON.stringify(settings)).not.toContain('context-handoff.cjs');
    });

    it('warns on invalid selection numbers', async () => {
      const mockPrompter = {
        promptMultiple: vi.fn().mockResolvedValue(['6', 'abc']),
        close: vi.fn(),
      };
      vi.spyOn(utils, 'createPrompter').mockReturnValue(mockPrompter);

      const logs = await captureConsole(() => doPersonal());

      expect(logs.some((l) => l.includes('Warning') && l.includes('"6"'))).toBe(true);
      expect(logs.some((l) => l.includes('Warning') && l.includes('"abc"'))).toBe(true);
    });

    it('closes prompter even when an error occurs', async () => {
      const mockPrompter = {
        promptMultiple: vi.fn().mockRejectedValue(new Error('stdin error')),
        close: vi.fn(),
      };
      vi.spyOn(utils, 'createPrompter').mockReturnValue(mockPrompter);

      await expect(doPersonal()).rejects.toThrow('stdin error');
      expect(mockPrompter.close).toHaveBeenCalled();
    });
  });
});
