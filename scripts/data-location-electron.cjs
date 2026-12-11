// 隔离测试入口：使用正式 main/preload，仅原生对话框由受控选择替代。
const electron = require('electron');
const { app, dialog, BrowserWindow } = electron;
const fs = require('node:fs');
if (!process.env.LOCATION_QA_PROFILE) throw new Error('缺少隔离目录');
const recoveryMarker = process.env.LOCATION_QA_REPORT + '.recovery.json';
if (process.env.LOCATION_QA_MODE === 'backup-recovery' && fs.existsSync(recoveryMarker)) process.env.LOCATION_QA_MODE = 'restore-reopened';
app.setPath('userData', process.env.LOCATION_QA_PROFILE);
if (process.env.LOCATION_QA_BACKUP === '1') {
  const appData = require('node:path').join(require('node:path').dirname(process.env.LOCATION_QA_PROFILE), 'app-data');
  fs.mkdirSync(appData, { recursive: true });
  app.setPath('appData', appData);
}
let windowCount = 0;
let integrityChecks = 0;
let previousWindowValue;
const events = [];
const rendererErrors = [];
const failedRequests = [];
let finishing = false;
const finish = (report, code = 0) => {
  if (finishing) return;
  finishing = true;
  const reportPath = process.env.LOCATION_QA_MODE === 'backup-recovery' && fs.existsSync(recoveryMarker) ? process.env.LOCATION_QA_REPORT + '.first.json' : process.env.LOCATION_QA_REPORT;
  fs.writeFileSync(reportPath, JSON.stringify({ ...report, events, windowCount, visibleWindowCount: BrowserWindow.getAllWindows().filter(win => win.isVisible()).length, integrityChecks, rendererErrors, failedRequests }, null, 2));
  if (code) app.exit(code);
  else app.quit();
};
dialog.showMessageBox = async options => {
  const openWindows = require('electron').BrowserWindow.getAllWindows().length;
  events.push({ title: options.title, message: options.message, detail: options.detail, windowCount, openWindows });
  if (openWindows !== 0) throw new Error('定位前已创建工作台');
  if (options.type === 'error') return { response: 0 };
  return { response: process.env.LOCATION_QA_MODE === 'backup-recovery' ? 2 : ['cancel', 'reopen-check'].includes(process.env.LOCATION_QA_MODE) ? 1 : 0 };
};
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [process.env.LOCATION_QA_CHOSEN] });
app.on('before-quit', () => finish({ ...previousWindowValue, exitedBeforeWindow: windowCount === 0 }));
app.on('browser-window-created', (_event, win) => {
  windowCount++;
  if (process.env.LOCATION_QA_MODE === 'reopen-check' && windowCount > 1) { finish({ error: '激活路径绕过了第二次完整性门禁' }, 1); return; }
  win.webContents.setBackgroundThrottling(false);
  win.webContents.on('console-message', (_event, details) => { if (details.level === 3) rendererErrors.push(details.message); });
  win.webContents.on('render-process-gone', (_event, details) => { if (details.reason !== 'clean-exit') finish({ error: `渲染进程退出：${details.reason}` }, 1); });
  win.webContents.session.webRequest.onErrorOccurred({ urls: ['file://*/*'] }, details => failedRequests.push({ url: details.url, error: details.error }));
  win.webContents.once('did-finish-load', async () => {
    try {
      if (process.env.LOCATION_QA_MODE === 'backup-recovery') {
        const wait = async source => {
          const deadline = Date.now() + 15000;
          while (!await win.webContents.executeJavaScript(source)) {
            if (Date.now() > deadline) throw new Error('恢复专用页面等待超时：' + source);
            await new Promise(resolve => setTimeout(resolve, 50));
          }
        };
        await wait(`document.body.innerText.includes('存储保护与备份恢复') && !!document.querySelector('input[aria-label="备份 ZIP 文件"]')`);
        const recovery = await win.webContents.executeJavaScript(`(async () => {
          const pending = await window.evidenceData.getBackupRecovery();
          if (!pending || document.querySelector('button[title="存储设置"]')) throw new Error('必须先进入正式恢复专用界面，不能打开普通工作台');
          if ((await indexedDB.databases()).some(db => db.name === 'evidence-collector-db')) throw new Error('选择副本前不得打开任何用户库');
          let rejected = false;
          try { await window.evidenceBackup.writePreferences('integration-library', { version: 1, libraryId: 'integration-library', mode: 'auto', revision: 1 }, 0); }
          catch (error) { rejected = /恢复尚未结束/.test(error.message); }
          if (!rejected) throw new Error('恢复未完成时不得生成或轮换自动副本');
          return { pending, dedicatedWindow: true, noDatabaseBeforeSelection: true, backupsBlocked: true };
        })()`);
        const directory = process.env.LOCATION_QA_BACKUP_DIRECTORY;
        if (!directory) throw new Error('缺少实际备份目录');
        win.webContents.debugger.attach('1.3');
        try {
          const { root } = await win.webContents.debugger.sendCommand('DOM.getDocument');
          const { nodeId } = await win.webContents.debugger.sendCommand('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[aria-label="备份 ZIP 文件"]' });
          const files = fs.readdirSync(directory).filter(name => name.endsWith('.zip')).map(name => require('node:path').join(directory, name));
          await win.webContents.debugger.sendCommand('DOM.setFileInputFiles', { nodeId, files });
        } finally { win.webContents.debugger.detach(); }
        await wait(`!!Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '恢复所选副本' && !button.disabled)`);
        await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '恢复所选副本').click()`);
        await wait(`!!Array.from(document.querySelectorAll('[role="dialog"]')).find(element => element.innerText.includes('确认从独立副本恢复'))`);
        await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '确认恢复').click()`);
        await wait(`!!Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '完成并重启' && !button.disabled)`);
        recovery.results = await win.webContents.executeJavaScript(`document.querySelector('section[aria-label="从独立副本恢复"]').innerText`);
        if (/失败/.test(recovery.results)) throw new Error('真实恢复结果包含失败：' + recovery.results);
        fs.writeFileSync(process.env.LOCATION_QA_SCREENSHOT.replace('.png', '-ready.png'), (await win.webContents.capturePage()).toPNG());
        await win.webContents.executeJavaScript(`new Promise(resolve => { window.scrollTo(0, document.documentElement.scrollHeight); requestAnimationFrame(() => requestAnimationFrame(resolve)); })`);
        fs.writeFileSync(process.env.LOCATION_QA_SCREENSHOT.replace('.png', '-restored.png'), (await win.webContents.capturePage()).toPNG());
        // 点击真实完成按钮，让正式 IPC 完成目录状态切换并由 app.relaunch 启动下一个真实进程。
        fs.writeFileSync(recoveryMarker, JSON.stringify(recovery));
        previousWindowValue = { recovery };
        await win.webContents.executeJavaScript(`Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '完成并重启').click()`);
        return;
      }
      // 跟随真实页面的启动保护，不与尚在执行的只读探测抢先升级旧库。
      const startupDeadline = Date.now() + 15000;
      while (!await win.webContents.executeJavaScript(`!!document.querySelector('button[title="存储设置"], section[aria-label="从独立副本恢复"]')`)) {
        if (Date.now() > startupDeadline) throw new Error('正式页面未完成存储启动检查');
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      if (process.env.LOCATION_QA_MODE === 'unprotected-control') {
        const blocked = await win.webContents.executeJavaScript(`document.body.innerText.includes('历史使用记录') && !!document.querySelector('section[aria-label="从独立副本恢复"]')`);
        if (!blocked) throw new Error('引擎重建后应由真实启动保护暂停自动写入');
        finish({ project: null, summaries: [], blockedAfterEngineRecovery: true });
        return;
      }
      let backupSourceGuard = false;
      let backupCloseCancellation = false;
      if (process.env.LOCATION_QA_MODE === 'backup') {
        await win.webContents.executeJavaScript(`(() => {
          window.backupCloseCancelled = false;
          const unsubscribe = window.evidenceBackup.onCloseCancelled(() => { window.backupCloseCancelled = true; unsubscribe(); });
          window.addEventListener('beforeunload', event => { event.preventDefault(); event.returnValue = ''; }, { once: true });
        })()`);
        win.close();
        const cancelDeadline = Date.now() + 5000;
        while (!await win.webContents.executeJavaScript('window.backupCloseCancelled')) {
          if (Date.now() > cancelDeadline) throw new Error('真实关闭取消未经正式 preload 通知恢复备份调度');
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        backupCloseCancellation = true;
        const { WebContentsView } = require('electron');
        const otherPage = new WebContentsView({ webPreferences: { preload: require('node:path').resolve('electron/preload.cjs'), contextIsolation: true } });
        try {
          await otherPage.webContents.loadURL('about:blank');
          backupSourceGuard = await otherPage.webContents.executeJavaScript(`(async () => {
            if (!window.evidenceBackup) throw new Error('测试页未加载正式 preload');
            for (const operation of [
              () => window.evidenceBackup.getDirectory('integration-library'),
              () => window.evidenceBackup.readPreferences('integration-library'),
              () => window.evidenceBackup.writePreferences('integration-library', { version: 1, libraryId: 'integration-library', mode: 'auto', revision: 1 }, 0),
            ]) {
              try { await operation(); return false; }
              catch (error) { if (!/主工作台顶层页面/.test(error.message)) return false; }
            }
            return true;
          })()`);
          if (!backupSourceGuard) throw new Error('其他页面不应获准访问独立备份 IPC');
        } finally { otherPage.webContents.close(); }
      }
      await win.webContents.executeJavaScript(fs.readFileSync(process.env.LOCATION_QA_BUNDLE, 'utf8'));
      const value = await win.webContents.executeJavaScript(`(async () => {
        const api = locationApi;
        const waitFor = async predicate => {
          const deadline = Date.now() + 10000;
          while (!predicate()) {
            if (Date.now() >= deadline) throw new Error('等待客户端界面超时');
            await new Promise(resolve => setTimeout(resolve, 50));
          }
        };
        if (['seed', 'seed-legacy'].includes(${JSON.stringify(process.env.LOCATION_QA_MODE)})) {
          const doc = api.createProjectDocument({ systemName: '目录重连测试系统' });
          doc.id = 'location-qa-system';
          doc.assets = [{id:'asset',name:'测试资产',categoryId:doc.categories[0].id,items:[{id:'item',label:'截图',required:true,fromTemplateId:null,images:[{id:'image',fileName:'qa.png',caption:'测试图片',uploadedAt:'2026-10-13',data:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='}]}]}];
          if (${JSON.stringify(process.env.LOCATION_QA_MODE)} === 'seed-legacy') {
            await api.listProjects();
            await new Promise((resolve, reject) => {
              const request = indexedDB.deleteDatabase('evidence-collector-db');
              request.onsuccess = resolve; request.onerror = () => reject(request.error);
              request.onblocked = () => reject(new Error('隔离旧版本夹具仍有未释放连接'));
            });
            const request = indexedDB.open('evidence-collector-db', 3);
            request.onupgradeneeded = () => {
              for (const name of ['project', 'projects', 'projectGroups']) {
                const store = request.result.createObjectStore(name, { keyPath: 'id' });
                store.createIndex('updatedAt', 'updatedAt', { unique: false });
                if (name === 'projects') store.createIndex('groupId', 'groupId', { unique: false });
              }
            };
            const db = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
            const tx = db.transaction('projects', 'readwrite');
            tx.objectStore('projects').put(doc);
            await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
            const version = db.version;
            db.close();
            return { version, projectId: doc.id };
          }
          await api.saveProjectWithImages(doc);
          if (${JSON.stringify(process.env.LOCATION_QA_LARGE)} === '1') {
            const r = indexedDB.open('integrity-padding', 1);
            r.onupgradeneeded = () => r.result.createObjectStore('padding');
            const padding = await new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
            const tx = padding.transaction('padding', 'readwrite');
            for (let i = 0; i < 10000; i++) tx.objectStore('padding').put('padding-'.repeat(256), i);
            tx.objectStore('padding').put(new Blob([new Uint8Array(524288)]), 'blob');
            await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
            padding.close();
          }
        }
        const project = await api.loadProject('location-qa-system');
        const summaries = await api.listProjects();
        const image = project?.assets[0].items[0].images[0];
        const data = image ? await api.resolveImageData(project.id, image) : null;
        if (data) { const img = new Image(); img.src = data; await img.decode(); }
        const location = await window.evidenceData.getLocation();
        const selection = ${JSON.stringify(process.env.LOCATION_QA_MODE)} === 'choose' ? await window.evidenceData.chooseLocation() : null;
        let visibleSystem = false;
        let renderedImage = false;
        if (project && ${JSON.stringify(process.env.LOCATION_QA_MODE)} !== 'seed') {
          await waitFor(() => document.body.innerText.includes(project.meta.systemName));
          visibleSystem = true;
          const open = Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === '打开');
          if (!open) throw new Error('客户端列表缺少打开入口');
          open.click();
          await waitFor(() => {
            const thumbnail = document.querySelector('img[alt="qa.png"]');
            return thumbnail?.complete && thumbnail.naturalWidth > 0;
          });
          renderedImage = true;
        }
        const version = await new Promise((resolve, reject) => {
          const request = indexedDB.open('evidence-collector-db');
          request.onsuccess = () => { const db = request.result; const value = db.version; db.close(); resolve(value); };
          request.onerror = () => reject(request.error);
        });
        let settings;
        if (${JSON.stringify(process.env.LOCATION_QA_MODE)}.startsWith('settings')) {
          // 覆盖旧版 3 秒启动清理窗口；不能靠过早退出避开危险路径。
          if (${JSON.stringify(process.env.LOCATION_QA_MODE)} === 'settings') await new Promise(resolve => setTimeout(resolve, 3500));
          const button = text => Array.from(document.querySelectorAll('button')).find(element => element.textContent.trim() === text);
          button('返回项目列表').click();
          await waitFor(() => document.querySelector('button[title="存储设置"]'));
          document.querySelector('button[title="存储设置"]').click();
          await waitFor(() => document.body.innerText.includes('旧数据副本已保留，仅手动删除'));
          button('立即删除备份').click();
          await waitFor(() => document.body.innerText.includes('将永久删除迁移前保留的旧数据备份'));
          const confirmation = Array.from(document.querySelectorAll('[role="dialog"]')).find(element => element.innerText.includes('将永久删除迁移前保留的旧数据备份'));
          if (!confirmation?.innerText.includes(location.backup.dir) || !confirmation.innerText.includes('不会放入回收站')) throw new Error('删除确认缺少确切目录或递归删除风险说明');
          settings = { awaitingConfirmation: true };
        }
        let backup;
        if (${JSON.stringify(process.env.LOCATION_QA_MODE)}.startsWith('backup')) {
          const bridge = window.evidenceBackup;
          if (!bridge) throw new Error('正式 preload 未提供独立备份桥');
          const libraryId = 'integration-library';
          let preferences = await bridge.readPreferences(libraryId);
          if (${JSON.stringify(process.env.LOCATION_QA_MODE)} === 'backup') {
            if (preferences.mode !== 'manual' || preferences.revision !== 0) throw new Error('桌面配置必须默认手动');
            preferences = await bridge.writePreferences(libraryId, { ...preferences, mode: 'auto', revision: 1 }, 0);
            let rejected = false;
            try { await bridge.writePreferences(libraryId, { ...preferences, mode: 'manual', revision: 2 }, 0); } catch { rejected = true; }
            if (!rejected) throw new Error('正式偏好 IPC 未执行 CAS 保护');
          }
          if (preferences.mode !== 'auto' || preferences.revision !== 1) throw new Error('桌面模式没有经正式桥持久保存');
          let choice = await bridge.getDirectory(libraryId);
          if (${JSON.stringify(process.env.LOCATION_QA_MODE)} === 'backup') {
            if (choice) throw new Error('隔离配置在首次选择前不应已有备份目录');
            choice = await bridge.chooseDirectory(libraryId);
          }
          if (!choice) throw new Error('重启后未读回备份目录配置');
          const target = await api.createDesktopBackupTarget(choice);
          if (${JSON.stringify(process.env.LOCATION_QA_MODE)} === 'backup') {
            const read = await api.readProjectBackupSnapshot(project.id);
            if (read.status !== 'ready') throw new Error('合成系统未能生成快照');
            for (let generation = 1; generation <= 3; generation++) {
              const snapshot = structuredClone(read.snapshot);
              snapshot.document.meta.systemName = '独立备份第' + generation + '代';
              const built = await api.buildProjectBackup(snapshot, { libraryId, generationId: 'generation-' + generation, createdAt: Date.now() + generation, appVersion: 'integration-test' });
              const committed = await api.commitBackup(target, built);
              if (committed.status !== 'written' || committed.warnings.length) throw new Error('真实目录提交或轮换未成功：' + committed.warnings.join(';'));
            }
            const metadata = await api.readLibraryBackupSnapshot();
            for (let generation = 1; generation <= 3; generation++) {
              const built = await api.buildLibraryBackup({ ...metadata, legacyPresetOnboarding: { id: 'legacyPresetOnboarding', choice: generation === 2 ? 'legacy' : 'generic' } },
                { libraryId, generationId: 'library-generation-' + generation, createdAt: Date.now() + generation, appVersion: 'integration-test' });
              const committed = await api.commitBackup(target, built);
              if (committed.status !== 'written' || committed.warnings.length) throw new Error('库级元数据提交或轮换未成功：' + committed.warnings.join(';'));
            }
          }
          const catalog = await api.loadBackupCatalog(target);
          for (const entry of catalog.entries) {
            const opened = await api.openBackup(await target.read(entry.fileName));
            if (opened.manifest.kind === 'project') {
              if (opened.manifest.project.document.id !== project.id || opened.images.length !== 1 || opened.images[0].data !== data) throw new Error('备份中的原系统或图片字节不一致');
            } else if (opened.images.length || opened.manifest.metadata.legacyPresetOnboarding.choice !== (entry.generationId.endsWith('2') ? 'legacy' : 'generic')) throw new Error('备份中的库级元数据不一致');
          }
          backup = { directory: choice.label, preferences, count: catalog.entries.length, projects: catalog.entries.filter(entry => entry.kind === 'project').length,
            libraries: catalog.entries.filter(entry => entry.kind === 'library').length, generations: catalog.entries.map(entry => entry.generationId) };
        }
        return { project, summaries, data, location, selection, visibleSystem, renderedImage, version, settings, backup, viewport: { width: innerWidth, height: innerHeight, scale: devicePixelRatio } };
      })()`);
      value.backupSourceGuard = backupSourceGuard;
      value.backupCloseCancellation = backupCloseCancellation;
      if (process.env.LOCATION_QA_MODE === 'restore-reopened') value.recovery = JSON.parse(fs.readFileSync(recoveryMarker));
      if (value.settings?.awaitingConfirmation) {
        if (process.env.LOCATION_QA_SCREENSHOT) fs.writeFileSync(process.env.LOCATION_QA_SCREENSHOT.replace('.png', '-confirmation.png'), (await win.webContents.capturePage()).toPNG());
        value.settings = await win.webContents.executeJavaScript(`(async () => {
          const confirmed = ${JSON.stringify(process.env.LOCATION_QA_MODE)} === 'settings-delete';
          Array.from(document.querySelectorAll('button')).find(button => button.textContent.trim() === (confirmed ? '删除备份' : '取消')).click();
          const deadline = Date.now() + 10000;
          while (document.body.innerText.includes('将永久删除迁移前保留的旧数据备份') || (confirmed && document.body.innerText.includes('立即删除备份'))) {
            if (Date.now() >= deadline) throw new Error('删除确认操作超时');
            await new Promise(resolve => setTimeout(resolve, 50));
          }
          return { confirmed, retainedMessage: document.body.innerText.includes('旧数据副本已保留，仅手动删除') };
        })()`);
      }
      if (process.env.LOCATION_QA_MODE === 'choose' && value.selection?.mode === 'migrate') {
        await win.webContents.executeJavaScript(`(async () => {
          const button = text => Array.from(document.querySelectorAll('button')).find(element => element.textContent.trim() === text);
          button('返回项目列表').click();
          const waitFor = async predicate => {
            const deadline = Date.now() + 10000;
            while (!predicate()) { if (Date.now() > deadline) throw new Error('迁移确认界面超时'); await new Promise(resolve => setTimeout(resolve, 50)); }
          };
          await waitFor(() => document.querySelector('button[title="存储设置"]'));
          document.querySelector('button[title="存储设置"]').click();
          await waitFor(() => button('更改位置…'));
          button('更改位置…').click();
          await waitFor(() => document.body.innerText.includes('需要重启迁移数据'));
          const text = document.body.innerText;
          if (!text.includes('旧位置保留七天') || !text.includes('新库读回核验通过后') || !text.includes('额外文件保留') || text.includes('不会自动删除')) throw new Error('迁移确认必须准确说明受限自动清理规则');
        })()`);
      }
      if (value.renderedImage && process.env.LOCATION_QA_SCREENSHOT) {
        fs.writeFileSync(process.env.LOCATION_QA_SCREENSHOT, (await win.webContents.capturePage()).toPNG());
      }
      if (process.env.LOCATION_QA_MODE === 'reopen-check') {
        previousWindowValue = value;
        // Windows 隔离测试中保留应用进程，模拟最后窗口销毁后再次 activate 的生命周期。
        app.removeAllListeners('window-all-closed');
        win.destroy();
        app.emit('activate');
        return;
      }
      if (process.env.LOCATION_QA_MODE === 'single-instance') {
        const { spawn } = require('node:child_process');
        const secondReport = process.env.LOCATION_QA_REPORT + '.second.json';
        const second = spawn(process.execPath, [__filename], {
          env: { ...process.env, LOCATION_QA_MODE: 'second-instance', LOCATION_QA_REPORT: secondReport }, stdio: 'ignore',
        });
        const code = await new Promise((resolve, reject) => { second.once('error', reject); second.once('close', resolve); });
        if (code !== 0) throw new Error(`第二实例未正常退出：${code}`);
        value.secondInstance = JSON.parse(fs.readFileSync(secondReport, 'utf8'));
      }
      finish(value);
    } catch (err) { finish({ error: err.stack }, 1); }
  });
});
setTimeout(() => finish({ error: '客户端回归超时' }, 1), 30000);
if (process.env.LOCATION_QA_MODE === 'reopen-check') {
  // 此分支只验生命周期接线；真实 SST 物理损坏由主测试的独立夹具覆盖。
  const integrity = require('../electron/storageIntegrity.cjs');
  const original = integrity.checkIndexedDBIntegrity;
  integrity.checkIndexedDBIntegrity = (...args) => ++integrityChecks === 1 ? original(...args)
    : { status: 'blocked', reason: '隔离测试：激活重建必须再次经过完整性门禁' };
}
if (process.env.LOCATION_QA_MODE === 'unprotected-control') {
  // 仅用于同夹具对照：禁用门禁后观察 Chromium 的原生重建行为。
  require('../electron/storageIntegrity.cjs').checkIndexedDBIntegrity = () => ({ status: 'healthy' });
}
// 仅加载正式主进程期间替换窗口构造参数；Electron 的原始导出不可改写。
const Module = require('node:module');
const originalLoad = Module._load;
const backgroundElectron = { ...electron, BrowserWindow: new Proxy(BrowserWindow, {
  construct(Target, [options]) {
    return new Target({ ...options, show: false, focusable: false, skipTaskbar: true });
  },
}) };
try {
  if (process.env.LOCATION_QA_VISIBLE !== '1') {
    Module._load = function (request, ...args) {
      return request === 'electron' ? backgroundElectron : originalLoad.call(this, request, ...args);
    };
  }
  require('../electron/main.cjs');
} finally {
  Module._load = originalLoad;
}
