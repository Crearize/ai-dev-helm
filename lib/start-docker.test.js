const { startDocker } = require('./start-docker');

/** Docker answers from the nth `docker info` on; `start` is the exit code of the start command. */
const machine = (platform, { from = Infinity, start = 0 } = {}) => {
  let time = 0;
  let asked = 0;
  const started = [];
  const run = (command, args) => {
    if (command === 'docker') {
      expect(args[0]).toBe('info');
      asked += 1;
      return { status: 0, stdout: asked >= from ? '29.0.0\n' : '\n' }; // exit 0 without a server happens
    }
    started.push(command === 'powershell.exe' ? Buffer.from(args[args.length - 1], 'base64').toString('utf16le') : [command, ...args].join(' '));
    return { status: start };
  };
  const result = startDocker({ platform, run, sleep: (ms) => { time += ms; }, now: () => time });
  return { ...result, text: result.lines.join('\n'), started, waited: time };
};

beforeEach(() => vi.stubEnv('DOCKER_HOST', ''));
afterEach(() => vi.unstubAllEnvs());

test.each(['win32', 'darwin', 'linux'])('%s: a running Docker is left alone', (platform) => {
  expect(machine(platform, { from: 1 })).toMatchObject({ exitCode: 0, started: [], waited: 0 });
});

test('Windows: started through WMI, outside the session, and waited for', () => {
  const r = machine('win32', { from: 4 });
  expect(r).toMatchObject({ exitCode: 0, waited: 9000 });
  expect(r.started).toHaveLength(1);
  expect(r.started[0]).toContain('Win32_Process -MethodName Create');
  expect(r.started[0]).not.toMatch(/Start-Process|Stop-|restart/i);
});

test('macOS: started, and says what is not known', () => {
  const r = machine('darwin', { from: 2 });
  expect(r).toMatchObject({ exitCode: 0, started: ['open -g -a Docker'] });
  expect(r.text).toContain('未確認');
});

test.each([
  ['linux', {}, 0, 0, 'Linux では起動しない'],
  ['win32', { start: 3 }, 1, 0, '見つからない'],
  ['win32', { start: 4 }, 1, 0, '起動できなかった'],
  ['win32', {}, 1, 180000, '3 分待っても'],
])('%s %o: exit 1 with the words to ask the owner with', (platform, options, starts, waited, why) => {
  const r = machine(platform, options);
  expect(r).toMatchObject({ exitCode: 1, waited });
  expect(r.started).toHaveLength(starts);
  expect(r.text).toContain(why);
  expect(r.text).toContain('起動をお願いします');
});

test('a Docker of another machine is not started here', () => {
  vi.stubEnv('DOCKER_HOST', 'ssh://user@server');
  expect(machine('win32')).toMatchObject({ exitCode: 1, started: [] });
});
