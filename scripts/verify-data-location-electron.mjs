import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, renameSync, readFileSync, writeFileSync, existsSync, rmSync, readdirSync, cpSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const output = path.resolve('.trellis/.runtime/data-location-qa');
mkdirSync(output, { recursive: true });
const root = mkdtempSync(path.resolve('.trellis/.runtime/location-qa-'));
const bundle = path.join(root, 'api.js');
await build({ stdin: { contents: "export {createProjectDocument,saveProjectWithImages,loadProject,listProjects,resolveImageData,readProjectBackupSnapshot,readLibraryBackupSnapshot} from './src/utils/db'; export {buildProjectBackup,buildLibraryBackup,openBackup} from './src/utils/backupFormat'; export {createDesktopBackupTarget,commitBackup,loadBackupCatalog} from './src/utils/backupRepository';", resolveDir: process.cwd() }, bundle: true, platform: 'browser', format: 'iife', globalName: 'locationApi', outfile: bundle });
const defaultDir = path.join(root, 'default');
const original = path.join(root, 'original');
const renamed = path.join(root, 'renamed');
mkdirSync(defaultDir); mkdirSync(original);
const configPath = path.join(defaultDir, 'data-location.json');
const config = value => writeFileSync(configPath, JSON.stringify(value));
const reports = [];
const backupRecovery = process.argv.includes('--backup-recovery');
const corruption = process.argv.includes('--corruption') || backupRecovery;
const backupFiles = process.argv.includes('--backup') || backupRecovery;
let backupDirectory;
let executable = require('electron');
let launchArgs = ['scripts/data-location-electron.cjs'];
if (process.argv.includes('--packaged')) {
  // 启动宿主仅隔离 profile/appData 与原生对话框；产品 main/preload、页面和存储模块原样打包。
  const source = path.join(root, 'package-source'); mkdirSync(source);
  for (const directory of ['electron', 'dist']) cpSync(directory, path.join(source, directory), { recursive: true });
  for (const file of ['LICENSE', 'NOTICE']) cpSync(file, path.join(source, file));
  cpSync('scripts/data-location-electron.cjs', path.join(source, 'electron/location-test-host.cjs'));
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  writeFileSync(path.join(source, 'package.json'), JSON.stringify({ ...pkg, main: 'electron/location-test-host.cjs', build: { ...pkg.build, compression: 'store', npmRebuild: false,
    electronVersion: require('electron/package.json').version, electronDist: path.resolve('node_modules/electron/dist'), directories: { output: path.join(root, 'package') } } }));
  const pack = spawn(process.execPath, ['node_modules/electron-builder/out/cli/cli.js', '--projectDir', source, '--win', '--dir', '--publish', 'never'], { stdio: 'pipe' });
  let log = ''; pack.stdout.on('data', value => { log += value; }); pack.stderr.on('data', value => { log += value; });
  const packTimer = setTimeout(() => pack.kill(), 180000);
  try {
    const code = await new Promise((resolve, reject) => { pack.once('error', reject); pack.once('close', resolve); });
    writeFileSync(path.join(output, 'package-build.log'), log); assert.equal(code, 0, log.slice(-2000));
  } finally { clearTimeout(packTimer); }
  const unpacked = path.join(root, 'package', 'win-unpacked');
  executable = path.join(unpacked, readdirSync(unpacked).find(name => name.endsWith('.exe'))); launchArgs = [];
  const { extractFile } = require('@electron/asar');
  for (const file of ['electron/main.cjs', 'electron/preload.cjs', 'electron/storageIntegrity.cjs', 'electron/backupFiles.cjs', 'dist/index.html']) {
    assert.deepEqual(extractFile(path.join(unpacked, 'resources/app.asar'), file), readFileSync(file), `打包产品文件不一致：${file}`);
  }
  console.log('PASS 隔离打包产品 main/preload、物理损坏检查、备份文件模块与页面逐字节一致');
}
function inventory(dir) {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? inventory(file).map(item => [entry.name + '/' + item[0], item[1]])
      : [[entry.name, createHash('sha256').update(readFileSync(file)).digest('hex')]];
  });
}
async function run(mode, chosen = renamed, profile = mode === 'seed' ? original : defaultDir) {
  const reportFile = path.join(root, `${reports.length}-${mode}.json`);
  const env = { ...process.env, LOCATION_QA_MODE: mode, LOCATION_QA_BACKUP: backupFiles ? '1' : '0', LOCATION_QA_LARGE: corruption ? '1' : '0', LOCATION_QA_PROFILE: profile, LOCATION_QA_CHOSEN: chosen, LOCATION_QA_BACKUP_DIRECTORY: backupDirectory || '', LOCATION_QA_BUNDLE: bundle, LOCATION_QA_REPORT: reportFile, LOCATION_QA_SCREENSHOT: path.join(output, `${reports.length}-${mode}.png`) };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(executable, launchArgs, { env, stdio: 'pipe' });
  let stderr = ''; child.stderr.on('data', value => { stderr += value; }); child.stdout.resume();
  const timer = setTimeout(() => child.kill(), 40000);
  try {
    const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
    if (mode === 'backup-recovery' && code === 0) {
      const deadline = Date.now() + 30000;
      while (!existsSync(reportFile) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(existsSync(reportFile), `无报告 ${mode}: ${stderr.slice(-2000)}`);
    const report = JSON.parse(readFileSync(reportFile));
    assert.equal(code, 0, report.error || stderr.slice(-2000));
    assert.ok(!report.error, report.error);
    if (process.env.LOCATION_QA_VISIBLE !== '1') assert.equal(report.visibleWindowCount, 0, `后台测试不得显示窗口：${mode}`);
    assert.deepEqual(report.rendererErrors, [], `渲染错误：${mode}`);
    assert.deepEqual(report.failedRequests, [], `本地资源请求失败：${mode}`);
    reports.push({ mode, report });
    return report;
  } finally { clearTimeout(timer); }
}
const assertData = (report, rendered = true) => {
  assert.equal(report.project.id, 'location-qa-system');
  assert.equal(report.project.assets[0].items[0].images.length, 1);
  assert.equal(report.summaries.length, 1);
  assert.ok(report.data.startsWith('data:image/png;base64,'));
  assert.equal(report.windowCount, 1);
  if (rendered) {
    assert.equal(report.visibleSystem, true, '重连后的列表必须显示原系统');
    assert.equal(report.renderedImage, true, '打开原系统后图片必须实际显示');
  }
};
const assertProjectContent = (before, after) => {
  // 打开系统沿用既有自动保存，会推进 updatedAt；其余字段必须逐值保留。
  const { updatedAt: beforeTime, ...beforeContent } = before;
  const { updatedAt: afterTime, ...afterContent } = after;
  assert.deepEqual(afterContent, beforeContent);
  assert.ok(Number.isFinite(afterTime) && afterTime >= beforeTime, '更新时间不得倒退');
};
try {
  // 直接在原目录种库并正常退出，再重命名整个目录；不连续搬动同一子树。
  config({});
  assertData(await run('seed'), false);
  renameSync(original, renamed);
  config({ dataDir: original });
  const canceled = await run('cancel');
  assert.equal(canceled.windowCount, 0); assert.ok(canceled.exitedBeforeWindow);
  assert.ok(!existsSync(original));
  console.log('PASS 真实客户端取消定位不打开工作台、不重建旧路径');
  const invalid = await run('read', path.join(root, 'invalid'));
  assert.equal(invalid.windowCount, 0);
  assert.equal(JSON.parse(readFileSync(configPath)).dataDir, original);
  console.log('PASS 无效目录不更新指针、不打开空库');
  const recovered = await run('read'); assertData(recovered);
  assert.equal(recovered.location.current, renamed);
  assert.ok(recovered.events.every(event => event.windowCount === 0));
  assert.ok(!existsSync(original));
  console.log('PASS 真实重命名恢复：正式 main/preload 读取原项目、摘要和图片并解码');
  const normal = await run('read'); assertData(normal); assert.equal(normal.events.length, 0);
  assertProjectContent(recovered.project, normal.project); assert.equal(normal.data, recovered.data);
  console.log('PASS 再次启动使用持久指针，数据内容保持一致');
  // 模拟旧版已创建有效但空的数据库目录：从存储设置 IPC 选择真实目录。
  config({});
  const selected = await run('choose');
  assert.equal(selected.project, null); assert.equal(selected.selection.mode, 'connect');
  const connected = await run('read'); assertData(connected);
  assertProjectContent(recovered.project, connected.project); assert.equal(connected.data, recovered.data);
  assert.equal(connected.location.current, renamed);
  assert.ok(!existsSync(path.join(renamed, '证据采集数据')));
  console.log('PASS 已建空库通过正式 IPC 重连原目录，不合并、不创建嵌套目录');
  const backup = path.join(root, 'old-backup', '证据采集数据');
  cpSync(renamed, backup, { recursive: true });
  const backupBefore = inventory(backup);
  config({ dataDir: renamed, backup: { dir: backup, createdAt: Date.now() - 30 * 86400000, isDefaultRoot: false, preserve: false } });
  const canceledDeletion = await run('settings'); assertData(canceledDeletion);
  assert.deepEqual(canceledDeletion.settings, { confirmed: false, retainedMessage: true });
  assert.deepEqual(inventory(backup), backupBefore, '过期旧配置及取消手动删除不得改变旧副本');
  console.log('PASS 正式设置页保留过期旧副本，手动删除先确认，取消后原文件不变');
  const deleted = await run('settings-delete'); assertData(deleted);
  assert.deepEqual(deleted.settings, { confirmed: true, retainedMessage: false });
  assert.ok(!existsSync(backup), '确认后应删除所指的隔离旧副本');
  assert.ok(!JSON.parse(readFileSync(configPath)).backup, '删除成功后清除旧副本指针');
  const afterDeletion = await run('read'); assertData(afterDeletion);
  assertProjectContent(recovered.project, afterDeletion.project); assert.equal(afterDeletion.data, recovered.data);
  console.log('PASS 确认手动删除仅移除指定旧副本，重启后当前原系统与图片保持可用');
  // 由正式选择 IPC 安排迁移，真实重启复制；不是手工伪造清理清单。
  const migrationParent = path.join(root, 'migration-target'); mkdirSync(migrationParent);
  const migrate = await run('choose', migrationParent); assertData(migrate);
  assert.equal(migrate.selection.mode, 'migrate');
  const migrated = await run('read'); assertData(migrated);
  const migratedConfig = JSON.parse(readFileSync(configPath));
  assert.ok(migratedConfig.backup.cleanup.files.length > 0, '真实迁移须生成已校验文件清单');
  const unrelated = path.join(renamed, '独立备份.zip'); writeFileSync(unrelated, 'unrelated-backup');
  const extraFile = path.join(renamed, 'IndexedDB/file__0.indexeddb.leveldb/用户额外文件.zip'); writeFileSync(extraFile, 'extra-file');
  migratedConfig.backup.createdAt = Date.now() - 8 * 86400000; config(migratedConfig);
  const cleaned = await run('read'); assertData(cleaned);
  assert.ok(!JSON.parse(readFileSync(configPath)).backup, '七天后正式启动必须在读库成功后清理迁移旧文件');
  for (const file of migratedConfig.backup.cleanup.files) assert.ok(!existsSync(path.join(renamed, file.path)), `迁移清单文件未清理：${file.path}`);
  assert.equal(readFileSync(unrelated, 'utf8'), 'unrelated-backup');
  assert.equal(readFileSync(extraFile, 'utf8'), 'extra-file');
  assert.equal(cleaned.data, recovered.data);
  console.log('PASS 正式迁移、重启与七天后启动清理：只删清单旧文件，额外文件和新库照片保留');
  // 后续用例继续使用已迁移的健康库，不能重连到已释放旧文件的目录。
  const activeDirectory = migratedConfig.dataDir;
  const legacy = path.join(root, 'legacy-v3'); mkdirSync(legacy);
  const seededLegacy = await run('seed-legacy', legacy, legacy);
  assert.equal(seededLegacy.version, 3);
  config({ dataDir: legacy });
  const upgraded = await run('read'); assertData(upgraded);
  assert.equal(upgraded.events.length, 0, '健康旧库不得被完整性门禁误拦');
  assert.equal(upgraded.version, 6, '旧库应沿正式入口完成结构升级');
  assert.equal(upgraded.data, recovered.data);
  console.log('PASS 健康 v3 库通过门禁后沿正式入口升级至 v6，原系统与内联图片实际显示');
  if (backupFiles) {
    config({ dataDir: activeDirectory });
    const backupOut = path.join(root, 'backup-out'); mkdirSync(backupOut);
    const backedUp = await run('backup', backupOut); assertData(backedUp);
    backupDirectory = backedUp.backup.directory;
    assert.deepEqual(backedUp.backup.preferences, { version: 1, libraryId: 'integration-library', mode: 'auto', revision: 1 });
    assert.equal(backedUp.backupSourceGuard, true, '正式 IPC 必须拒绝来自其他页面的备份请求');
    assert.equal(backedUp.backupCloseCancellation, true, '真实关闭被取消后须通知渲染端恢复调度');
    const retained = ['generation-2', 'generation-3', 'library-generation-2', 'library-generation-3'];
    assert.equal(backedUp.backup.count, 4);
    assert.equal(backedUp.backup.projects, 2);
    assert.equal(backedUp.backup.libraries, 2);
    assert.deepEqual(backedUp.backup.generations.sort(), retained);
    assert.ok(!existsSync(path.join(backedUp.backup.directory, 'backup-integration-library-generation-1.zip')));
    assert.ok(!existsSync(path.join(backedUp.backup.directory, 'backup-integration-library-library-generation-1.zip')));
    console.log('PASS 正式 main/preload 独立备份：真实文档、图片及库级元数据写盘读回，各三代保留两代');
    console.log('PASS 其他真实页面加载相同 preload 后调用备份 IPC，主进程拒绝访问');
    const reopenedBackup = await run('backup-reopen', backupOut); assertData(reopenedBackup);
    assert.equal(reopenedBackup.backup.directory, backedUp.backup.directory);
    assert.deepEqual(reopenedBackup.backup.preferences, backedUp.backup.preferences);
    assert.deepEqual(reopenedBackup.backup.generations.sort(), retained);
    assert.equal(reopenedBackup.backup.count, 4);
    assert.equal(reopenedBackup.backup.projects, 2);
    assert.equal(reopenedBackup.backup.libraries, 2);
    console.log('PASS 客户端重启后沿固定配置重新读取独立目录及自动模式偏好，系统与元数据各两份，照片校验通过');
  }
  if (corruption) {
    const damaged = path.join(root, 'damaged');
    const control = path.join(root, 'unprotected-control');
    cpSync(activeDirectory, damaged, { recursive: true });
    const indexed = path.join(damaged, 'IndexedDB');
    const dbDir = path.join(indexed, readdirSync(indexed).find(name => name.endsWith('.indexeddb.leveldb')));
    const { manifestState } = require('../electron/storageIntegrity.cjs');
    const live = manifestState(path.join(dbDir, readFileSync(path.join(dbDir, 'CURRENT'), 'utf8').trim()));
    const number = [...live.tables.values()][0]?.number;
    assert.ok(number, '损坏对照必须选用 MANIFEST 在用的 SST');
    const stem = String(number).padStart(6, '0');
    const table = path.join(dbDir, existsSync(path.join(dbDir, stem + '.ldb')) ? stem + '.ldb' : stem + '.sst');
    const data = readFileSync(table); data[64] ^= 0x40; writeFileSync(table, data);
    cpSync(damaged, control, { recursive: true });
    const before = inventory(indexed);
    config({ dataDir: damaged });
    for (let i = 0; i < 2; i++) {
      const blocked = await run('cancel');
      assert.equal(blocked.windowCount, 0, '损坏库打开前不得创建工作台');
      assert.ok(blocked.events.some(event => /损坏|校验|完整性/.test([event.title, event.message, event.detail].join(' '))), '必须明确报告完整性门禁原因');
      assert.deepEqual(inventory(indexed), before, '原损坏库、MANIFEST、WAL 与图片文件必须逐字节不变');
    }
    console.log('PASS 正式 main 连续启动在打开库前拦截 SST 损坏，原库和 blob 完整保留');
    const fromBlocked = await run('read', activeDirectory); assertData(fromBlocked);
    assert.ok(fromBlocked.events.every(event => event.windowCount === 0));
    assert.equal(JSON.parse(readFileSync(configPath)).dataDir, activeDirectory);
    assert.deepEqual(inventory(indexed), before);
    console.log('PASS 门禁阻断后沿正式定位入口选择完好副本，原系统与图片可用，损坏目录不变');
    const single = await run('single-instance'); assertData(single);
    assert.equal(single.secondInstance.windowCount, 0);
    assert.equal(single.windowCount, 1);
    console.log('PASS 同一配置的第二实例退出，不同时打开数据库');
    const reactivated = await run('reopen-check'); assertData(reactivated);
    assert.equal(reactivated.integrityChecks, 2, 'activate 路径必须再次调用完整性检查');
    assert.ok(reactivated.events.some(event => event.message.includes('隔离测试：激活重建') && event.openWindows === 0));
    console.log('PASS 模拟窗口销毁后 activate 再过门禁，第二次检查失败时不重建窗口（接线测试）');
    if (backupRecovery) {
      const restoreTarget = path.join(root, 'restore-target'); mkdirSync(restoreTarget);
      config({ dataDir: damaged });
      const originalBefore = inventory(damaged);
      const restored = await run('backup-recovery', restoreTarget);
      assertData(restored);
      assert.equal(restored.project.meta.systemName, '独立备份第3代');
      assert.equal(restored.data, recovered.data, '恢复后重启必须实际解码且逐字节保留照片');
      assert.deepEqual(restored.recovery.pending, { from: damaged, to: restoreTarget });
      assert.equal(restored.recovery.noDatabaseBeforeSelection, true);
      assert.equal(restored.recovery.dedicatedWindow, true);
      assert.equal(restored.recovery.backupsBlocked, true);
      assert.equal(restored.location.current, restoreTarget);
      const pointer = JSON.parse(readFileSync(configPath));
      assert.equal(pointer.dataDir, restoreTarget);
      assert.equal(pointer.backupRecovery.pending, false);
      assert.deepEqual(inventory(damaged), originalBefore, '真实恢复及重启不能改变原损坏目录的任何文件');
      console.log('PASS 真实损坏门禁 → 正式选择全新目录 → 专用恢复页面选择磁盘 ZIP → 确认恢复 → 正式重启并显示照片；原损坏目录清单及所有字节不变');
    }
    config({ dataDir: control });
    const unprotected = await run('unprotected-control');
    assert.equal(unprotected.project, null);
    assert.deepEqual(unprotected.summaries, []);
    const remaining = inventory(path.join(control, 'IndexedDB')).map(item => item[0]);
    assert.ok(before.some(item => item[0].includes('.blob/')), '必须有实际磁盘外置图片');
    assert.ok(before.filter(item => item[0].includes('.blob/')).every(item => !remaining.includes(item[0])), '对照组必须复现原外置文件被删除');
    assert.deepEqual(inventory(indexed), before, '对照组不得影响受保护的原目录');
    console.log('PASS 同一夹具禁用门禁后原生重建空库并删除外置文件，受保护目录仍不变');
  }
  writeFileSync(path.join(output, backupRecovery ? 'backup-recovery-report.json' : corruption ? 'corruption-report.json' : backupFiles ? 'backup-report.json' : 'report.json'), JSON.stringify(reports, null, 2));
} finally { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
