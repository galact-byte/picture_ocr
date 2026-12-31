const { app, BrowserWindow, dialog, ipcMain, Menu, net } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { createLanCollectorServer } = require('./lanServer.cjs');
const dataLocation = require('./dataLocation.cjs');
const { checkIndexedDBIntegrity } = require('./storageIntegrity.cjs');
const { createArchiveFiles } = require('./archiveFiles.cjs');
const { createBackupFiles } = require('./backupFiles.cjs');
const { createUpdater, createElectronTransport, assertInstallGate } = require('./updater.cjs');
const { prepareInstaller } = require('./updateInstaller.cjs');
const crypto = require('node:crypto');

// 文件检查期间及之后只允许一个客户端持有此配置，避免另一个进程同时打开库。
const ownsInstance = app.requestSingleInstanceLock();
if (!ownsInstance) app.quit();
// 必须在 app ready、任何 store 打开之前应用数据目录指针。
if (ownsInstance) dataLocation.init();

const indexPath = path.resolve(__dirname, '..', 'dist', 'index.html');
let mainWindow = null;
let openingWindow = false;
app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});
let lanSession = null;
const pendingImageSaves = new Map();

// 渲染进程上报的未完成 IndexedDB 写入数。大项目写一次要数十秒，窗口销毁会中止未提交事务，
// 刚拍的照片就静默丢失，所以关窗前必须拦一道（同时留“仍然退出”逃生阀，不能把人锁在里面）。
let pendingWriteCount = 0;
let allowClose = false;
let closeRequested = false;
let backupExitState = { busy: false, dirty: false };
let backupCloseApproved = false;
let updateInstalling = false;
let updateCloseAuthorized = false;
let updateHelper = null;
let updateProbe = null;
let lanStartCount = 0;
const updateDirectory = path.join(app.getPath('appData'), 'picture-ocr-updates');
const portableTarget = process.env.PORTABLE_EXECUTABLE_FILE;
const updater = createUpdater({
  version: app.getVersion(), directory: updateDirectory,
  supported: process.platform === 'win32' && process.arch === 'x64' && app.isPackaged && !!portableTarget && path.isAbsolute(portableTarget) && path.resolve(portableTarget) !== path.resolve(process.execPath),
  transport: createElectronTransport(net),
  onState: state => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('updates:state', state); },
});

function guardUpdateSender(event) {
  if (!isExpectedRenderer(event.sender) || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('只有主工作台顶层页面可操作更新。');
}
function isHome() {
  try { return ['', '#', '#/'].includes(new URL(mainWindow.webContents.getURL()).hash); } catch { return false; }
}
function probeUpdateReadiness() {
  if (updateProbe) return Promise.reject(new Error('正在确认更新安全状态。'));
  return new Promise((resolve, reject) => {
    const nonce = crypto.randomUUID();
    const timer = setTimeout(() => { updateProbe = null; reject(new Error('工作台未能确认保存状态，请稍后重试。')); }, 3000);
    updateProbe = { nonce, finish: ready => { clearTimeout(timer); updateProbe = null; resolve(ready); } };
    mainWindow.webContents.send('updates:probe', nonce);
  });
}
function checkUpdateGate(ready) {
  if (!updateInstalling) throw new Error('安装已取消，请重试。');
  assertInstallGate({ home: isHome(), ready, pendingWrites: pendingWriteCount, pendingImages: pendingImageSaves.size, lanActive: !!lanSession || lanStartCount > 0, shuttingDown: closeRequested });
}
async function cancelUpdateInstall(message) {
  const helper = updateHelper;
  updateHelper = null;
  if (helper) await helper.cancel().catch(() => {});
  updateInstalling = false;
  updateCloseAuthorized = false;
  updater.installFailed(message);
}

function isExpectedRenderer(sender) {
  if (sender !== mainWindow?.webContents) return false;
  try {
    return path.resolve(fileURLToPath(sender.getURL())) === indexPath;
  } catch {
    return false;
  }
}

function isAllowedNavigation(url) {
  try {
    return path.resolve(fileURLToPath(url)) === indexPath;
  } catch {
    return false;
  }
}

function rejectPendingImageSaves(message) {
  for (const pending of pendingImageSaves.values()) {
    pending.reject(new Error(message));
  }
  pendingImageSaves.clear();
}

function requestImageSave(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return Promise.reject(new Error('桌面工作台已关闭，无法保存图片。'));
  const { requestId, sessionId, attempt } = payload;
  const key = `${sessionId}:${requestId}:${attempt}`;
  return new Promise((resolve, reject) => {
    pendingImageSaves.set(key, { resolve, reject });
    mainWindow.webContents.send('lan:image', payload);
  });
}

function isPrivateIPv4(value) {
  const parts = value.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 10
    || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31)
    || (parts[0] === 192 && parts[1] === 168);
}

