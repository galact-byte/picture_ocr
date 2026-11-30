// 仅打入隔离验证产物：复用正式 main/preload/界面/助手，只注入更新传输和测试数据。
const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const root = process.env.UPDATE_QA_ROOT;
if (!root || !path.isAbsolute(root)) throw new Error('缺少隔离验证目录');
app.setPath('appData', path.join(root, 'appdata'));
app.setPath('userData', path.join(root, 'profile'));
const updater = require('./updater.cjs');
const createUpdater = updater.createUpdater;
updater.createUpdater = options => createUpdater({
  ...options,
  transport: async url => {
    if (url.endsWith('/latest')) return Readable.from([fs.readFileSync(path.join(root, 'release.json'))]);
    if (url.endsWith('.json')) return Readable.from([fs.readFileSync(path.join(root, 'manifest.json'))]);
    return fs.createReadStream(path.join(root, 'new.exe'));
  },
});
const finish = (report, code = 0) => {
  const file = process.env.UPDATE_QA_MODE === 'seed' ? 'seed-result.json' : 'result.json';
  fs.writeFileSync(path.join(root, file), JSON.stringify({
    ...report, version: app.getVersion(), packaged: app.isPackaged,
    portable: process.env.PORTABLE_EXECUTABLE_FILE,
  }, null, 2));
  app.exit(code);
};
app.on('browser-window-created', (_event, win) => {
  win.webContents.setBackgroundThrottling(false);
  win.webContents.once('did-finish-load', async () => {
    try {
      await win.webContents.executeJavaScript(fs.readFileSync(path.join(__dirname, 'update-test-api.js'), 'utf8'));
      const common = `
        const wait = async fn => {
          const end = Date.now() + 20000;
          while (!await fn()) {
            if (Date.now() > end) throw new Error('验证状态超时');
            await new Promise(resolve => setTimeout(resolve, 100));
          }
        };
        const api = updateTestApi;
      `;
      if (process.env.UPDATE_QA_MODE === 'seed') {
        const value = await win.webContents.executeJavaScript(`(async () => {
          ${common}
          const doc = api.createProjectDocument({ systemName: '便携更新保留验证系统' });
          doc.id = 'update-qa-system';
          doc.assets = [{
            id: 'asset', name: '更新验证资产', categoryId: doc.categories[0].id,
            items: [{ id: 'item', label: '原有图片', required: true, fromTemplateId: null, images: [{
              id: 'image', fileName: 'update-qa.png', caption: '更新前图片', uploadedAt: '2026-11-30',
              data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
            }] }],
          }];
          await api.saveProjectWithImages(doc);
          const project = await api.loadProject(doc.id);
          const image = await api.resolveImageData(doc.id, project.assets[0].items[0].images[0]);
          return { project, image };
        })()`);
        finish(value);
        return;
      }
      if (app.getVersion() === '0.13.1') {
        await win.webContents.executeJavaScript(`(async () => {
          ${common}
          await wait(() => document.body.innerText.includes('便携更新保留验证系统'));
          await window.evidenceUpdater.check();
          const checked = await window.evidenceUpdater.getState();
          if (checked.status !== 'available') throw new Error(JSON.stringify(checked));
          await window.evidenceUpdater.download();
          if ((await window.evidenceUpdater.getState()).status !== 'ready') throw new Error('未校验就绪');
          window.evidenceWrites.setPendingWrites(1);
          await new Promise(resolve => setTimeout(resolve, 100));
          let blocked = false;
          try { await window.evidenceUpdater.install(); } catch { blocked = true; }
          if (!blocked) throw new Error('未完成写入未阻止安装');
          window.evidenceWrites.setPendingWrites(0);
          await new Promise(resolve => setTimeout(resolve, 200));
          window.onbeforeunload = () => false;
          await window.evidenceUpdater.install();
          await wait(async () => (await window.evidenceUpdater.getState()).status === 'ready');
          window.onbeforeunload = null;
        })()`);
        fs.writeFileSync(path.join(root, 'old-gates.json'), JSON.stringify({
          pendingWriteBlocked: true, beforeUnloadRecovered: true,
          target: process.env.PORTABLE_EXECUTABLE_FILE,
        }));
        const installResult = await win.webContents.executeJavaScript('window.evidenceUpdater.install().then(() => null).catch(error => error.message)');
        if (installResult) throw new Error(installResult);
        // 安装会关闭该窗口，IPC promise 可能随渲染进程销毁，不将此视为启动失败。
      } else {
        const value = await win.webContents.executeJavaScript(`(async () => {
          ${common}
          await wait(() => document.body.innerText.includes('便携更新保留验证系统'));
          const project = await api.loadProject('update-qa-system');
          const image = await api.resolveImageData(project.id, project.assets[0].items[0].images[0]);
          const location = await window.evidenceData.getLocation();
          [...document.querySelectorAll('button')].find(button => button.textContent.trim() === '打开').click();
          await wait(() => {
            const img = document.querySelector('img[alt="update-qa.png"]');
            return img?.complete && img.naturalWidth > 0;
          });
          return { project, image, location, renderedImage: true };
        })()`);
        fs.writeFileSync(path.join(root, 'after-update.png'), (await win.webContents.capturePage()).toPNG());
        finish(value);
      }
    } catch (error) {
      if (app.getVersion() === '0.13.1' && win.isDestroyed()) return;
      finish({ error: error.stack }, 1);
    }
  });
});
setTimeout(() => finish({ error: '便携生命周期验证超时' }, 1), 90000);
require('./main.cjs');
