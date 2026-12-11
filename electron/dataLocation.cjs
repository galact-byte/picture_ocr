// 桌面版数据目录迁移：指针 / 数据本体分离。
// C 盘（%APPDATA%\<应用名>）只保留几 KB 指针 data-location.json，
// 真正占地方的 IndexedDB / Local Storage 落在用户自选目录。
//
// 关键：实际的目录复制在“下次启动、Electron 尚未打开任何 store 之前”进行，
// 而不是在应用运行中复制——因为运行期 IndexedDB(leveldb) 的 LOCK/.ldb 文件在
// Windows 上处于占用状态，复制会失败或得到不一致快照。运行中的“更改目录/恢复默认”
// 只写一个 migration 标记并重启，重启早期再完成复制。
const { app, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CONFIG_FILE = 'data-location.json';
const DATA_SUBDIR = '证据采集数据';
// 改名前迁移到自定义位置的数据仍在旧子目录名下，备份清理必须仍能识别。
const LEGACY_DATA_SUBDIRS = ['测评证据采集数据'];
// 复制时跳过的无关/易锁定缓存目录，以及指针本体（指针只应存在于默认位置）。
const COPY_SKIP = new Set(['GPUCache', 'Code Cache', 'DawnCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'logs', CONFIG_FILE]);

let defaultUserData = null; // 默认 userData（%APPDATA%\<应用名>），启动早期捕获，后续不变
let startupWarning = null;
let recoveryRequired = false;
let migrationReadConfirmed = false;
const CLEANUP_DELAY_MS = 7 * 24 * 60 * 60 * 1000;
const MANAGED_ROOTS = ['IndexedDB/file__0.indexeddb.leveldb', 'IndexedDB/file__0.indexeddb.blob', 'Local Storage/leveldb'];

function assertNoLinks(file) {
  let cursor = path.resolve(file);
  while (true) {
    try {
      if (fs.lstatSync(cursor).isSymbolicLink()) throw new Error('迁移清理路径及祖先不能是符号链接或目录联接。');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
}

function managedFile(relative) {
  if (typeof relative !== 'string' || relative.includes('\\') || relative.split('/').some(part => !part || part === '.' || part === '..')) return false;
  for (const root of MANAGED_ROOTS) {
    if (!relative.startsWith(`${root}/`)) continue;
    const name = relative.slice(root.length + 1);
    return root.endsWith('.blob') ? /^[0-9a-f]+\/[0-9a-f]+\/[0-9a-f]+$/.test(name)
      : /^(CURRENT|LOCK|LOG(?:\.old)?|MANIFEST-\d+|\d+\.(?:ldb|sst|log|dbtmp))$/.test(name);
  }
  return false;
}

function digestFile(file) {
  assertNoLinks(file);
  const fd = fs.openSync(file, 'r');
  try {
    if (!fs.fstatSync(fd).isFile()) throw new Error('迁移清单只能包含普通文件。');
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(256 * 1024);
    let count;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count));
    return hash.digest('hex');
  } finally { fs.closeSync(fd); }
}

function migrationFiles(source) {
  const files = [];
  const visit = relative => {
    const absolute = path.join(source, relative);
    assertNoLinks(absolute);
    const stat = fs.lstatSync(absolute);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(absolute)) visit(`${relative}/${name}`);
    } else if (managedFile(relative)) files.push({ path: relative, sha256: digestFile(absolute) });
  };
  for (const root of MANAGED_ROOTS) if (fs.existsSync(path.join(source, root))) visit(root);
  return files;
}

function samePath(a, b) {
  if (!a || !b) return false;
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

function setDataPath(dir) {
  app.setPath('userData', dir);
  // ready 后重新定位时，Chromium 的 sessionData 默认值可能已取过旧路径。
  app.setPath('sessionData', dir);
}

function configPath() {
  // 指针永远放默认 userData 下，不随数据目录迁移而移动。
  return path.join(defaultUserData || app.getPath('userData'), CONFIG_FILE);
}

function readConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('配置必须为对象。');
    if (cfg.dataDir !== undefined && (typeof cfg.dataDir !== 'string' || !path.isAbsolute(cfg.dataDir))) throw new Error('数据目录路径无效。');
    if (cfg.migration && (typeof cfg.migration.from !== 'string' || !path.isAbsolute(cfg.migration.from)
      || typeof cfg.migration.to !== 'string' || !path.isAbsolute(cfg.migration.to)
      || ![undefined, 'migrate', 'connect'].includes(cfg.migration.mode))) throw new Error('待处理的数据目录操作无效。');
    if (cfg.backupRecovery && (typeof cfg.backupRecovery.from !== 'string' || !path.isAbsolute(cfg.backupRecovery.from)
      || typeof cfg.backupRecovery.to !== 'string' || !path.isAbsolute(cfg.backupRecovery.to)
      || typeof cfg.backupRecovery.pending !== 'boolean'
      || samePath(cfg.backupRecovery.from, cfg.backupRecovery.to)
      || (cfg.backupRecovery.pending && (cfg.migration || !samePath(cfg.dataDir, cfg.backupRecovery.to))))) throw new Error('备份恢复状态无效。');
    return cfg;
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw new Error(`无法读取数据目录配置：${err.message}`);
  }
}

