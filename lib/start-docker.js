'use strict';

/**
 * `ai-dev-helm start-docker` (3.11.0, #268): starts Docker Desktop outside the session. Started directly from an
 * agent's session it ends with that session, and takes the containers of all other work down. For use after the owner
 * said the AI may start it; there is no stop and no restart.
 */

const { spawnSync } = require('child_process');

const LIMIT = 3 * 60 * 1000;
const REQUEST = [
  'オーナーに次の文で頼む:',
  '  Docker が止まっています。テストに使うので、起動をお願いします。[本人の操作] 会話から起動すると、会話の終了と一緒に止まるためです。',
];

// WMI creates the process outside the job the session belongs to. A backend that already runs is starting up: only waited for.
const WINDOWS = `
$ErrorActionPreference = 'Stop'
if (Get-Process 'com.docker.backend' -ErrorAction SilentlyContinue) { exit 0 }
$places = @((Join-Path $env:ProgramFiles 'Docker\\Docker'))
$cli = Get-Command docker.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if ($cli) { $places += (Split-Path (Split-Path (Split-Path $cli.Source))) }
$exe = $places | ForEach-Object { Join-Path $_ 'Docker Desktop.exe' } | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $exe) { exit 3 }
$made = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '"' + $exe + '"' }
if ($made.ReturnValue -ne 0) { exit 4 }
`;

const runCommand = (command, args) => spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
const sleepFor = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** @returns {{ exitCode: 0|1, lines: string[] }} 0: Docker answers. 1: it does not, and the lines say what to do. */
function startDocker({ platform = process.platform, run = runCommand, sleep = sleepFor, now = Date.now } = {}) {
  const failed = (...lines) => ({ exitCode: 1, lines: [...lines, ...REQUEST] });
  const answers = () => {
    const info = run('docker', ['info', '--format', '{{.ServerVersion}}']);
    // `docker info` can print its client part and exit 0 without a server.
    return info.status === 0 && String(info.stdout).trim() ? String(info.stdout).trim() : null;
  };

  const running = answers();
  if (running) return { exitCode: 0, lines: [`Docker は動いている（${running}）。何もしていない`] };
  const host = process.env.DOCKER_HOST;
  if (host && !/^(unix|npipe):/.test(host)) return failed('DOCKER_HOST が別のマシンの Docker を指しているので、起動しない');

  const notes = [];
  if (platform === 'win32') {
    const code = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS, 'utf16le').toString('base64')]).status;
    if (code === 3) return failed('Docker Desktop が見つからない');
    if (code !== 0) return failed(`Docker Desktop を起動できなかった（終了コード ${code}）`);
  } else if (platform === 'darwin') {
    if (run('open', ['-g', '-a', 'Docker']).status !== 0) return failed('Docker Desktop を起動できなかった');
    notes.push('macOS では、会話を閉じた後も Docker が動き続けるかは未確認。閉じる前にオーナーへ伝える');
  } else {
    return failed('Linux では起動しない（常駐サービスの起動には、多くの場合、管理者の権限が要る）');
  }

  for (const end = now() + LIMIT; now() < end;) {
    sleep(3000);
    const version = answers();
    if (version) return { exitCode: 0, lines: [`Docker が起動した（${version}）`, ...notes] };
  }
  return failed('起動を頼んだが、3 分待っても Docker が応答しない', ...notes);
}

module.exports = { startDocker };
