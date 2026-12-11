import * as db from '../src/utils/db';
import * as configuration from '../src/utils/backupConfig';
import * as runtime from '../src/utils/backupService';
import { openBackup } from '../src/utils/backupFormat';
import { commitBackup, createDirectoryBackupTarget, loadBackupCatalog } from '../src/utils/backupRepository';
import { getPendingWriteCount, subscribeSuccessfulWrites } from '../src/utils/pendingWrites';
import { inspectStorageHistory, markLibraryHistory } from '../src/utils/storageHistory';

// iframe 使用独立模块实例与 BroadcastChannel，覆盖另一窗口的真实配置提交。
export async function disableAutomaticBackupFromPeer() {
  return configuration.updateBackupConfig({ mode: 'manual' });
}

export function holdBackupLockFromPeer(libraryId) {
  return new Promise(resolve => {
    void navigator.locks.request(`evidence-backup:${libraryId}`, () => {
      resolve();
      return new Promise(() => {});
    });
  });
}

const uiPause = ms => new Promise(resolve => setTimeout(resolve, ms));
const uiPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const uiAssert = (value, text) => { if (!value) throw new Error(text); };
export async function uiUntil(predicate, text) {
  for (let i = 0; i < 400; i++) { if (await predicate()) return; await uiPause(50); }
  throw new Error(`${text}：${document.body.innerText.slice(-1600)}`);
}
export function uiClick(text) {
  const button = [...document.querySelectorAll('button')].find(el => el.textContent.trim() === text);
  uiAssert(button && !button.disabled, `按钮不可用：${text}`); button.click();
}
export async function uiSeed() {
  const group = db.createProjectGroup({ projectName: '独立备份验证项目', unitName: '合成单位' });
  group.id = 'backup-ui-group'; await db.saveProjectGroup(group);
  await db.saveDefaultPreset({ ...await db.getDefaultPreset(), name: '恢复原始默认预设' });
  await db.completeLegacyPresetOnboarding(null);
  const doc = db.createProjectDocument({ systemName: '独立备份照片系统' }, group.id); doc.id = 'backup-ui-project';
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  doc.assets = [{ id: 'asset', categoryId: doc.categories[0].id, name: '验证资产', items: [{ id: 'item', label: '截图', required: true, fromTemplateId: null, images: [{ id: 'photo', fileName: '原图.png', uploadedAt: '2026-12-10', caption: '原注释', data: PNG }] }] }];
  await db.saveProjectWithImages(doc);
  const archived = db.createProjectDocument({ systemName: '跳过已归档系统' }, group.id); archived.id = 'backup-ui-archived';
  archived.archive = { archivedAt: Date.now(), fileName: '既有归档.zip', locationLabel: '独立旧归档', imageCount: 1, imageBytes: 70, fingerprint: 'a'.repeat(64) };
  await db.saveProject(archived); await inspectStorageHistory(true);
  localStorage.setItem('evidence-image-migration-v5', JSON.stringify({ completedIds: [doc.id, archived.id], damagedIds: [] }));
}
export async function uiSettings() {
  await uiUntil(() => document.querySelector('#project-list-title'), '工作台'); uiClick('存储设置');
  await uiUntil(() => document.querySelector('[aria-label="自动备份"]') && !document.querySelector('[aria-label="自动备份"]').disabled, '备份设置');
  document.querySelector('[aria-label="独立目录备份"]').scrollIntoView({ block: 'start' }); await uiPause(150);
}
export async function uiMode(mode) {
  await uiUntil(() => document.querySelector('[aria-label="自动备份"]')?.checked === (mode === 'auto') && !document.querySelector('[aria-label="自动备份"]').disabled, `${mode} 开关`);
}
export async function uiBackup() {
  await uiUntil(() => [...document.querySelectorAll('button')].some(el => el.textContent.trim() === '立即备份' && !el.disabled), '备份目录准备完成');
  uiClick('立即备份');
  await uiPaint();
  await uiUntil(() => /已验证 \d+ 份新副本/.test(document.querySelector('[aria-label="独立目录备份"]').textContent), '备份完成');
  await uiUntil(() => [...document.querySelectorAll('button')].some(el => el.textContent.trim() === '重新授权' && !el.disabled), '备份安全收尾');
  uiClick('重新授权');
  await uiPaint();
  await uiUntil(() => [...document.querySelectorAll('button')].some(el => el.textContent.trim() === '重新授权' && !el.disabled), '实际设置重新核对完成');
  const text = document.querySelector('[aria-label="独立目录备份"]').textContent;
  uiAssert(/已验证 \d+ 份新副本/.test(text), '状态重新核对后仍须保留最近备份结果');
  uiAssert(!document.querySelector('[aria-label="独立目录备份"] [role="alert"]') && /跳过 1 个归档系统/.test(text), text);
  return text;
}
export async function uiValidateCloseBackup(base64) {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  return (await openBackup(new Blob([bytes]))).manifest.checksum;
}
export async function uiChangeForClose() {
  const doc = await db.loadProject('backup-ui-project', { migrateLegacy: false });
  doc.meta.systemName += '（关窗验证）';
  await db.saveProject(doc);
  // 测试 bundle 的写入订阅与正式页面隔离，提交后经既有跨实例通道通知。
  configuration.publishBackupChange(true);
}
export async function uiVerifyRestored() {
  const read = await db.readProjectBackupSnapshot('backup-ui-project');
  uiAssert(read.status === 'ready' && read.snapshot.group.id === 'backup-ui-group' && read.snapshot.group.projectName === '独立备份验证项目', '恢复系统与原项目组');
  uiAssert(read.snapshot.images.length === 1 && read.snapshot.images[0].data === 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==' && read.snapshot.document.assets[0].items[0].images[0].caption === '原注释', '原图逐字节与注释');
  uiAssert((await db.getDefaultPreset()).name === '恢复原始默认预设', '实际默认预设');
  return '恢复原 ID、项目组、默认预设及原图注释正确';
}
// 同一来源的独立填充库促使 Chromium 写出真实 SST，不污染待恢复的业务记录。
export async function uiPreparePhysicalCorruption() {
  const request = indexedDB.open('backup-ui-padding', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('padding');
  const database = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
  try {
    const tx = database.transaction('padding', 'readwrite');
    for (let i = 0; i < 10000; i++) tx.objectStore('padding').put('padding-'.repeat(256), i);
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
  } finally { database.close(); }
}
export async function uiRestorePreview() {
  await uiUntil(() => [...document.querySelectorAll('button')].some(el => el.textContent === '恢复所选副本'), '恢复预览');
  const text = document.querySelector('[aria-label="从独立副本恢复"]').textContent;
  uiAssert(/独立备份照片系统/.test(text), text);
  const checkbox = [...document.querySelectorAll('label')].find(el => el.textContent.includes('同时恢复默认预设'))?.querySelector('input');
  if (checkbox && !checkbox.checked) checkbox.click();
  uiClick('恢复所选副本');
  await uiUntil(() => [...document.querySelectorAll('[role="dialog"]')].some(el => el.textContent.includes('确认从独立副本恢复')), '恢复确认');
}
export async function uiRestoreConfirm() {
  uiClick('确认恢复');
  await uiUntil(() => [...document.querySelectorAll('button')].some(el => el.textContent === '完成并刷新'), '恢复结果');
  return uiVerifyRestored();
}

export async function run() {
  const results = [];
  const check = (name, value) => { results.push({ name, ok: !!value }); };
  const reject = async (name, fn) => { try { await fn(); check(name, false); } catch { check(name, true); } };
  const waitFor = async predicate => {
    const deadline = Date.now() + 15000;
    while (!await predicate()) {
      if (Date.now() > deadline) throw new Error('等待真实备份状态超时');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const mutateRaw = async (stores, edit) => {
    const connection = await new Promise((resolve, reject) => {
      const request = indexedDB.open('evidence-collector-db');
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    try {
      const transaction = connection.transaction(stores, 'readwrite');
      edit(transaction);
      await new Promise((resolve, reject) => { transaction.oncomplete = resolve; transaction.onabort = () => reject(transaction.error); });
    } finally { connection.close(); }
  };
  const config = await configuration.readBackupConfig();
  check('首次默认手动，库身份持久且配置不在用户库', config.mode === 'manual' && config.libraryId === (await configuration.readBackupConfig()).libraryId);
  const sourcePreset = { ...await db.getDefaultPreset(), name: '源库实际默认预设' };
  await db.completeLegacyPresetOnboarding(null);
  await db.saveDefaultPreset(sourcePreset);
  const group = db.createProjectGroup({ projectName: '恢复原组' });
  await db.saveProjectGroup(group);
  const emptyGroup = db.createProjectGroup({ projectName: '可恢复空组' });
  await db.saveProjectGroup(emptyGroup);
  const doc = db.createProjectDocument({ systemName: '完整恢复系统' }, group.id);
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  doc.assets = [{ id: 'asset', categoryId: doc.categories[0].id, name: '真实图片', items: [{ id: 'item', label: '截图', required: true, fromTemplateId: null, images: [{ id: 'photo', fileName: '原图.png', uploadedAt: '2026-12-10', caption: '原注释', data: PNG }] }] }];
  await db.saveProjectWithImages(doc);
  const root = await navigator.storage.getDirectory();
  // OPFS 仅是隔离文件协议夹具；产品目标由实际目录选择器提供。
  const dir = await root.getDirectoryHandle('runtime-backup', { create: true });
  const target = await createDirectoryBackupTarget(dir, config.libraryId, { create: true });
  const before = await loadBackupCatalog(target);
  check('创建配置、源保存均不自动写副本', before.entries.length === 0);
  const report = await runtime.runBackupRound(target, { source: 'manual' });
  check('手动共用执行器，系统及空组元数据均成功', report.failed.length === 0 && report.written === 2);
  const catalog = await loadBackupCatalog(target);
  let writes = 0;
  const noChange = await runtime.runBackupRound({ ...target, write: async (...args) => { writes++; return target.write(...args); } }, { source: 'manual' });
  check('未变更不重新打包写盘轮换', writes === 0 && noChange.unchanged === 2);
  const opened = await openBackup(await target.read(catalog.entries.find(e => e.kind === 'project').fileName));
  const metadata = await openBackup(await target.read(catalog.entries.find(e => e.kind === 'library').fileName));
  const conflict = await db.restoreBackup(opened, { restoreDefaultPreset: true });
  check('已有同 ID 系统默认跳过且图片不覆盖', conflict.status === 'skipped' && (await db.readProjectBackupSnapshot(doc.id)).snapshot.images[0].data === PNG);
  await db.deleteProject(doc.id);
  await db.deleteProjectGroup(group.id);
  await db.deleteProjectGroup(emptyGroup.id);
  await mutateRaw(['settings'], tx => { tx.objectStore('settings').delete('defaultPreset'); tx.objectStore('settings').delete('legacyPresetOnboarding'); });
  const restored = await db.restoreBackup(opened, { restoreDefaultPreset: true });
  await db.restoreBackup(metadata, { restoreDefaultPreset: true });
  const snapshot = (await db.readProjectBackupSnapshot(doc.id)).snapshot;
  check('恢复保留原 ID、组归属、备注与原图字节', restored.status === 'restored' && snapshot.group.id === group.id && snapshot.images[0].data === PNG && snapshot.document.assets[0].items[0].images[0].caption === '原注释');
  check('没有活动系统的空组可由库级副本恢复', (await db.readLibraryBackupSnapshot()).groups.some(g => g.id === emptyGroup.id));
  check('默认预设与引导记录由副本恢复，不用内置回退冒充原设置', snapshot.defaultPreset?.preset.name === sourcePreset.name && (await db.readLibraryBackupSnapshot()).legacyPresetOnboarding?.choice === 'generic');
  await db.deleteProject(doc.id);
  const targetPreset = { ...sourcePreset, name: '目标库已有默认预设' };
  const conflictingGroup = { ...group, projectName: '目标库已有组名称' };
  await db.saveDefaultPreset(targetPreset);
  await db.saveProjectGroup(conflictingGroup);
  await mutateRaw(['settings'], tx => tx.objectStore('settings').put({ id: 'legacyPresetOnboarding', choice: 'legacy' }));
  const groupConflict = await db.restoreBackup(opened, { restoreDefaultPreset: true });
  await db.restoreBackup(metadata, { restoreDefaultPreset: true });
  const preserved = await db.readLibraryBackupSnapshot();
  check('组冲突跳过系统，元数据恢复保留已有组、默认预设及引导选择', groupConflict.status === 'skipped' && (await db.loadProject(doc.id, { migrateLegacy: false })) === null && preserved.groups.find(g => g.id === group.id).projectName === conflictingGroup.projectName && preserved.defaultPreset.preset.name === targetPreset.name && preserved.legacyPresetOnboarding.choice === 'legacy');
  await db.saveProjectGroup(group);
  await db.restoreBackup(opened, { restoreDefaultPreset: true });
  check('缺失系统恢复也不覆盖目标库已有默认预设', (await db.getDefaultPreset()).name === targetPreset.name);
  await db.saveDefaultPreset(sourcePreset);
  await mutateRaw(['settings'], tx => tx.objectStore('settings').put({ id: 'legacyPresetOnboarding', choice: 'generic' }));
  await db.deleteProject(doc.id);
  await db.deleteProjectGroup(group.id);
  await mutateRaw(['settings'], tx => tx.objectStore('settings').delete('defaultPreset'));
  const native = IDBObjectStore.prototype.add;
  IDBObjectStore.prototype.add = function(...args) { if (this.name === 'images') throw new DOMException('受控写入失败', 'QuotaExceededError'); return native.apply(this, args); };
  try { await reject('恢复图片写失败整系统回滚', () => db.restoreBackup(opened, { restoreDefaultPreset: true })); }
  finally { IDBObjectStore.prototype.add = native; }
  check('失败事务不留项目或摘要，退出计数释放', (await db.loadProject(doc.id, { migrateLegacy: false })) === null && !(await db.listProjects()).some(p => p.id === doc.id) && getPendingWriteCount() === 0);
  const afterFailure = await db.readLibraryBackupSnapshot();
  check('图片失败同时回滚组与默认预设，不留半恢复元数据', !afterFailure.groups.some(g => g.id === group.id) && afterFailure.defaultPreset === null);
  const orphan = { key: `${doc.id}:photo`, projectId: doc.id, imageId: 'photo', data: PNG };
  await mutateRaw(['images'], tx => tx.objectStore('images').put(orphan));
  await reject('真实图片主键冲突使异步请求中止整系统恢复', () => db.restoreBackup(opened, { restoreDefaultPreset: true }));
  check('原生事务 abort 后文档、摘要、组与预设均未半提交', (await db.loadProject(doc.id, { migrateLegacy: false })) === null && !(await db.listProjects()).some(p => p.id === doc.id) && !(await db.readLibraryBackupSnapshot()).groups.some(g => g.id === group.id) && (await db.readLibraryBackupSnapshot()).defaultPreset === null && await db.resolveImageData(doc.id, { id: 'photo' }) === PNG && getPendingWriteCount() === 0);
  await mutateRaw(['images'], tx => tx.objectStore('images').delete(orphan.key));
  const duplicateRestore = await Promise.all([db.restoreBackup(opened, { restoreDefaultPreset: true }), db.restoreBackup(opened, { restoreDefaultPreset: true })]);
  check('并发恢复同一系统只提交一次，另一份跳过且原图一致', duplicateRestore.filter(result => result.status === 'restored').length === 1 && duplicateRestore.filter(result => result.status === 'skipped').length === 1 && (await db.readProjectBackupSnapshot(doc.id)).snapshot.images.length === 1);
  doc.meta.systemName = '只改内容不改 updatedAt';
  await db.saveProjectWithImages(doc);
  const changed = await runtime.runBackupRound(target, { source: 'manual' });
  check('内容变更不靠 updatedAt 仍生成新代际', changed.written === 1);
  await configuration.updateBackupConfig({ directory: dir, label: dir.name });
  let clock;
  let clockId;
  const nativeTimeout = window.setTimeout;
  window.setTimeout = (callback, delay, ...args) => {
    const id = nativeTimeout.call(window, callback, delay, ...args);
    if (delay === 300000) { clock = callback; clockId = id; }
    return id;
  };
  const fireClock = () => { clearTimeout(clockId); clock(); };
  const stopService = runtime.startBackupService();
  try {
    await waitFor(() => runtime.getBackupState().config?.mode === 'manual');
    await runtime.refreshBackupState();
    check('保存目录本身不启用自动，手动模式不安排定时任务', clock === undefined && (await configuration.readBackupConfig()).mode === 'manual');
    const beforeManualTick = (await loadBackupCatalog(target)).checksum;
    doc.meta.systemName = '手动模式待备份修改';
    let editImageReads = 0;
    const nativeGet = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (...args) { if (this.name === 'images') editImageReads++; return nativeGet.apply(this, args); };
    try { await db.saveProjectWithImages(doc); await waitFor(() => getPendingWriteCount() === 0); }
    finally { IDBObjectStore.prototype.get = nativeGet; }
    check('源保存通知仅标记变更，不为每次编辑重新读取全库图片', editImageReads === 0 && runtime.getBackupState().dirty);
    await runtime.executeBackup('auto'); await runtime.waitForBackupIdle();
    await waitFor(() => getPendingWriteCount() === 0);
    check('手动模式的保存与计时回调不新增副本', (await loadBackupCatalog(target)).checksum === beforeManualTick && runtime.getBackupState().dirty);
    const nativePreferencePut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'preferences') throw new DOMException('synthetic preference quota', 'QuotaExceededError');
      return nativePreferencePut.apply(this, args);
    };
    try { await reject('自动配置保存失败明确 reject', () => runtime.setAutomaticBackup(true)); }
    finally { IDBObjectStore.prototype.put = nativePreferencePut; }
    check('启用失败保持手动实际配置，不乐观启用或安排计时器', (await configuration.readBackupConfig()).mode === 'manual' && runtime.getBackupState().config.mode === 'manual' && clock === undefined);
    await runtime.setAutomaticBackup(true);
    check('自动模式及同一真实目录句柄经独立配置读回', (await configuration.readBackupConfig()).mode === 'auto' && await (await configuration.readBackupConfig()).directory.isSameEntry(dir));
    check('仅自动模式安排五分钟任务', typeof clock === 'function');
    const staleClock = clock;
    const peer = document.createElement('iframe');
    peer.src = `${location.origin}/backup-peer`;
    const peerLoaded = new Promise(resolve => peer.onload = resolve);
    document.body.append(peer);
    await peerLoaded;
    try {
      const peerConfig = await peer.contentWindow.cases.disableAutomaticBackupFromPeer();
      await waitFor(() => runtime.getBackupState().config?.revision === peerConfig.revision);
      const filesBeforeStaleTimer = (await loadBackupCatalog(target)).checksum;
      staleClock();
      const staleResult = await runtime.executeBackup('auto');
      check('另一窗口关闭自动后旧计时回调复核持久模式，不写入、不轮换', (staleResult === null || (staleResult.stopped && staleResult.written === 0)) && (await loadBackupCatalog(target)).checksum === filesBeforeStaleTimer);
      await peer.contentWindow.cases.holdBackupLockFromPeer(config.libraryId);
      const blob = await target.read(catalog.entries.find(entry => entry.kind === 'library').fileName);
      let settled = false;
      const queuedCommit = commitBackup(target, { manifest: metadata.manifest, blob });
      void queuedCommit.then(() => { settled = true; }, () => { settled = true; });
      await new Promise(resolve => nativeTimeout(resolve, 100));
      check('另一页面持有真实 Web Lock 时副本提交等待，不抢锁改写账本', !settled && (await loadBackupCatalog(target)).checksum === filesBeforeStaleTimer);
      peer.remove();
      const resumed = await queuedCommit;
      check('持锁页面销毁后浏览器释放锁，等待任务读回原副本且不新增轮换', resumed.status === 'unchanged' && resumed.catalog.checksum === filesBeforeStaleTimer && resumed.warnings.length === 0);
    } finally { peer.remove(); }
    await runtime.setAutomaticBackup(true);
    await waitFor(() => getPendingWriteCount() === 0);
    fireClock(); await runtime.waitForBackupIdle();
    await waitFor(() => !runtime.getBackupState().dirty);
    check('自动计时执行真实快照及磁盘提交，成功时间持久化', runtime.getBackupState().report?.failed.length === 0 && runtime.getBackupState().report?.written === 1 && (await configuration.readBackupConfig()).lastSuccess > 0);
    let releaseFileWrite;
    let fileWriteReached;
    const fileWriteGate = new Promise(resolve => releaseFileWrite = resolve);
    const reachedFileWrite = new Promise(resolve => fileWriteReached = resolve);
    const nativeCreateWritable = FileSystemFileHandle.prototype.createWritable;
    let heldOneWrite = false;
    FileSystemFileHandle.prototype.createWritable = async function (...args) {
      if (!heldOneWrite && this.name.startsWith('backup-')) {
        heldOneWrite = true; fileWriteReached(); await fileWriteGate;
      }
      return nativeCreateWritable.apply(this, args);
    };
    try {
      doc.meta.systemName = '已捕获快照的修改'; await db.saveProjectWithImages(doc);
      const inFlight = runtime.executeBackup('manual');
      await reachedFileWrite;
      doc.meta.systemName = '副本提交期间新保存的修改'; await db.saveProjectWithImages(doc);
      releaseFileWrite();
      await inFlight;
      await runtime.refreshBackupState();
      check('提交期间源有新保存时仍保持 dirty，不把旧快照冒充最新副本', runtime.getBackupState().dirty && runtime.getBackupState().report?.written === 1);
      await runtime.executeBackup('manual'); await runtime.refreshBackupState();
      check('补备份后新保存内容读回一致，dirty 才能清除', !runtime.getBackupState().dirty && (await openBackup(await target.read((await loadBackupCatalog(target)).entries.find(e => e.projectId === doc.id).fileName))).manifest.project.document.meta.systemName === doc.meta.systemName);
    } finally { releaseFileWrite(); FileSystemFileHandle.prototype.createWritable = nativeCreateWritable; }
    const beforeFailedBackup = (await loadBackupCatalog(target)).checksum;
    FileSystemFileHandle.prototype.createWritable = async function (...args) {
      if (this.name.startsWith('backup-')) throw new DOMException('synthetic backup quota', 'QuotaExceededError');
      return nativeCreateWritable.apply(this, args);
    };
    try {
      doc.meta.systemName = '副本写入失败仍须标脏'; await db.saveProjectWithImages(doc);
      const failedBackup = await runtime.executeBackup('manual'); await runtime.refreshBackupState();
      check('副本保存失败后 dirty 保留，历史有效账本不被轮换', failedBackup.failed.length > 0 && runtime.getBackupState().dirty && (await loadBackupCatalog(target)).checksum === beforeFailedBackup);
      check('后台状态核对不清除最近备份失败原因与整轮结果', Boolean(runtime.getBackupState().error?.includes('synthetic backup quota')) && runtime.getBackupState().message.includes('已验证') && runtime.getBackupState().report === failedBackup);
    } finally { FileSystemFileHandle.prototype.createWritable = nativeCreateWritable; }
    await runtime.executeBackup('manual'); await runtime.refreshBackupState();
    check('副本保存失败后可重试，真实新副本校验后才清除 dirty', !runtime.getBackupState().dirty);
    const lastSuccess = (await configuration.readBackupConfig()).lastSuccess;
    group.projectName = '关闭开关期间的库级变更'; await db.saveProjectGroup(group);
    doc.meta.systemName = '下一队列不应自动开始'; await db.saveProjectWithImages(doc);
    const other = db.createProjectDocument({ systemName: '独立正常系统' }); await db.saveProject(other);
    let lifecycleNotifications = 0;
    const unsubscribeLifecycle = runtime.subscribeBackupState(() => lifecycleNotifications++);
    runtime.allowBackupExit();
    check('用户确认退出后立即同步放行状态，不遗留主进程旧门禁', !runtime.backupBlocksUpdate() && lifecycleNotifications === 1);
    runtime.resumeBackupScheduling();
    check('关闭或重启取消时立即恢复未备份提醒与调度', runtime.backupBlocksUpdate() && lifecycleNotifications === 2);
    unsubscribeLifecycle();
    let writesOnStop = 0;
    let sourceNotifications = 0;
    const unsubscribeWrites = subscribeSuccessfulWrites(() => sourceNotifications++);
    const stopped = await runtime.runBackupRound({ ...target, write: async (...args) => {
      writesOnStop++; await runtime.setAutomaticBackup(false); return target.write(...args);
    } }, { source: 'auto', canContinue: async () => (await configuration.readBackupConfig()).mode === 'auto' });
    unsubscribeWrites();
    check('提交中关闭自动只完成当前一个有效副本，不启动后续系统', stopped.stopped && stopped.written === 1 && writesOnStop === 1 && (await configuration.readBackupConfig()).mode === 'manual');
    check('副本文件提交不伪装为源数据保存，关闭不抹掉最近成功时间', sourceNotifications === 0 && (await configuration.readBackupConfig()).lastSuccess === lastSuccess);
    const manual = await runtime.runBackupRound(target, { source: 'manual', canContinue: async () => false });
    check('自动关闭不影响已经发起的手动任务，独立系统继续提交', !manual.stopped && manual.failed.length === 0 && manual.written === 2);
    let reads = 0;
    const publicFailure = await runtime.runBackupRound({ ...target, readCatalog: async () => { reads++; throw new DOMException('目录权限失效', 'NotAllowedError'); } }, { source: 'manual' });
    check('公共权限故障整轮停止，不逐个系统反复尝试', publicFailure.stopped && publicFailure.failed.length === 1 && reads === 1);
    const bad = { id: 'damaged-synthetic', assets: null, categories: [] };
    const nativeDb = await new Promise((resolve, reject) => {
      const r = indexedDB.open('evidence-collector-db'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
    });
    const tx = nativeDb.transaction('projects', 'readwrite'); tx.objectStore('projects').put(bad);
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); }); nativeDb.close();
    other.meta.systemName = '坏系统之后仍有正常变更'; await db.saveProject(other);
    const independent = await runtime.runBackupRound(target, { source: 'manual' });
    check('单个坏系统不阻断其他正常系统，也不误报整轮成功', independent.failed.length === 1 && !independent.stopped && independent.written === 1 && independent.failed[0].id === 'damaged-synthetic');
    check('关闭开关不会删除旧的有效副本', (await loadBackupCatalog(target)).entries.some(e => e.kind === 'project' && e.projectId === doc.id));
  } finally { stopService(); window.setTimeout = nativeTimeout; }
  // 最后一个引用可能来自第二次挂载，不能只由首次挂载的 cleanup 负责释放。
  const stopFirst = runtime.startBackupService();
  const stopLast = runtime.startBackupService();
  await runtime.refreshBackupState();
  await waitFor(() => getPendingWriteCount() === 0);
  let afterStopNotifications = 0;
  const unsubscribeAfterStop = runtime.subscribeBackupState(() => afterStopNotifications++);
  stopFirst(); stopFirst(); // cleanup 必须幂等，不能提前释放其他挂载者的引用。
  stopLast();
  await db.saveProject(doc);
  await waitFor(() => getPendingWriteCount() === 0);
  check('多引用服务由最后卸载者清理订阅，卸载后源保存不再触发旧服务', afterStopNotifications === 0);
  unsubscribeAfterStop();
  const backupBeforeRecovery = (await loadBackupCatalog(target)).checksum;
  const clearDb = await new Promise((resolve, reject) => {
    const r = indexedDB.open('evidence-collector-db'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
  });
  const clearTx = clearDb.transaction(Array.from(clearDb.objectStoreNames), 'readwrite');
  for (const name of clearDb.objectStoreNames) clearTx.objectStore(name).clear();
  await new Promise((resolve, reject) => { clearTx.oncomplete = resolve; clearTx.onabort = () => reject(clearTx.error); }); clearDb.close();
  markLibraryHistory();
  check('无明确已提交操作时历史空库阻止自动写入', (await inspectStorageHistory()) !== null);
  check('主动清空最后一项后可记录合法空库，不造成下次启动误拦', await inspectStorageHistory(true) === null && await inspectStorageHistory() === null);
  markLibraryHistory();
  await new Promise((resolve, reject) => { const r = indexedDB.deleteDatabase('evidence-collector-db'); r.onsuccess = resolve; r.onerror = () => reject(r.error); r.onblocked = () => reject(new Error('恢复后仍有连接未释放')); });
  check('引擎清库之后历史标记阻止普通入口静默重建', (await inspectStorageHistory()) !== null);
  await db.restoreBackup(opened, { restoreDefaultPreset: true });
  check('启动保护状态仍可经正式恢复事务重建并读回原图', await inspectStorageHistory() === null && (await db.readProjectBackupSnapshot(doc.id)).snapshot.images[0].data === PNG);
  check('恢复与清库不改动既有副本账本或轮换文件', (await loadBackupCatalog(target)).checksum === backupBeforeRecovery);
  await reject('未知配置版本不能当首次启动', () => configuration.validateBackupConfig({ version: 99, mode: 'auto' }));
  return { results };
}