function getLanIPv4Addresses() {
  const virtualAdapterPattern = /vmware|virtualbox|hyper-v|vethernet|docker|wsl|loopback|npcap|tunnel/i;
  const addresses = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const address of entries || []) {
      if (address.family === 'IPv4' && !address.internal && isPrivateIPv4(address.address)) addresses.push({ name, address: address.address });
    }
  }
  return addresses.sort((left, right) => {
    const leftIsVirtual = virtualAdapterPattern.test(left.name);
    const rightIsVirtual = virtualAdapterPattern.test(right.name);
    if (leftIsVirtual !== rightIsVirtual) return leftIsVirtual ? 1 : -1;
    return left.name.localeCompare(right.name, 'zh-CN');
  });
}

function getLanStatus() {
  if (!lanSession) return { running: false, url: null, addresses: getLanIPv4Addresses() };
  return { running: true, url: lanSession.url, addresses: getLanIPv4Addresses() };
}

// 单个系统结构校验：无效或无可用分类/资产时返回 null（由上层过滤），避免一个空系统阻断整组会话。
function normalizeSystem(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.categories) || !Array.isArray(value.assets)) return null;
  if (typeof value.projectId !== 'string' || value.projectId.length === 0 || value.projectId.length > 200) return null;
  const categories = value.categories
    .filter((category) => category && typeof category.id === 'string' && typeof category.name === 'string')
    .map((category) => ({ id: category.id, name: category.name.slice(0, 200) }));
  const categoryIds = new Set(categories.map((category) => category.id));
  const assets = value.assets
    .filter((asset) => asset && typeof asset.id === 'string' && typeof asset.name === 'string' && categoryIds.has(asset.categoryId) && Array.isArray(asset.items))
    .map((asset) => ({
      id: asset.id,
      name: asset.name.slice(0, 200),
      categoryId: asset.categoryId,
      items: asset.items
        .filter((item) => item && typeof item.id === 'string' && typeof item.label === 'string' && typeof item.required === 'boolean' && Number.isInteger(item.imageCount))
        .map((item) => ({ id: item.id, label: item.label.slice(0, 300), required: item.required, imageCount: Math.max(0, item.imageCount) })),
    }));
  if (categories.length === 0 || assets.length === 0) return null;
  return { projectId: value.projectId, title: typeof value.title === 'string' ? value.title.slice(0, 200) : '未命名采集系统', categories, assets };
}

// 项目组级快照：携带组内全部可用系统，去重系统标识。
function normalizeSnapshot(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.systems)) throw new Error('采集快照无效。');
  const systems = [];
  const seenIds = new Set();
  for (const rawSystem of value.systems) {
    const system = normalizeSystem(rawSystem);
    if (!system || seenIds.has(system.projectId)) continue;
    seenIds.add(system.projectId);
    systems.push(system);
  }
  if (systems.length === 0) throw new Error('采集快照缺少可用系统。');
  const groupId = typeof value.groupId === 'string' && value.groupId.length > 0 && value.groupId.length <= 200 ? value.groupId : null;
  const groupTitle = typeof value.groupTitle === 'string' && value.groupTitle.trim() ? value.groupTitle.slice(0, 200) : '未命名项目组';
  return { groupId, groupTitle, systems };
}

async function stopLanSession() {
  rejectPendingImageSaves('局域网采集会话已停止。');
  if (!lanSession) return getLanStatus();
  const session = lanSession;
  lanSession = null;
  clearTimeout(session.expiryTimer);
  await session.server.close();
  return getLanStatus();
}

function resolveWindowIconPath() {
  const localPath = path.join(__dirname, 'icon.ico');
  const unpackedPath = localPath.replace('app.asar', 'app.asar.unpacked');
  if (fs.existsSync(unpackedPath)) return unpackedPath;
  if (fs.existsSync(localPath)) return localPath;
  return undefined;
}