function writeConfig(cfg) {
  const target = configPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(temporary, target);
}

function isDirWritable(dir) {
  try {
    if (!fs.statSync(dir).isDirectory()) return false;
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

// 目录名不代表归属；只认可实际包含 IndexedDB 的数据目录。
function isDataDirectory(dir) {
  try {
    const databaseDir = path.join(dir, 'IndexedDB');
    return fs.statSync(databaseDir).isDirectory() && fs.readdirSync(databaseDir).length > 0;
  } catch {
    return false;
  }
}

function containsPath(parent, child) {
  const relative = path.relative(path.resolve(parent).toLowerCase(), path.resolve(child).toLowerCase());
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function validateMigration(src, dst) {
  if (containsPath(src, dst) || containsPath(dst, src)) throw new Error('源目录和目标目录不能相同或互相包含。');
  if (!isDirWritable(src) || !isDataDirectory(src)) throw new Error('原数据目录不存在或不可读，请重新定位原数据目录。');
  if (fs.existsSync(dst)) {
    if (!isDirWritable(dst)) throw new Error('目标目录不可写。');
    const occupied = fs.readdirSync(dst).filter((name) => !COPY_SKIP.has(name));
    if (occupied.length > 0) throw new Error('目标目录已有文件，不能合并或覆盖数据库。若要读取已有数据，请直接选择包含 IndexedDB 的数据目录。');
  }
}

// 复制目录内容：跳过缓存/指针；复制而非移动，从不删除源。
function copyDir(src, dst) {
  validateMigration(src, dst);
  assertNoLinks(src);
  assertNoLinks(path.dirname(dst));
  const files = migrationFiles(src);
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (COPY_SKIP.has(entry.name)) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      fs.cpSync(from, to, { recursive: true });
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
  for (const file of files) {
    if (digestFile(path.join(src, file.path)) !== file.sha256 || digestFile(path.join(dst, file.path)) !== file.sha256) throw new Error('迁移文件复制校验失败，保留原目录。');
  }
  return files;
}

// 删除一份备份。defaultRoot 备份保留指针文件；自定义备份整目录删除。
// 安全护栏：绝不删除当前正在使用的 userData。
function deleteBackupDir(backup) {
  if (!backup || typeof backup.dir !== 'string' || !path.isAbsolute(backup.dir)) throw new Error('旧副本路径无效。');
  if (containsPath(backup.dir, app.getPath('userData'))) throw new Error('不能删除当前数据目录或其祖先目录。');
  if (backup.isDefaultRoot && !samePath(backup.dir, defaultUserData)) throw new Error('旧默认副本路径不匹配。');
  if (!backup.isDefaultRoot && ![DATA_SUBDIR, ...LEGACY_DATA_SUBDIRS].includes(path.basename(backup.dir))) throw new Error('不能删除非工具管理的旧副本目录。');
  if (!fs.existsSync(backup.dir)) return;
  if (fs.lstatSync(backup.dir).isSymbolicLink()) throw new Error('旧副本目录不能是符号链接或目录联接。');
  const physicalBackup = fs.realpathSync(backup.dir);
  const physicalCurrent = fs.realpathSync(app.getPath('userData'));
  if (containsPath(physicalBackup, physicalCurrent)) throw new Error('不能删除当前数据目录或其物理祖先目录。');
  if (backup.isDefaultRoot) {
    for (const name of fs.readdirSync(backup.dir)) {
      if (name === CONFIG_FILE) continue;
      fs.rmSync(path.join(backup.dir, name), { recursive: true, force: true });
    }
  } else {
    fs.rmSync(backup.dir, { recursive: true, force: true });
  }
}

// 启动早期调用（app ready 之前）：处理待迁移标记 + 应用指针。
function init() {
  try {
    defaultUserData = app.getPath('userData');
    let cfg = readConfig();

    if (cfg.backupRecovery?.pending) validateRecoveryTarget(cfg.backupRecovery.to, [cfg.backupRecovery.from, defaultUserData, cfg.backup?.dir]);

    // 1) 处理上一次运行遗留的迁移标记：此刻 store 尚未打开，复制安全。
    if (cfg.migration && cfg.migration.from && cfg.migration.to) {
      const { from, to, mode } = cfg.migration;
      const next = { ...cfg };
      try {
        if (cfg.migration.mode === 'connect') {
          if (!isDirWritable(to) || !isDataDirectory(to)) throw new Error('所选原数据目录不存在或不可用。');
          // 重新连接不搬运任何数据库文件，也不自动清理历史备份。
          if (cfg.backup) next.backup = { ...cfg.backup, preserve: true };
        } else {
          const files = copyDir(from, to);
          next.backup = { dir: from, createdAt: Date.now(), isDefaultRoot: samePath(from, defaultUserData),
            preserve: files.length === 0, cleanup: { version: 1, to, files } };
        }
        if (samePath(to, defaultUserData)) delete next.dataDir;
        else next.dataDir = to;
        delete next.migration;
        writeConfig(next);
        cfg = next;
      } catch (err) {
        startupWarning = `数据目录操作失败：${err && err.message ? err.message : err}`;
        // 直连失败或原目录已消失时不能回落到默认空库。
        if (mode === 'connect' || !isDataDirectory(from)) recoveryRequired = true;
        delete cfg.migration;
        try { writeConfig(cfg); } catch {}
      }
    }

    // 2) 应用指针
    if (cfg.dataDir !== undefined) {
      if (typeof cfg.dataDir === 'string' && isDirWritable(cfg.dataDir) && (isDataDirectory(cfg.dataDir) || (cfg.backupRecovery?.pending && samePath(cfg.backupRecovery.to, cfg.dataDir)))) {
        setDataPath(cfg.dataDir);
      } else {
        recoveryRequired = true;
        startupWarning = `原数据目录不存在或不可用，可能已被重命名、移动或磁盘未连接：${cfg.dataDir}`;
      }
    }
  } catch (err) {
    recoveryRequired = true;
    startupWarning = `数据目录配置读取失败：${err && err.message ? err.message : err}`;
  }
}

function needsLocationRecovery() {
  return recoveryRequired;
}

// 必须在 app ready 后、创建任何工作台窗口前调用，避免 Chromium 先打开默认空库。
async function recoverMissingLocation(integrityError) {
  if (integrityError) {
    recoveryRequired = true;
    startupWarning = `数据目录完整性检查未通过：${integrityError}`;
  }
  if (!recoveryRequired) return true;
  const confirmation = await dialog.showMessageBox({
    type: 'warning',
    title: integrityError ? '已阻止打开异常数据库' : '请重新定位原数据目录',
    message: startupWarning,
    detail: integrityError
      ? '原数据库尚未打开，原文件保持不变。请退出并保留原目录，或选择另一份现存完好数据目录本身（内含 IndexedDB）；所选目录也将先接受检查，不会自动新建空库。'
      : '请选择重命名或移动后的原数据目录本身（内含 IndexedDB）。取消将退出客户端，不会新建空数据库。',
    buttons: [integrityError ? '选择完好数据目录' : '选择原数据目录', '退出', '从备份恢复到新目录'],
    defaultId: 0,
    cancelId: 1,
  });
  if (confirmation.response === 2) return prepareBackupRecovery();
  if (confirmation.response !== 0) return false;
  const result = await dialog.showOpenDialog({
    title: '选择原数据目录（包含 IndexedDB）',
    properties: ['openDirectory'],
  });
  if (result.canceled || !result.filePaths?.[0]) return false;
  const chosen = result.filePaths[0];
  if (!isDirWritable(chosen) || !isDataDirectory(chosen)) {
    await dialog.showMessageBox({ type: 'error', title: '无法连接数据目录', message: '所选目录未包含 IndexedDB 数据或不可访问，请选择原数据目录本身。' });
    return false;
  }
  let cfg;
  try { cfg = readConfig(); } catch { cfg = {}; }
  cfg.dataDir = chosen;
  if (samePath(chosen, defaultUserData)) delete cfg.dataDir;
  delete cfg.migration;
  if (cfg.backupRecovery) cfg.backupRecovery.pending = false;
  if (cfg.backup) cfg.backup.preserve = true;
  writeConfig(cfg);
  setDataPath(chosen);
  recoveryRequired = false;
  startupWarning = '已重新连接原数据目录。';
  return true;
}

function physicalPath(dir) {
  try { return fs.realpathSync(dir); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = path.dirname(dir);
    if (parent === dir) throw error;
    return path.join(physicalPath(parent), path.basename(dir));
  }
}
function validateRecoveryTarget(target, protectedDirs) {
  if (!isDirWritable(target)) throw new Error('恢复目标不存在或不可读写。');
  let cursor = path.resolve(target);
  while (true) {
    if (fs.lstatSync(cursor).isSymbolicLink()) throw new Error('恢复目标及祖先不能是目录联接或符号链接。');
    const parent = path.dirname(cursor); if (parent === cursor) break; cursor = parent;
  }
  const physicalTarget = fs.realpathSync(target);
  for (const protectedDir of protectedDirs.filter(Boolean)) {
    const physical = physicalPath(path.resolve(protectedDir));
    if (containsPath(physical, physicalTarget) || containsPath(physicalTarget, physical)) throw new Error('恢复目录不能与现有数据、迁移目录或旧副本互相包含。');
  }
}
async function prepareBackupRecovery() {
  const result = await dialog.showOpenDialog({ title: '选择全新空目录接收备份（不会复制损坏数据库）', properties: ['openDirectory', 'createDirectory'] });
  if (result.canceled || !result.filePaths?.[0]) return false;
  const target = result.filePaths[0];
  validateRecoveryTarget(target, getProtectedDirectories());
  if (fs.readdirSync(target).length !== 0) throw new Error('恢复目标必须是可写的全新空目录，不能覆盖已有文件。');
  const cfg = readConfig();
  cfg.backupRecovery = { from: cfg.backupRecovery?.from || cfg.dataDir || app.getPath('userData'), to: target, pending: true };
  cfg.dataDir = target;
  delete cfg.migration;
  if (cfg.backup) cfg.backup.preserve = true;
  writeConfig(cfg);
  setDataPath(target);
  recoveryRequired = false;
  return true;
}
function getBackupRecovery() {
  const cfg = readConfig();
  const recovery = cfg.backupRecovery;
  if (!recovery?.pending) return null;
  if (!samePath(recovery.to, app.getPath('userData'))) throw new Error('当前目录与待恢复目录不一致。');
  validateRecoveryTarget(recovery.to, [recovery.from, defaultUserData, cfg.backup?.dir]);
  return { from: recovery.from, to: recovery.to };
}
function completeBackupRecovery() {
  const cfg = readConfig();
  if (!cfg.backupRecovery?.pending || !samePath(cfg.backupRecovery.to, app.getPath('userData')) || !isDataDirectory(cfg.backupRecovery.to)) throw new Error('恢复目标尚无已提交数据库，不能进入工作台。');
  getBackupRecovery();
  cfg.backupRecovery.pending = false;
  writeConfig(cfg);
}

function backupInfo(cfg) {
  if (!cfg.backup || !cfg.backup.dir) return undefined;
  return { dir: cfg.backup.dir, createdAt: cfg.backup.createdAt || 0,
    preserve: cfg.backup.preserve !== false || !cfg.backup.cleanup,
    cleanupError: cfg.backup.cleanupError };
}

function getLocationInfo() {
  const current = app.getPath('userData');
  const cfg = readConfig();
  return {
    current,
    isDefault: samePath(current, defaultUserData),
    defaultDir: defaultUserData,
    startupWarning: startupWarning || undefined,
    backup: backupInfo(cfg),
  };
}

// 独立备份不能放进当前库、旧副本或尚未执行的迁移目录。
function getProtectedDirectories() {
  const cfg = readConfig();
  return [app.getPath('userData'), defaultUserData, cfg.dataDir, cfg.backup?.dir, cfg.migration?.from, cfg.migration?.to, cfg.backupRecovery?.from, cfg.backupRecovery?.to]
    .filter(dir => typeof dir === 'string' && dir.length > 0);
}

// 运行中：弹目录选择框，写迁移标记（复制留待重启后进行）。
async function chooseLocation(browserWindow) {
  const result = await dialog.showOpenDialog(browserWindow, {
    title: '选择数据存储位置',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (result.canceled || !result.filePaths || !result.filePaths[0]) return { changed: false };
  const chosen = result.filePaths[0];
  const mode = isDataDirectory(chosen) ? 'connect' : 'migrate';
  const target = mode === 'connect' ? chosen : path.join(chosen, DATA_SUBDIR);
  const current = app.getPath('userData');
  if (samePath(target, current)) return { changed: false, reason: '所选目录与当前位置相同。' };
  try {
    if (mode === 'connect') {
      if (!isDirWritable(target)) throw new Error('原数据目录不可访问。');
    } else {
      validateMigration(current, target);
    }
  } catch (err) {
    return { changed: false, error: err.message };
  }

  const cfg = readConfig();
  cfg.migration = { mode, from: current, to: target, createdAt: Date.now() };
  writeConfig(cfg);
  return { changed: true, dataDir: target, needRestart: true, mode };
}

// 运行中：恢复默认位置，写迁移标记（复制留待重启后进行）。
function resetLocation() {
  const current = app.getPath('userData');
  if (samePath(current, defaultUserData)) return { changed: false, reason: '当前已是默认位置。' };
  try { validateMigration(current, defaultUserData); }
  catch (err) { return { changed: false, error: err.message }; }
  const cfg = readConfig();
  cfg.migration = { from: current, to: defaultUserData, createdAt: Date.now() };
  writeConfig(cfg);
  return { changed: true, needRestart: true };
}

function deleteBackup() {
  const cfg = readConfig();
  if (!cfg.backup) return { deleted: false };
  try {
    deleteBackupDir(cfg.backup);
    delete cfg.backup;
    writeConfig(cfg);
    return { deleted: true };
  } catch (err) {
    return { deleted: false, error: err && err.message ? err.message : String(err) };
  }
}

// 每次启动均须等正式页面成功读取新库；历史副本没有文件清单，不能推测归属。
function confirmMigrationRead() {
  migrationReadConfirmed = true;
  return cleanupExpiredBackup();
}

function cleanupExpiredBackup() {
  const cfg = readConfig();
  const backup = cfg.backup;
  if (!migrationReadConfirmed || !backup || backup.preserve !== false || cfg.migration || cfg.backupRecovery?.pending
    || !Number.isFinite(backup.createdAt) || Date.now() - backup.createdAt < CLEANUP_DELAY_MS) return { cleaned: false };
  const cleanup = backup.cleanup;
  if (!cleanup || cleanup.version !== 1 || !Array.isArray(cleanup.files) || cleanup.files.length === 0) return { cleaned: false };
  try {
    if (!samePath(cleanup.to, app.getPath('userData')) || !isDataDirectory(cleanup.to)) throw new Error('当前库不是此次迁移目标，已停止旧文件清理。');
    if (typeof backup.dir !== 'string' || !path.isAbsolute(backup.dir) || containsPath(backup.dir, cleanup.to)) throw new Error('不能清理当前数据目录或其祖先。');
    assertNoLinks(backup.dir);
    assertNoLinks(cleanup.to);
    if (containsPath(fs.realpathSync(backup.dir), fs.realpathSync(cleanup.to))) throw new Error('不能清理当前数据目录的物理祖先。');
    const paths = new Set();
    for (const file of cleanup.files) {
      if (!file || !managedFile(file.path) || !/^[0-9a-f]{64}$/.test(file.sha256) || paths.has(file.path)) throw new Error('迁移清理清单无效。');
      paths.add(file.path);
      const absolute = path.join(backup.dir, file.path);
      // 前次删除中断时允许文件已经不存在，但不能忽略失效的链接祖先。
      assertNoLinks(path.dirname(absolute));
      if (fs.existsSync(absolute) && digestFile(absolute) !== file.sha256) throw new Error(`旧文件已变化，未继续清理：${file.path}`);
    }
    for (const file of cleanup.files) {
      const absolute = path.join(backup.dir, file.path);
      assertNoLinks(path.dirname(absolute));
      if (!fs.existsSync(absolute)) continue;
      if (digestFile(absolute) !== file.sha256) throw new Error(`旧文件已变化，未继续清理：${file.path}`);
      fs.unlinkSync(absolute);
    }
    delete cfg.backup;
    writeConfig(cfg);
    return { cleaned: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    backup.cleanupError = message;
    try { writeConfig(cfg); } catch { /* 删除失败时不抹掉原登记，后续启动可重试。 */ }
    return { cleaned: false, error: message };
  }
}

module.exports = {
  getBackupRecovery,
  completeBackupRecovery,
  DATA_SUBDIR,
  init,
  needsLocationRecovery,
  recoverMissingLocation,
  getLocationInfo,
  getProtectedDirectories,
  chooseLocation,
  resetLocation,
  deleteBackup,
  cleanupExpiredBackup,
  confirmMigrationRead,
};
