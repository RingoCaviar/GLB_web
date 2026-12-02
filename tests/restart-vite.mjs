import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';

test('stops and restarts a recorded Vite service when taskkill requires administrator rights', {
  skip: process.platform !== 'win32',
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'glb restart '));
  const rootScripts = new URL('../scripts/', import.meta.url);
  const pidFile = join(root, 'service.pid');
  const stopFile = join(root, 'stop-requested');
  let original;

  try {
    await mkdir(join(root, 'scripts'));
    await mkdir(join(root, 'node_modules/vite/bin'), { recursive: true });
    for (const name of ['start-vite.mjs', 'restart-vite.mjs', 'stop-vite-tree.ps1']) {
      await copyFile(new URL(name, rootScripts), join(root, 'scripts', name));
    }
    const vite = join(root, 'node_modules/vite/bin/vite.js');
    await writeFile(vite, `
      const server = require('node:http').createServer((request, response) => {
        response.end(String(process.pid));
        if (request.url === '/stop-later') setTimeout(() => process.exit(0), 700);
      });
      const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
      server.listen(port, '127.0.0.1', () => console.log(server.address().port));
    `);

    // Simulate access denial and the UAC dialog; run the real privileged helper on our own process.
    await copyFile(new URL('stop-vite.ps1', rootScripts), join(root, 'scripts/stop-impl.ps1'));
    await writeFile(join(root, 'scripts/stop-vite.ps1'), `
      param($Port, $TargetPid, $PidFile, $StopRequestFile, [switch]$AllowUnrecorded)
      function taskkill.exe {
        if ($env:GLB_RESTART_TEST_MODE -eq 'normal') {
          & (Join-Path ([Environment]::SystemDirectory) 'taskkill.exe') @args
        } elseif ($env:GLB_RESTART_TEST_MODE -eq 'delayed') {
          $null = (New-Object Net.WebClient).DownloadString("http://127.0.0.1:$Port/stop-later")
          $global:LASTEXITCODE = 0
        } else { $global:LASTEXITCODE = 128 }
      }
      function Start-Process {
        param($FilePath, $ArgumentList, $Verb, $WindowStyle, [switch]$PassThru, [switch]$Wait)
        if ($Verb -ne 'RunAs') { throw 'Expected RunAs' }
        if ($env:GLB_RESTART_TEST_MODE -eq 'cancel') { throw [ComponentModel.Win32Exception]::new(1223) }
        $null = $PSBoundParameters.Remove('Verb')
        Microsoft.PowerShell.Management\\Start-Process @PSBoundParameters
      }
      & "$PSScriptRoot/stop-impl.ps1" @PSBoundParameters
      exit $LASTEXITCODE
    `);

    original = spawn(process.execPath, [vite, '--port', '0'], { windowsHide: true });
    const output = createInterface({ input: original.stdout });
    const [port] = await once(output, 'line', { signal: AbortSignal.timeout(5_000) });
    output.close();
    const restart = (mode = 'elevate') => spawnSync(process.execPath, [
      join(root, 'scripts/restart-vite.mjs'),
      port, 'stdout.log', 'stderr.log', pidFile, stopFile,
    ], {
      encoding: 'utf8', timeout: 20_000, windowsHide: true,
      env: { ...process.env, GLB_RESTART_TEST_MODE: mode },
    });
    const responsePid = async () => (await fetch(`http://127.0.0.1:${port}/`, {
      signal: AbortSignal.timeout(3_000),
    })).text();

    const unknown = restart();
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /端口 .* 正被未识别进程占用/);
    assert.doesNotMatch(unknown.stdout, /正在请求管理员权限/);
    await assert.rejects(access(stopFile), { code: 'ENOENT' });

    await writeFile(pidFile, String(original.pid));
    // Exercise menu 5 on the fixture's port, preserving the launcher's GBK bytes.
    const launcher = await readFile(new URL('../启动服务.bat', import.meta.url), 'latin1');
    await writeFile(join(root, 'menu.bat'), launcher
      .replace('PORT=5173', 'PORT=' + port)
      .replace('PID_FILE=.glb-viewer.pid', 'PID_FILE=service.pid')
      .replace('STOP_REQUEST_FILE=.glb-viewer-stop-requested', 'STOP_REQUEST_FILE=stop-requested'), 'latin1');
    const stopFromMenu = (mode) => spawnSync('cmd.exe', ['/d', '/c', 'menu.bat'], {
      cwd: root, input: '5\r\n', timeout: 20_000, windowsHide: true,
      env: { ...process.env, GLB_RESTART_TEST_MODE: mode },
    });
    const menuCancel = stopFromMenu('cancel');
    assert.match(menuCancel.stderr.toString(), /已取消管理员授权/);
    assert.equal(await responsePid(), String(original.pid));
    await assert.rejects(access(stopFile), { code: 'ENOENT' });
    const canceled = restart('cancel');
    assert.equal(canceled.status, 1);
    assert.match(canceled.stderr, /已取消管理员授权，服务仍在运行/);
    assert.equal(await responsePid(), String(original.pid));
    await assert.rejects(access(stopFile), { code: 'ENOENT' });

    const result = restart();
    assert.equal(result.status, 0, result.error?.message || result.stderr);
    assert.match(result.stdout, /正在请求管理员权限/);
    const newPid = Number(await readFile(pidFile, 'ascii'));
    assert.notEqual(newPid, original.pid);
    assert.equal(await responsePid(), String(newPid));

    const normal = restart('normal');
    assert.equal(normal.status, 0, normal.error?.message || normal.stderr);
    assert.doesNotMatch(normal.stdout, /正在请求管理员权限/);
    const ordinaryPid = Number(await readFile(pidFile, 'ascii'));
    assert.notEqual(ordinaryPid, newPid);
    assert.equal(await responsePid(), String(ordinaryPid));

    // Another process now owns the same port. A stale stop request must leave it alone.
    const replaced = spawnSync('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts/stop-vite.ps1'),
      '-Port', port, '-TargetPid', String(original.pid), '-PidFile', pidFile, '-StopRequestFile', stopFile,
    ], { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
    assert.equal(replaced.status, 1);
    assert.match(replaced.stderr, /端口 .* 已由另一进程占用/);
    assert.equal(await responsePid(), String(ordinaryPid));
    assert.equal(Number(await readFile(pidFile, 'ascii')), ordinaryPid);

    const menuStop = stopFromMenu('elevate');
    assert.equal(menuStop.status, 0, menuStop.error?.message || menuStop.stderr.toString());
    assert.match(menuStop.stdout.toString(), /正在请求管理员权限/);
    assert.match(new TextDecoder('gbk').decode(menuStop.stdout), /\[成功\] 服务已经停止/);
    await assert.rejects(access(pidFile), { code: 'ENOENT' });
    await assert.rejects(responsePid());

    const started = restart('normal');
    assert.equal(started.status, 0, started.error?.message || started.stderr);
    const delayed = stopFromMenu('delayed');
    assert.match(new TextDecoder('gbk').decode(delayed.stdout), /\[成功\] 服务已经停止/);
    await assert.rejects(responsePid());
  } finally {
    const recorded = Number(await readFile(pidFile, 'ascii').catch(() => ''));
    if (recorded && recorded !== original?.pid) {
      try { process.kill(recorded); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
    if (original && original.exitCode === null && original.signalCode === null) {
      original.kill();
      await once(original, 'exit');
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