function createWindow(recovery = false) {
  const windowIconPath = resolveWindowIconPath();
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1024,
    minHeight: 720,
    title: '证据采集工具',
    backgroundColor: '#f8fafc',
    ...(windowIconPath ? { icon: windowIconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  win.removeMenu();
  win.webContents.on('context-menu', (_event, params) => {
    if (params.mediaType !== 'image' || !params.hasImageContents) return;
    Menu.buildFromTemplate([{
      label: '复制图片',
      click: () => {
        if (!win.isDestroyed()) win.webContents.copyImageAt(params.x, params.y);
      },
    }]).popup({ window: win });
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url)) event.preventDefault();
  });
  win.webContents.on('render-process-gone', () => { void stopLanSession(); });
  win.webContents.on('will-prevent-unload', () => {
    backupCloseApproved = false;
    win.webContents.send('backup:close-cancelled');
    if (updateInstalling) void cancelUpdateInstall('关窗被取消，原程序保持运行，可重新安装更新。');
  });

  win.on('close', (event) => {
    if (updateInstalling) {
      if (!updateCloseAuthorized) { event.preventDefault(); return; }
      if (!updateHelper || pendingWriteCount !== 0 || pendingImageSaves.size !== 0 || lanSession || lanStartCount > 0) {
        event.preventDefault();
        void cancelUpdateInstall('保存状态发生变化，已取消安装。请保存完成后重试。');
      }
      return;
    }
    if (!backupCloseApproved && (backupExitState.busy || backupExitState.dirty)) {
      event.preventDefault();
      win.webContents.send('backup:confirm-close');
      return;
    }
    if (allowClose || pendingWriteCount === 0) return;
    event.preventDefault();
    if (closeRequested) return; // 已在等待中，不重复弹框
    closeRequested = true;
    dialog
      .showMessageBox(win, {
        type: 'warning',
        buttons: ['等保存完成后退出', '取消关闭', '仍然退出'],
        defaultId: 0,
        cancelId: 1,
        title: '正在保存',
        message: '正在保存刚刚的修改，请勿关闭窗口。',
        detail: '现在退出会丢失尚未写入的照片。选“等保存完成后退出”会在写完后自动关闭。',
      })
      .then((result) => {
        if (result.response === 2) {
          allowClose = true;
          win.close();
          return;
        }
        if (result.response === 1) {
          closeRequested = false;
          return;
        }
        if (pendingWriteCount === 0) {
          allowClose = true;
          win.close();
        }
      })
      .catch(() => {
        closeRequested = false;
      });
  });

  win.loadFile(indexPath, recovery ? { hash: '/storage-recovery' } : undefined);
  win.on('closed', () => {
    rejectPendingImageSaves('桌面工作台已关闭。');
    if (mainWindow === win) mainWindow = null;
  });
  return win;
}

let readingAssetImage = false;
ipcMain.handle('assets:ocr', async (event, bytes) => {
  if (!isExpectedRenderer(event.sender) || event.senderFrame !== mainWindow.webContents.mainFrame || readingAssetImage ||
      !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 10 * 1024 * 1024) throw new Error('无法识别清单图片。');
  const script = fs.readFileSync(path.join(path.dirname(indexPath), 'asset-ocr.ps1'), 'utf8');
  readingAssetImage = true;
  try {
    return await new Promise((resolve, reject) => {
      const fail = () => reject(new Error('本机图片识别失败。'));
      const child = require('node:child_process').execFile('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64'),
      ], { windowsHide: true, timeout: 30000, maxBuffer: 4194304 }, (error, output) => error ? fail() : resolve(output.trim()));
      child.stdin.on('error', fail);
      child.stdin.end(Buffer.from(bytes).toString('base64') + '\n');
    });
  } finally { readingAssetImage = false; }
});

