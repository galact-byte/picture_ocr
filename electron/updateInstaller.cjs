const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { verifyFile } = require('./updater.cjs');

async function prepareInstaller({ target, downloaded, manifest, directory, parentPid = process.pid }) {
  if (!path.isAbsolute(target) || path.extname(target).toLowerCase() !== '.exe') throw new Error('无法定位真实便携 EXE，请手动安装正式便携版。');
  await verifyFile(downloaded, manifest);
  const stat = await fs.lstat(target);
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('便携 EXE 必须是普通文件。');
  const id = crypto.randomUUID();
  const staged = path.join(path.dirname(target), `.picture-ocr-update-${id}.exe`);
  const runDir = path.join(directory, id);
  await fs.mkdir(runDir, { recursive: true });
  const config = {
    target, staged, backup: `${target}.previous-${id}.exe`, failed: `${target}.failed-${id}.exe`,
    size: manifest.size, sha256: manifest.sha256, parentPid, waitSeconds: 60, lockSeconds: 15,
    ready: path.join(runDir, 'ready'), commit: path.join(runDir, 'commit'), cancel: path.join(runDir, 'cancel'),
    result: path.join(directory, 'last-result.json'),
  };
  let child;
  try {
    await fs.copyFile(downloaded, staged, require('node:fs').constants.COPYFILE_EXCL);
    await verifyFile(staged, manifest);
    const script = path.join(runDir, 'update-helper.ps1');
    await fs.copyFile(path.join(__dirname, 'update-helper.ps1'), script);
    const launcher = path.join(runDir, 'update-launcher.ps1');
    await fs.copyFile(path.join(__dirname, 'update-launcher.ps1'), launcher);
    const configFile = path.join(runDir, 'config.json');
    await fs.writeFile(configFile, JSON.stringify(config), 'utf8');
    let spawnError;
    const powershell = path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const output = await fs.open(path.join(runDir, 'helper.log'), 'a');
    try {
      // 启动器通过 ShellExecute 给助手独立控制台，使其能跨越旧应用正常退出。
      child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', launcher, '-HelperPath', script, '-ConfigPath', configFile], {
        windowsHide: true, stdio: ['ignore', output.fd, output.fd],
        // 不让新版 portable 继承当前解压目录身份。
        env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PORTABLE_EXECUTABLE_') && key !== 'ELECTRON_RUN_AS_NODE')),
      });
      child.once('error', error => { spawnError = error; });
    } finally { await output.close(); }
    for (let attempt = 0; attempt < 100; attempt++) {
      if (spawnError) throw new Error(`更新助手未能启动（${spawnError.code || 'spawn'}）。`);
      if (child.exitCode !== null && child.exitCode !== 0) throw new Error(`更新助手启动失败（${child.exitCode}），请查看 ${path.join(runDir, 'helper.log')}。`);
      try { await fs.access(config.ready); child.unref(); return {
        commit: () => fs.writeFile(config.commit, 'commit', 'utf8'),
        cancel: async () => { await fs.writeFile(config.cancel, 'cancel', 'utf8'); await fs.rm(staged, { force: true }); },
      }; } catch (error) { if (error.code !== 'ENOENT') throw error; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('更新助手准备超时。');
  } catch (error) {
    await fs.writeFile(config.cancel, 'cancel', 'utf8').catch(() => {});
    await fs.rm(staged, { force: true }).catch(() => {});
    if (error.code) throw new Error(`无法在程序所在目录准备更新（${error.code}），请检查空间及写入权限。`);
    throw error;
  }
}
module.exports = { prepareInstaller };
