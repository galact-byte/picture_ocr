import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const parent = path.resolve('.trellis/.runtime/update-portable');
await fs.mkdir(parent, { recursive: true });
const buildRoot = await fs.mkdtemp(path.join(parent, 'run-'));
console.log('隔离便携验证目录：' + buildRoot);
const source = path.join(buildRoot, 'source');
await fs.mkdir(source, { recursive: true });
const pkg = JSON.parse(await fs.readFile('package.json', 'utf8'));
await fs.cp('electron', path.join(source, 'electron'), { recursive: true });
await fs.cp('dist', path.join(source, 'dist'), { recursive: true });
for (const file of ['LICENSE', 'NOTICE']) await fs.copyFile(file, path.join(source, file));
await fs.copyFile('scripts/update-portable-host.cjs', path.join(source, 'electron/update-test-host.cjs'));
await build({
  stdin: {
    contents: "export {createProjectDocument,saveProjectWithImages,loadProject,listProjects,resolveImageData} from './src/utils/db';",
    resolveDir: process.cwd(),
  },
  bundle: true, platform: 'browser', format: 'iife', globalName: 'updateTestApi',
  outfile: path.join(source, 'electron/update-test-api.js'),
});

async function waitFile(file, timeout = 90000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { return JSON.parse(await fs.readFile(file, 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await delay(200);
  }
  throw new Error('等待便携测试文件超时：' + file);
}

async function pack(version) {
  const output = path.join(buildRoot, 'build-' + version);
  const fixture = {
    name: pkg.name, version, description: pkg.description, author: pkg.author,
    main: 'electron/update-test-host.cjs',
    build: {
      ...pkg.build,
      // 使用已安装的 Electron；只省去夹具的压缩时间，不改变 portable 启动器。
      compression: 'store', npmRebuild: false,
      electronVersion: require('electron/package.json').version,
      electronDist: path.resolve('node_modules/electron/dist'), directories: { output },
    },
  };
  await fs.writeFile(path.join(source, 'package.json'), JSON.stringify(fixture, null, 2));
  const logPath = path.join(buildRoot, 'build-' + version + '.log');
  const log = await fs.open(logPath, 'w');
  const child = spawn(process.execPath, [
    'node_modules/electron-builder/out/cli/cli.js', '--projectDir', source, '--win', '--publish', 'never',
  ], { stdio: ['ignore', log.fd, log.fd] });
  const timer = setTimeout(() => child.kill(), 180000);
  try {
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject); child.once('exit', resolve);
    });
    assert.equal(code, 0, '打包失败，查看 ' + logPath);
  } finally { clearTimeout(timer); await log.close(); }
  return path.join(output, `picture_ocr-${version}.exe`);
}

const old = await pack('0.13.1');
const newer = await pack('0.13.2');
const root = path.join(buildRoot, "运行 中文 空格 ' & $ [目录]");
await fs.mkdir(root, { recursive: true });
const profile = path.join(root, 'profile');
await fs.mkdir(profile, { recursive: true });
await fs.mkdir(path.join(root, 'appdata'), { recursive: true });
const target = path.join(root, "隔离 中文 空格 ' & $.exe");
await fs.copyFile(old, target);
await fs.copyFile(newer, path.join(root, 'new.exe'));
const bytes = await fs.readFile(newer);
const oldBytes = await fs.readFile(old);
const manifest = {
  schemaVersion: 1, version: '0.13.2', platform: 'win32', arch: 'x64',
  file: 'picture_ocr-0.13.2.exe', size: bytes.length,
  sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
};
await fs.writeFile(path.join(root, 'manifest.json'), JSON.stringify(manifest));
await fs.writeFile(path.join(root, 'release.json'), JSON.stringify({
  tag_name: 'v0.13.2', draft: false, prerelease: false,
  assets: [
    { name: manifest.file, size: manifest.size },
    { name: 'picture-ocr-update.json', size: JSON.stringify(manifest).length },
  ],
}));

function launch(mode) {
  const env = { ...process.env, UPDATE_QA_ROOT: root, UPDATE_QA_MODE: mode };
  for (const key of Object.keys(env)) {
    if (key === 'ELECTRON_RUN_AS_NODE' || key.startsWith('PORTABLE_EXECUTABLE_')) delete env[key];
  }
  const child = spawn(target, [], { env, stdio: 'ignore' });
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', () => resolve({ exited: new Promise(done => child.once('exit', done)) }));
  });
}

const seedRun = await launch('seed');
const seed = await waitFile(path.join(root, 'seed-result.json'));
assert.ok(!seed.error, seed.error);
await seedRun.exited;
assert.equal(seed.packaged, true);
assert.equal(path.resolve(seed.portable), target);
const data = path.join(root, '自选数据目录');
await fs.mkdir(data, { recursive: true });
await fs.rename(path.join(profile, 'IndexedDB'), path.join(data, 'IndexedDB'));
const config = JSON.stringify({ dataDir: data });
await fs.writeFile(path.join(profile, 'data-location.json'), config);

const updateRun = await launch('update');
const result = await waitFile(path.join(root, 'result.json'), 110000);
assert.ok(!result.error, result.error);
assert.equal(result.version, '0.13.2');
assert.equal(result.packaged, true);
assert.equal(result.renderedImage, true);
assert.equal(path.resolve(result.portable), target);
assert.equal(result.location.current, data);
assert.equal(await fs.readFile(path.join(profile, 'data-location.json'), 'utf8'), config);
assert.deepEqual(result.project, seed.project);
assert.equal(result.image, seed.image);
assert.deepEqual(await fs.readFile(target), bytes);
const backup = (await fs.readdir(root)).find(name => name.startsWith(path.basename(target) + '.previous-'));
assert.ok(backup);
assert.deepEqual(await fs.readFile(path.join(root, backup)), oldBytes);
const gates = await waitFile(path.join(root, 'old-gates.json'));
assert.equal(gates.pendingWriteBlocked, true);
assert.equal(gates.beforeUnloadRecovered, true);
const helperResult = await waitFile(path.join(root, 'appdata/picture-ocr-updates/last-result.json'));
assert.equal(helperResult.status, 'success');
await updateRun.exited;
await fs.writeFile(path.join(parent, 'latest.json'), JSON.stringify({ root, result, helperResult, gates }, null, 2));
console.log('PASS 真实 Windows x64 portable 0.13.1 → 0.13.2：正式 IPC 下载/校验/写入门禁/取消关窗恢复/助手替换/原路径重启、自选数据目录指针原样保留、原项目与图片逐值一致、真实图片显示、旧 EXE 备份字节一致。更新网络为隔离传输，不代表线上发布验证。');