ipcMain.handle('lan:get-status', (event) => {
  if (!isExpectedRenderer(event.sender)) throw new Error('只有主工作台可查询局域网采集状态。');
  return getLanStatus();
});
ipcMain.handle('lan:stop-session', async (event) => {
  if (!isExpectedRenderer(event.sender)) throw new Error('只有主工作台可停止局域网采集会话。');
  return stopLanSession();
});
ipcMain.handle('lan:update-session', (event, snapshot) => {
  if (!isExpectedRenderer(event.sender)) throw new Error('只有主工作台可更新局域网采集会话。');
  if (!lanSession) throw new Error('采集会话已结束。');
  const normalizedSnapshot = normalizeSnapshot(snapshot);
  lanSession.server.updateSnapshot(normalizedSnapshot);
  return getLanStatus();
});
ipcMain.on('lan:image-saved', (event, requestId, outcome) => {
  if (!isExpectedRenderer(event.sender) || typeof requestId !== 'string') return;
  const key = `${outcome?.sessionId}:${requestId}:${outcome?.attempt}`;
  const pending = pendingImageSaves.get(key);
  if (!pending) return;
  pendingImageSaves.delete(key);
  if (outcome?.success) pending.resolve();
  else pending.reject(new Error(typeof outcome?.message === 'string' ? outcome.message : '电脑端未能保存图片。'));
});
ipcMain.handle('lan:start-session', async (event, snapshot, selectedAddress) => {
  if (!isExpectedRenderer(event.sender)) throw new Error('只有主工作台可启动局域网采集会话。');
  if (updateInstalling) throw new Error('正在准备更新，暂不能启动采集。');
  const addresses = getLanIPv4Addresses();
  if (addresses.length === 0) throw new Error('未检测到可用的局域网 IPv4 地址。请连接同一 Wi-Fi 或启用电脑连接的手机热点后重试。');
  const ip = typeof selectedAddress === 'string' && addresses.some((entry) => entry.address === selectedAddress)
    ? selectedAddress
    : addresses[0].address;
  const normalizedSnapshot = normalizeSnapshot(snapshot);

  lanStartCount += 1;
  try {
    await stopLanSession();
    const server = await createLanCollectorServer({
      staticDir: path.join(__dirname, '..', 'dist'),
      snapshot: normalizedSnapshot,
      host: ip,
      onImage: async (payload) => {
        if (lanSession?.server !== server) throw new Error('采集会话已结束。');
        // payload.projectId 已由服务端校验属于本会话某个系统，直接透传用于分流落库。
        await requestImageSave({ ...payload });
      },
    });
    const url = `http://${ip}:${server.port}/#/lan/${server.token}`;
    const expiryTimer = setTimeout(() => {
      if (lanSession?.server === server) void stopLanSession();
    }, 2 * 60 * 60 * 1000);
    expiryTimer.unref();
    lanSession = { server, url, expiryTimer, groupId: normalizedSnapshot.groupId };
    return getLanStatus();
  } finally { lanStartCount -= 1; }
});

ipcMain.on('writes:pending', (event, pending) => {
  if (!isExpectedRenderer(event.sender)) return;
  const next = Number(pending);
  pendingWriteCount = Number.isFinite(next) && next > 0 ? Math.floor(next) : 0;
  // 用户选了“等保存完成后退出”，写完就自动关。
  if (closeRequested && pendingWriteCount === 0 && mainWindow && !mainWindow.isDestroyed()) {
    allowClose = true;
    mainWindow.close();
  }
});

