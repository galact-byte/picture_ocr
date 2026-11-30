const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const powershell = path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function run(script, args = []) {
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; child.stdout.on('data', value => { output += value; }); child.stderr.on('data', value => { output += value; });
  const done = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => resolve({ code, output })); });
  return { child, done };
}
async function until(file) {
  for (let n = 0; n < 100; n++) { try { await fs.access(file); return; } catch {} await delay(100); }
  throw new Error('等待助手标记超时：' + file);
}
test('Windows PowerShell 5.1 真实替换、路径、锁、父进程与回退', { skip: process.platform !== 'win32', timeout: 90000 }, async t => {
  const root = path.resolve('.trellis/.runtime/helper-' + crypto.randomUUID(), "中文 空格 ' & $ [目录]");
  await fs.mkdir(root, { recursive: true });
  const buildDir = path.join(path.dirname(root), 'compile');
  await fs.mkdir(buildDir);
  const compile = path.join(buildDir, 'compile.ps1');
  await fs.writeFile(compile, `param([string]$Directory)\n$ErrorActionPreference='Stop'\nforeach ($name in @('old','new','fail')) {\n$code = if ($name -eq 'fail') { 23 } else { 0 }\n$source = 'public class Fixture_' + $name + ' { public static int Main() { System.IO.File.WriteAllText(System.IO.Path.Combine(System.AppDomain.CurrentDomain.BaseDirectory, "' + $name + '-started.txt"), "started"); return ' + $code + '; } }'\nAdd-Type -TypeDefinition $source -OutputAssembly (Join-Path $Directory ($name + '.exe')) -OutputType ConsoleApplication\n}\n`, 'utf8');
  const compiled = await run(compile, ['-Directory', buildDir]).done;
  assert.equal(compiled.code, 0, compiled.output);
  const helper = path.resolve('electron/update-helper.ps1');
  const oldBytes = await fs.readFile(path.join(buildDir, 'old.exe'));
  const newBytes = await fs.readFile(path.join(buildDir, 'new.exe'));
  async function scenario(name, options = {}) {
    const dir = path.join(root, name); await fs.mkdir(dir);
    const target = path.join(dir, "便携 客户端 ' & $.exe"), staged = path.join(dir, 'staged.exe');
    const bytes = options.failLaunch ? await fs.readFile(path.join(buildDir, 'fail.exe')) : newBytes;
    await fs.writeFile(target, oldBytes); await fs.writeFile(staged, bytes);
    const config = { target, staged, backup: target + '.previous.exe', failed: target + '.failed.exe', parentPid: options.parentPid || 2147483647,
      waitSeconds: 1, lockSeconds: 1, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
      ready: path.join(dir, 'ready'), commit: path.join(dir, 'commit'), cancel: path.join(dir, 'cancel'), result: path.join(dir, 'result.json') };
    if (options.badHash) config.sha256 = '0'.repeat(64);
    const configPath = path.join(dir, 'config.json'); await fs.writeFile(configPath, JSON.stringify(config));
    if (!options.noCommit) await fs.writeFile(config.commit, 'commit');
    let lock;
    if (options.lock) {
      const lockScript = path.join(dir, 'lock.ps1'), marker = path.join(dir, 'locked');
      await fs.writeFile(lockScript, "param([string]$Target,[string]$Marker)\n$f=[IO.File]::Open($Target,'Open','Read','None')\n[IO.File]::WriteAllText($Marker,'locked')\ntry { Start-Sleep -Seconds 15 } finally { $f.Dispose() }", 'utf8');
      lock = run(lockScript, ['-Target', target, '-Marker', marker]); await until(marker);
    }
    try {
      const result = await run(helper, ['-ConfigPath', configPath]).done;
      const report = JSON.parse(await fs.readFile(config.result, 'utf8'));
      if (lock) { lock.child.kill(); await lock.done; lock = null; }
      if (name === 'success') {
        assert.equal(result.code, 0, JSON.stringify(report) + result.output); assert.equal(report.status, 'success');
        assert.deepEqual(await fs.readFile(target), newBytes); assert.deepEqual(await fs.readFile(config.backup), oldBytes);
        await until(path.join(dir, 'new-started.txt'));
      } else if (options.failLaunch) {
        assert.equal(result.code, 1); assert.equal(report.status, 'rolled-back', JSON.stringify(report));
        assert.deepEqual(await fs.readFile(target), oldBytes); await until(path.join(dir, 'old-started.txt'));
        assert.deepEqual(await fs.readFile(config.failed), bytes);
      } else {
        assert.equal(result.code, 1); assert.equal(report.status, 'failed');
        assert.deepEqual(await fs.readFile(target), oldBytes); await assert.rejects(fs.access(config.backup));
      }
    } finally { if (lock) { lock.child.kill(); await lock.done; } }
  }
  try {
    await t.test('中文、空格、单引号、&、$、方括号路径成功替换并原位启动', () => scenario('success'));
    await t.test('SHA-256 错误不退出旧程序、不替换', () => scenario('bad-hash', { badHash: true }));
    await t.test('父进程未退出超时不替换', () => scenario('parent-alive', { parentPid: process.pid }));
    await t.test('未授权退出不替换', () => scenario('no-commit', { noCommit: true }));
    await t.test('EXE 被独占锁定时有限等待，旧 EXE 字节不变', () => scenario('locked', { lock: true }));
    await t.test('新 EXE 明确启动失败时真实回退并启动旧版', () => scenario('launch-failure', { failLaunch: true }));
  } finally { await fs.rm(path.dirname(root), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});
