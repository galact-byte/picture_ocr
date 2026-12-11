// 归档界面测试的正式桌面入口：临时 userData，目录选择框替换为临时目录（不弹原生对话框），其余走真实 main.cjs / IPC。
const { app, dialog, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
if (!process.env.ARCHIVE_UI_PROFILE || !process.env.ARCHIVE_UI_DIR) throw new Error('缺少隔离 profile 或归档目录');
app.setPath('userData', process.env.ARCHIVE_UI_PROFILE);
if (process.env.BACKUP_UI === '1') {
  const appData = require('node:path').join(process.env.ARCHIVE_UI_PROFILE, 'isolated-app-data');
  require('node:fs').mkdirSync(appData, { recursive: true });
  app.setPath('appData', appData);
  // 仅隔离测试宿主控制真实关窗，并暂停一次磁盘读回以覆盖提交中的退出。
  let releaseRead;
  let holdRead = false;
  let prevented = 0;
  let exitState = null;
  const statePath = path.join(process.env.ARCHIVE_UI_PROFILE, 'close-state.json');
  const record = () => {
    fs.writeFileSync(statePath + '.tmp', JSON.stringify({ prevented, exitState, readHeld: !!releaseRead }));
    fs.renameSync(statePath + '.tmp', statePath);
  };
  ipcMain.on('backup:exit-state', (_event, value) => { exitState = value; record(); });
  app.on('browser-window-created', (_event, win) => {
    win.webContents.on('will-prevent-unload', () => { prevented++; record(); });
  });
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) => handle(channel, channel !== 'backup:read' ? listener : async (...args) => {
    const bytes = await listener(...args);
    if (holdRead) {
      holdRead = false;
      await new Promise(resolve => { releaseRead = resolve; record(); });
    }
    return bytes;
  });
  const commandPath = path.join(process.env.ARCHIVE_UI_PROFILE, 'close-command.json');
  setInterval(() => {
    if (!fs.existsSync(commandPath)) return;
    const { id, action } = JSON.parse(fs.readFileSync(commandPath, 'utf8'));
    fs.unlinkSync(commandPath);
    if (action === 'hold-read') holdRead = true;
    else if (action === 'release-read') { releaseRead?.(); releaseRead = null; }
    else if (action === 'close') BrowserWindow.getAllWindows()[0].close();
    else throw new Error(`未知测试命令：${action}`);
    fs.writeFileSync(path.join(process.env.ARCHIVE_UI_PROFILE, `close-ack-${id}`), action);
  }, 30).unref();
}
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [process.env.ARCHIVE_UI_DIR] });
app.on('browser-window-created', (_event, win) => {
  win.webContents.setBackgroundThrottling(false);
  win.webContents.once('did-finish-load', () => require('node:fs').writeFileSync(require('node:path').join(process.env.ARCHIVE_UI_PROFILE, 'ui-loaded'), 'ready'));
});
require('../electron/main.cjs');