ipcMain.handle('data:get-location', (event) => {
  if (!isExpectedRenderer(event.sender)) throw new Error('只有主工作台可查询数据存储位置。');
  return dataLocation.getLocationInfo();
});
ipcMain.handle('data:confirm-migration-read', event => {
  if (!isExpectedRenderer(event.sender) || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('只有主工作台顶层页面可确认迁移读库。');
  return dataLocation.confirmMigrationRead();
});
ipcMain.handle('data:choose-location', async (event) => {
  if (!isExpectedRenderer(event.sender)) throw new Error('只有主工作台可更改数据存储位置。');
  if (updateInstalling || backupExitState.busy || pendingWriteCount) throw new Error('请等待更新、独立副本及照片保存完成后更改数据目录。');
  if (dataLocation.getBackupRecovery()) throw new Error('请先完成当前备份恢复，再更改数据目录。');
  return dataLocation.chooseLocation(mainWindow);
});
ipcMain.handle('data:reset-location', (event) => {
  if (!isExpectedRenderer(event.sender)) throw new Error('只有主工作台可恢复默认数据存储位置。');
  if (updateInstalling || backupExitState.busy || pendingWriteCount) throw new Error('请等待更新、独立副本及照片保存完成后更改数据目录。');
  if (dataLocation.getBackupRecovery()) throw new Error('请先完成当前备份恢复，再更改数据目录。');
  return dataLocation.resetLocation();
});
ipcMain.handle('data:delete-backup', (event) => {
  if (!isExpectedRenderer(event.sender)) throw new Error('只有主工作台可删除数据备份。');
  if (dataLocation.getBackupRecovery()) throw new Error('恢复期间不能删除原有数据副本。');
  return dataLocation.deleteBackup();
});
const archiveFiles = createArchiveFiles({
  showOpenDialog: (options) => (mainWindow && !mainWindow.isDestroyed() ? dialog.showOpenDialog(mainWindow, options) : dialog.showOpenDialog(options)),
  // 数据目录可能已迁到其它盘（dataLocation 在 ready 前把 userData 指向实际目录）。
  getDataDir: () => app.getPath('userData'),
});
const guardArchive = (event) => {
  if (!isExpectedRenderer(event.sender)) throw new Error('只有主工作台可进行归档读写。');
};
ipcMain.handle('archive:choose-dir', (event) => { guardArchive(event); return archiveFiles.chooseDirectory(); });
ipcMain.handle('archive:exists', (event, targetId, name) => { guardArchive(event); return archiveFiles.exists(targetId, name); });
ipcMain.handle('archive:write', (event, targetId, name, bytes) => { guardArchive(event); return archiveFiles.writeFile(targetId, name, bytes); });
ipcMain.handle('archive:read', async (event, targetId, name) => {
  guardArchive(event);
  const buffer = await archiveFiles.readFile(targetId, name);
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
});
ipcMain.handle('archive:disk-free', (event) => { guardArchive(event); return archiveFiles.diskFree(); });

const backupFiles = createBackupFiles({
  configDir: path.join(app.getPath('appData'), 'picture-ocr-backups'),
  showOpenDialog: options => dialog.showOpenDialog(mainWindow, options),
  getProtectedDirs: () => dataLocation.getProtectedDirectories(),
});
function guardBackup(event, writing = false) {
  if (!isExpectedRenderer(event.sender) || event.senderFrame !== mainWindow.webContents.mainFrame) throw new Error('只有主工作台顶层页面可操作独立备份。');
  if (writing && updateInstalling) throw new Error('正在准备更新，暂不能提交独立备份。');
  if (writing && dataLocation.getBackupRecovery()) throw new Error('恢复尚未结束，不能生成或轮换独立备份。');
}
ipcMain.on('backup:exit-state', (event, value) => {
  try { guardUpdateSender(event); } catch { return; }
  if (value && typeof value.busy === 'boolean' && typeof value.dirty === 'boolean') backupExitState = { busy: value.busy, dirty: value.dirty };
});
ipcMain.handle('backup:close-approved', event => {
  guardUpdateSender(event);
  if (backupExitState.busy || pendingWriteCount || pendingImageSaves.size) throw new Error('请等待副本提交及照片保存完成后关闭。');
  backupCloseApproved = true;
  mainWindow.close();
});
ipcMain.handle('data:get-backup-recovery', event => { guardUpdateSender(event); return dataLocation.getBackupRecovery(); });
ipcMain.handle('data:complete-backup-recovery', event => {
  guardUpdateSender(event);
  if (pendingWriteCount || pendingImageSaves.size || updateInstalling) throw new Error('请等待所有写入完成后结束恢复。');
  const integrity = checkIndexedDBIntegrity(app.getPath('userData'));
  if (integrity.status === 'blocked') throw new Error('恢复目标完整性检查未通过，不能进入工作台。');
  dataLocation.completeBackupRecovery();
});
ipcMain.handle('backup:read-preferences', (event, libraryId) => { guardBackup(event); return backupFiles.readPreferences(libraryId); });
ipcMain.handle('backup:write-preferences', (event, libraryId, config, expectedRevision) => { guardBackup(event, true); return backupFiles.writePreferences(libraryId, config, expectedRevision); });
ipcMain.handle('backup:get-dir', (event, libraryId) => { guardBackup(event); return backupFiles.getDirectory(libraryId); });
ipcMain.handle('backup:choose-dir', (event, libraryId) => { guardBackup(event, true); return backupFiles.chooseDirectory(libraryId); });
ipcMain.handle('backup:exists', (event, targetId, name) => { guardBackup(event); return backupFiles.exists(targetId, name); });
ipcMain.handle('backup:write', (event, targetId, name, bytes) => { guardBackup(event, true); return backupFiles.writeFile(targetId, name, bytes); });
ipcMain.handle('backup:read', async (event, targetId, name) => {
  guardBackup(event);
  return new Uint8Array(await backupFiles.readFile(targetId, name));
});
ipcMain.handle('backup:read-index', (event, targetId) => { guardBackup(event); return backupFiles.readCatalog(targetId); });
ipcMain.handle('backup:write-index', (event, targetId, catalog, expectedChecksum) => { guardBackup(event, true); return backupFiles.writeCatalog(targetId, catalog, expectedChecksum); });
ipcMain.handle('backup:remove', (event, targetId, name) => { guardBackup(event, true); return backupFiles.removeFile(targetId, name); });

ipcMain.handle('data:relaunch', (event) => {
  if (!isExpectedRenderer(event.sender)) throw new Error('只有主工作台可重启应用。');
  if (updateInstalling || backupExitState.busy || backupExitState.dirty || pendingWriteCount || pendingImageSaves.size) throw new Error('请等待写入完成，并确认未备份变更后再重启。');
  // electron-builder portable 运行在临时解压目录，process.execPath 指向临时 exe；
  // app.exit 后 portable 启动器会清理该临时目录，直接 relaunch 会“关了不再打开”。
  // 有 PORTABLE_EXECUTABLE_FILE 时改用真实便携 exe 重启（args 置空，避免转发指向临时目录的旧参数）。
  const portableExe = process.env.PORTABLE_EXECUTABLE_FILE;
  if (portableExe) app.relaunch({ execPath: portableExe, args: [] });
  else app.relaunch();
  app.quit();
});

ipcMain.handle('updates:get-state', event => { guardUpdateSender(event); return updater.getState(); });
ipcMain.handle('updates:check', event => { guardUpdateSender(event); return updater.check(); });
ipcMain.handle('updates:download', event => { guardUpdateSender(event); return updater.download(); });
ipcMain.handle('updates:cancel', event => { guardUpdateSender(event); updater.cancel(); });
ipcMain.on('updates:probe-result', (event, nonce, ready) => {
  try { guardUpdateSender(event); } catch { return; }
  if (updateProbe?.nonce === nonce) updateProbe.finish(ready === true);
});
ipcMain.handle('updates:last-result', async event => {
  guardUpdateSender(event);
  try {
    const result = JSON.parse(await fs.promises.readFile(path.join(updateDirectory, 'last-result.json'), 'utf8'));
    const messages = { success: '上次更新已启动新版，旧版 EXE 已保留。', 'rolled-back': '上次更新启动失败，已恢复旧版。', failed: '上次更新未能替换程序，原 EXE 保持不变。', 'rollback-failed': '上次更新回退未完成，请查看更新日志并手动恢复旧版 EXE。' };
    return typeof messages[result.status] === 'string' ? { message: messages[result.status], time: String(result.time), logPath: path.join(updateDirectory, 'last-result.json') } : null;
  } catch { return null; }
});
ipcMain.handle('updates:install', async event => {
  guardUpdateSender(event);
  if (updateInstalling) return;
  if (updater.getState().status !== 'ready') throw new Error('请先下载并校验更新。');
  // 在首个 await 前锁定宿主入口；两次即时询问渲染端，不依赖过期的按钮状态。
  updateInstalling = true;
  try {
    checkUpdateGate(await probeUpdateReadiness());
    updater.installing();
    updateHelper = await prepareInstaller({ target: portableTarget, downloaded: updater.getDownloadedFile(), manifest: updater.getManifest(), directory: updateDirectory });
    checkUpdateGate(await probeUpdateReadiness());
    await updateHelper.commit();
    checkUpdateGate(await probeUpdateReadiness());
    // 正常关窗仍执行未完成写入门禁；不走 app.exit 或“仍然退出”。
    updateCloseAuthorized = true;
    mainWindow.close();
  } catch (error) {
    await cancelUpdateInstall(error instanceof Error ? error.message : '更新准备失败，请重试。');
    throw error;
  }
});

async function openProtectedWindow() {
  if (openingWindow || (mainWindow && !mainWindow.isDestroyed())) return;
  openingWindow = true;
  try {
    if (!await dataLocation.recoverMissingLocation()) { app.quit(); return; }
    let integrity = checkIndexedDBIntegrity(app.getPath('userData'));
    while (integrity.status === 'blocked') {
      if (!await dataLocation.recoverMissingLocation(integrity.reason)) { app.quit(); return; }
      integrity = checkIndexedDBIntegrity(app.getPath('userData'));
    }
    const recovering = !!dataLocation.getBackupRecovery();
    mainWindow = createWindow(recovering);
    if (!recovering) mainWindow.webContents.once('did-finish-load', () => { void updater.check(); });
  } catch (err) {
    await dialog.showMessageBox({ type: 'error', title: '无法连接原数据目录', message: `数据目录检查失败，客户端将退出：${err.message}` });
    app.quit();
  } finally { openingWindow = false; }
}
app.whenReady().then(async () => {
  if (!ownsInstance) return;
  await openProtectedWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void openProtectedWindow();
  });
});

app.on('before-quit', () => { updater.cancel(); void stopLanSession(); });
app.on('window-all-closed', () => {
  void stopLanSession();
  if (process.platform !== 'darwin') app.quit();
});
