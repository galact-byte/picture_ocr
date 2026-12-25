// 正式桌面入口使用临时 userData；不接触用户数据目录及其备份。
const { app } = require('electron');
if (!process.env.PROJECT_LIST_TEST_PROFILE) throw new Error('缺少隔离 profile');
app.setPath('userData', process.env.PROJECT_LIST_TEST_PROFILE);
// Electron 不显示浏览器的离开确认框。仅列表夹具切换数据集时允许受控重载。
if (process.env.PROJECT_LIST_FIXTURE_RELOAD === '1') {
  app.on('browser-window-created', (_event, win) => {
    win.webContents.on('will-prevent-unload', event => event.preventDefault());
  });
}
// 自动化窗口可能被终端遮挡；保持测试计时器运行，避免暂停等待随遮挡被节流。
if (!process.env.LAN_TEST_BACKGROUND) app.on('browser-window-created', (_event, win) => win.webContents.setBackgroundThrottling(false));
// 图片复制回归只经父进程 IPC 读回系统剪贴板，不向页面暴露测试能力。
if (process.send) {
  const { BrowserWindow, clipboard, nativeImage, Menu } = require('electron');
  let lastContext = null;
  let lastMenu = null;
  const popup = Menu.prototype.popup;
  Menu.prototype.popup = function (options) {
    lastMenu = this;
    this.once('menu-will-close', () => { if (lastMenu === this) lastMenu = null; });
    return popup.call(this, options);
  };
  app.on('browser-window-created', (_event, win) => win.webContents.on('context-menu', (_e, params) => {
    lastContext = { mediaType: params.mediaType, hasImageContents: params.hasImageContents, x: params.x, y: params.y };
  }));
  process.on('message', async message => {
    if (!message?.type?.startsWith('viewer-')) return;
    try {
      const win = BrowserWindow.getAllWindows()[0];
      let result;
      if (message.type === 'viewer-prepare-copy') {
        // Windows 无障碍 Invoke 可执行菜单项但保留菜单；下个场景前显式关闭。
        if (lastMenu) {
          await new Promise(resolve => {
            lastMenu.once('menu-will-close', resolve);
            lastMenu.closePopup(win);
          });
        }
        win.setAlwaysOnTop(true);
        win.focus();
        lastContext = null; lastMenu = null;
        clipboard.writeText('image-copy-test');
        result = { bounds: win.getBounds() };
      } else if (message.type === 'viewer-read-copy') {
        const image = clipboard.readImage();
        const expected = message.expected ? nativeImage.createFromDataURL(message.expected) : nativeImage.createEmpty();
        result = { size: image.getSize(), matches: !image.isEmpty() && image.toBitmap().equals(expected.toBitmap()), context: lastContext, focused: win.isFocused(), menu: lastMenu ? lastMenu.items.map(item => ({ label: item.label, enabled: item.enabled })) : null };
      } else return;
      process.send({ type: 'viewer-result', id: message.id, ...result });
    } catch (error) { process.send({ type: 'viewer-result', id: message.id, error: error.message }); }
  });
}
require('../electron/main.cjs');
