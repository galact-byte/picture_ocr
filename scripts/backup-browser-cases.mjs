import * as db from '../src/utils/db';
import { DEFAULT_PRESET } from '../src/utils/preset';
import * as backup from '../src/utils/backupFormat';
import JSZip from 'jszip';
import { createDirectoryBackupTarget, commitBackup, loadBackupCatalog } from '../src/utils/backupRepository';
import { openArchive, sha256Hex } from '../src/utils/archiveFormat';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
const request = r => new Promise((resolve, reject) => {
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
});
const completed = tx => new Promise((resolve, reject) => {
  tx.oncomplete = resolve;
  tx.onabort = () => reject(tx.error || new Error('事务中止'));
});

export async function run() {
  const results = [];
  const check = (name, ok) => results.push({ name, ok: !!ok });
  const test = async (name, fn) => {
    console.info(`开始备份用例：${name}`);
    try { await fn(); } catch (error) { check(`${name}: ${error.message}`, false); }
  };
  const rejects = async (name, fn, pattern) => {
    try { await fn(); check(name, false); } catch (error) { check(name, !pattern || pattern.test(error.message)); }
  };
  if (typeof db.readProjectBackupSnapshot !== 'function') {
    check('提供不迁移、不写回的同事务备份快照入口', false);
    return { results };
  }
  const group = db.createProjectGroup({ projectName: '原项目组' });
  group.id = 'snapshot-group';
  await db.saveProjectGroup(group);
  const doc = db.createProjectDocument({ systemName: '快照系统' }, group.id);
  doc.id = 'snapshot-system';
  const image = { id: 'image', fileName: '原图.png', caption: '原注释', uploadedAt: '2026-12-10', data: PNG };
  doc.assets = [{ id: 'asset', name: '原资产', categoryId: doc.categories[0].id, items: [{ id: 'item', label: '原检查项', required: true, fromTemplateId: null, images: [image] }] }];
  await db.saveProjectWithImages(doc);
  const mutate = async fn => {
    const conn = await request(indexedDB.open('evidence-collector-db'));
    const tx = conn.transaction(['projects', 'projectGroups', 'images', 'settings'], 'readwrite');
    fn(tx);
    await completed(tx);
    conn.close();
  };
  const rawDump = async () => {
    const conn = await request(indexedDB.open('evidence-collector-db'));
    const tx = conn.transaction(['projects', 'projectGroups', 'images', 'settings'], 'readonly');
    const reads = [...tx.objectStoreNames].map(name => tx.objectStore(name).getAll());
    await completed(tx);
    const value = JSON.stringify(reads.map(r => r.result));
    conn.close();
    return value;
  };
  await test('完整与无预设快照', async () => {
    const before = await rawDump();
    const modes = [];
    const native = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(stores, mode, ...rest) {
      modes.push({ stores: Array.from(typeof stores === 'string' ? [stores] : stores), mode });
      return native.call(this, stores, mode, ...rest);
    };
    let value;
    try { value = await db.readProjectBackupSnapshot(doc.id); }
    finally { IDBDatabase.prototype.transaction = native; }
    check('一次只读事务覆盖文档、图片、组与设置', modes.length === 1 && modes[0].mode === 'readonly' && ['projects', 'images', 'projectGroups', 'settings'].every(s => modes[0].stores.includes(s)));
    const s = value.snapshot;
    check('保留完整原文档、组归属、原图字节及不存在的默认预设', value.status === 'ready' && s.document.id === doc.id && s.document.assets[0].items[0].images[0].caption === image.caption && s.group.id === group.id && s.images[0].data === PNG && s.defaultPreset === null);
    check('快照未改动任何原始记录', await rawDump() === before);
  });
  await db.saveDefaultPreset({ ...DEFAULT_PRESET, name: '用户实际默认预设' });
  await test('真实设置和旧内联图片', async () => {
    await mutate(tx => tx.objectStore('projects').put(doc));
    const value = await db.readProjectBackupSnapshot(doc.id);
    check('旧内联图片不搬迁且保留原始字段', value.status === 'ready' && value.snapshot.document.assets[0].items[0].images[0].data === PNG && value.snapshot.images.length === 1);
    check('包含真实默认预设而非回退值', value.snapshot.defaultPreset.preset.name === '用户实际默认预设');
  });
  await test('无图片系统', async () => {
    const empty = db.createProjectDocument({ systemName: '新系统' });
    await db.saveProject(empty);
    const value = await db.readProjectBackupSnapshot(empty.id);
    check('无图片系统也可建立完整快照', value.status === 'ready' && value.snapshot.images.length === 0 && value.snapshot.group === null);
  });
  await test('独立系统备份格式与完整性', async () => {
    const { snapshot } = await db.readProjectBackupSnapshot(doc.id);
    const identity = { libraryId: crypto.randomUUID(), generationId: crypto.randomUUID(), createdAt: 1000, appVersion: 'test' };
    await rejects('超过目标文件层长度上限的库身份在打包前拒绝', () => backup.buildProjectBackup(snapshot, { ...identity, libraryId: 'a'.repeat(65) }));
    await rejects('超过目标文件层长度上限的代际在打包前拒绝', () => backup.buildProjectBackup(snapshot, { ...identity, generationId: 'a'.repeat(65) }));
    const built = await backup.buildProjectBackup(snapshot, identity);
    const opened = await backup.openBackup(built.blob);
    check('系统副本保留原 ID、时间、检查项、注释、组与实际预设', opened.manifest.kind === 'project' && opened.manifest.project.document.id === doc.id && opened.manifest.project.document.createdAt === doc.createdAt && opened.manifest.project.document.assets[0].items[0].images[0].caption === image.caption && opened.manifest.project.group.id === group.id && opened.manifest.project.defaultPreset.preset.name === '用户实际默认预设');
    check('图片只保存一份字节且恢复可读', opened.images.length === 1 && opened.images[0].data === PNG && opened.manifest.project.document.assets[0].items[0].images[0].data === undefined);
    check('副本兼容现有普通数据包结构', (await openArchive(built.blob)).packageManifest.meta.systemName === doc.meta.systemName);
    check('内容签名不受生成时间和代际影响', built.signature === (await backup.buildProjectBackup(snapshot, { ...identity, createdAt: 2000, generationId: crypto.randomUUID() })).signature);
    const changed = structuredClone(snapshot);
    changed.document.assets[0].items[0].images[0].caption = '仅修改注释';
    check('仅文档变更也改变内容签名', built.signature !== (await backup.buildProjectBackup(changed, identity)).signature);
    const noPreset = await backup.openBackup((await backup.buildProjectBackup({ ...snapshot, defaultPreset: null }, identity)).blob);
    check('未保存默认预设被明确保留为不存在', noPreset.manifest.project.defaultPreset === null);
    const alter = async (file, mutate) => {
      const zip = await JSZip.loadAsync(built.blob);
      const value = JSON.parse(await zip.file(file).async('string'));
      mutate(value);
      zip.file(file, JSON.stringify(value));
      return zip.generateAsync({ type: 'blob' });
    };
    for (const mutate of [value => { value.project.document.meta.systemName = '篡改名称'; }, value => { value.project.group.projectName = '篡改项目组'; }, value => { value.project.defaultPreset = null; }]) {
      await rejects('只改文档、归属或预设也必须校验失败', async () => backup.openBackup(await alter('backup.json', mutate)));
    }
    await rejects('普通数据包的结构被改动也必须失败', async () => backup.openBackup(await alter('manifest.json', value => { value.meta.systemName = '篡改导入名称'; })));
    await rejects('未知版本不得当作空配置或普通备份', async () => backup.openBackup(await alter('backup.json', value => { value.version = 99; })));
    const missing = await JSZip.loadAsync(built.blob);
    for (const entry of missing.file(/^images\//)) missing.remove(entry.name);
    await rejects('ZIP 缺图不能显示为可恢复副本', async () => backup.openBackup(await missing.generateAsync({ type: 'blob' })));
    const corrupt = await JSZip.loadAsync(built.blob);
    const imagePath = Object.keys(corrupt.files).find(path => path.startsWith('images/') && !corrupt.files[path].dir);
    corrupt.file(imagePath, new Uint8Array([1, 2, 3]));
    await rejects('ZIP 图片字节被改动不能通过校验', async () => backup.openBackup(await corrupt.generateAsync({ type: 'blob' })));
    const malformed = await JSZip.loadAsync(built.blob);
    const manifest = JSON.parse(await malformed.file('backup.json').async('string'));
    manifest.project.document.assets[0].items[0].required = 'invalid';
    delete manifest.checksum;
    manifest.checksum = await sha256Hex(new TextEncoder().encode(JSON.stringify(manifest)));
    malformed.file('backup.json', JSON.stringify(manifest));
    await rejects('即使重算摘要也不能接收无效文档结构', async () => backup.openBackup(await malformed.generateAsync({ type: 'blob' })));
    await rejects('图片集合缺失时不能生成缺图副本', () => backup.buildProjectBackup({ ...snapshot, images: [] }, identity));
    await rejects('组归属缺失不能生成伪造副本', () => backup.buildProjectBackup({ ...snapshot, group: null }, identity));
    await rejects('超限尺寸在解压前拒绝（注入尺寸，不分配大文件）', () => backup.openBackup({ size: backup.MAX_BACKUP_BYTES + 1 }), /大小无效/);
    await rejects('空文件在解压前拒绝', () => backup.openBackup(new Blob()), /大小无效/);
    await rejects('备份身份不得携带文件系统路径', () => backup.buildProjectBackup(snapshot, { ...identity, libraryId: '../escape' }), /身份/);
    const unexpected = await JSZip.loadAsync(built.blob);
    unexpected.file('用户额外放入的内容.txt', '不可被备份轮换代管');
    await rejects('夹带额外文件的系统 ZIP 不能进入自动轮换', async () => backup.openBackup(await unexpected.generateAsync({ type: 'blob' })), /非预期文件/);
  });
  await test('库级元数据与空组', async () => {
    const emptyGroup = db.createProjectGroup({ projectName: '没有系统的空组' });
    await db.saveProjectGroup(emptyGroup);
    await mutate(tx => tx.objectStore('settings').put({ id: 'legacyPresetOnboarding', choice: 'generic' }));
    const before = await rawDump();
    const metadata = await db.readLibraryBackupSnapshot();
    check('库级快照包含空组与真实引导记录且不写原库', metadata.groups.some(entry => entry.id === emptyGroup.id) && metadata.legacyPresetOnboarding.choice === 'generic' && await rawDump() === before);
    const identity = { libraryId: crypto.randomUUID(), generationId: crypto.randomUUID(), createdAt: 1000, appVersion: 'test' };
    const built = await backup.buildLibraryBackup(metadata, identity);
    const opened = await backup.openBackup(built.blob);
    check('元数据副本无需活动系统也能恢复全部组与预设', opened.manifest.kind === 'library' && opened.manifest.metadata.groups.length === metadata.groups.length && opened.manifest.metadata.defaultPreset.preset.name === '用户实际默认预设' && opened.images.length === 0);
    const absent = await backup.openBackup((await backup.buildLibraryBackup({ groups: [], defaultPreset: null, legacyPresetOnboarding: null }, identity)).blob);
    check('空库元数据明确区分没有组和没有默认预设', absent.manifest.metadata.groups.length === 0 && absent.manifest.metadata.defaultPreset === null);
    await rejects('坏组或重复组不得伪装为合法元数据', () => backup.buildLibraryBackup({ ...metadata, groups: [group, group] }, identity));
  });
  await test('独立目录落盘、读回与安全轮换', async () => {
    // 仅用隔离 profile 的合成文件系统验证文件协议；不是生产备份位置。
    const root = await navigator.storage.getDirectory();
    const libraryId = crypto.randomUUID();
    const directory = await root.getDirectoryHandle(`backup-${libraryId}`, { create: true });
    const target = await createDirectoryBackupTarget(directory, libraryId, { create: true });
    const snapshot = { groups: [group], defaultPreset: null, legacyPresetOnboarding: null };
    const make = (revision) => backup.buildLibraryBackup({ ...snapshot, groups: [{ ...group, projectName: `项目${revision}` }] }, { libraryId, generationId: crypto.randomUUID(), createdAt: revision * 1000, appVersion: 'test' });
    const first = await make(1);
    await commitBackup(target, first);
    const firstCatalog = await loadBackupCatalog(target);
    check('落盘后重新读回并登记有效副本', firstCatalog.entries.length === 1 && (await backup.openBackup(await target.read(firstCatalog.entries[0].fileName))).manifest.checksum === first.manifest.checksum);
    const unchanged = await commitBackup(target, await backup.buildLibraryBackup({ ...snapshot, groups: [{ ...group, projectName: '项目1' }] }, { libraryId, generationId: crypto.randomUUID(), createdAt: 1500, appVersion: 'test' }));
    check('内容未变不生成新文件或轮换', unchanged.status === 'unchanged' && (await loadBackupCatalog(target)).entries.length === 1);
    const userFile = await directory.getFileHandle('用户自己保存的文件.txt', { create: true });
    const userWriter = await userFile.createWritable();
    await userWriter.write('必须保留');
    await userWriter.close();
    const brokenRead = { ...target, read: async () => new Blob(['broken']) };
    const failedRead = await make(2);
    await rejects('读回失败不替换最后一份好副本', () => commitBackup(brokenRead, failedRead));
    check('失败后原目录索引未变', JSON.stringify(await loadBackupCatalog(target)) === JSON.stringify(firstCatalog));
    const brokenWrite = { ...target, write: async () => { throw new Error('模拟磁盘满'); } };
    const second = await make(2);
    await rejects('写盘失败不登记成功或删除旧副本', () => commitBackup(brokenWrite, second));
    await commitBackup(target, second);
    const two = await loadBackupCatalog(target);
    check('前两份有效版本均保留', two.entries.length === 2 && await target.exists(firstCatalog.entries[0].fileName));
    const third = await make(3);
    const failedIndex = { ...target, writeCatalog: async () => { throw new Error('模拟目录账本写入失败'); } };
    await rejects('账本提交失败也不能开始删除旧版本', () => commitBackup(failedIndex, third));
    check('账本失败保留两份原有效副本', JSON.stringify(await loadBackupCatalog(target)) === JSON.stringify(two) && await target.exists(firstCatalog.entries[0].fileName));
    const fourth = await make(4);
    await commitBackup(target, fourth);
    const rotated = await loadBackupCatalog(target);
    check('第三份有效副本完成后才轮换最早版本', rotated.entries.length === 2 && !await target.exists(firstCatalog.entries[0].fileName) && rotated.entries[0].generationId === fourth.manifest.generationId);
    check('未登记的文件和失败中间产物均不自动删除', await (await userFile.getFile()).text() === '必须保留' && await target.exists(`backup-${libraryId}-${third.manifest.generationId}.zip`));
    await rejects('另一库不能接管已有备份目录', () => createDirectoryBackupTarget(directory, crypto.randomUUID(), { create: true }));
    const foreign = await root.getDirectoryHandle(`foreign-${libraryId}`, { create: true });
    const foreignFile = await foreign.getFileHandle('原有内容.txt', { create: true });
    const foreignWriter = await foreignFile.createWritable(); await foreignWriter.write('原有'); await foreignWriter.close();
    await rejects('没有身份标记的非空目录不得自动接管', () => createDirectoryBackupTarget(foreign, libraryId, { create: true }));
    await rejects('同名副本不得覆盖', () => target.write(rotated.entries[0].fileName, new Blob(['错误内容'])), /已存在/);
    check('拒绝覆盖后原副本仍可校验', (await backup.openBackup(await target.read(rotated.entries[0].fileName))).manifest.checksum === fourth.manifest.checksum);
    await rejects('文件名不能路径穿越', () => target.write('../越界.zip', first.blob), /文件名/);
    const { snapshot: projectSnapshot } = await db.readProjectBackupSnapshot(doc.id);
    await commitBackup(target, await backup.buildProjectBackup(projectSnapshot, { libraryId, generationId: crypto.randomUUID(), createdAt: 4500, appVersion: 'test' }));
    const mixed = await loadBackupCatalog(target);
    check('系统与库级元数据分别保留历史，互不轮换', mixed.entries.filter(entry => entry.kind === 'project').length === 1 && mixed.entries.filter(entry => entry.kind === 'library').length === 2);
    const damagedOld = await directory.getFileHandle(rotated.entries[0].fileName);
    const damageWriter = await damagedOld.createWritable(); await damageWriter.write('损坏的旧副本'); await damageWriter.close();
    const repairedHistory = await commitBackup(target, await make(5));
    check('坏旧副本不阻断新副本，也不自动删除坏文件或最后一份好副本', repairedHistory.status === 'written' && repairedHistory.warnings.length > 0 && await target.exists(rotated.entries[0].fileName) && await target.exists(two.entries[0].fileName));
    const noRemove = { ...target, remove: async () => { throw new Error('模拟删除被拒绝'); } };
    const cleanupResult = await commitBackup(noRemove, await make(6));
    check('轮换删除失败明确警告额外占用，新副本仍可用', cleanupResult.status === 'written' && cleanupResult.warnings.some(value => value.includes('未能轮换')) && await target.exists(two.entries[0].fileName));
    const concurrent = await make(7);
    const both = await Promise.all([commitBackup(target, concurrent), commitBackup(target, concurrent)]);
    check('同库并发提交经锁串行，第二次不重复写入和轮换', both.filter(value => value.status === 'written').length === 1 && both.filter(value => value.status === 'unchanged').length === 1);
    const replacedBeforeDelete = cleanupResult.catalog.entries[0];
    const changedAfterVerification = {
      ...target,
      async writeCatalog(catalog, checksum) {
        await target.writeCatalog(catalog, checksum);
        const handle = await directory.getFileHandle(replacedBeforeDelete.fileName);
        const writer = await handle.createWritable();
        await writer.write('用户在轮换期间替换的内容'); await writer.close();
      },
    };
    const lateChange = await commitBackup(changedAfterVerification, await make(8));
    check('删除前再次核验，不能删掉校验后已被替换的文件', await target.exists(replacedBeforeDelete.fileName) && lateChange.warnings.some(value => value.includes('未能轮换')));
    const markerHandle = await directory.getFileHandle('library.json');
    const originalMarker = await (await markerHandle.getFile()).text();
    const markerWriter = await markerHandle.createWritable();
    await markerWriter.write(JSON.stringify({ format: 'evidence-backup-directory', version: 99, libraryId })); await markerWriter.close();
    await rejects('未知目录身份版本不能被接管或自动重置', () => createDirectoryBackupTarget(directory, libraryId, { create: true }), /不属于/);
    await rejects('目标建立后身份变化也必须阻止删除', () => target.remove(two.entries[0].fileName), /不属于/);
    const restoreMarker = await markerHandle.createWritable(); await restoreMarker.write(originalMarker); await restoreMarker.close();
    await directory.removeEntry('index.json');
    await rejects('已有身份却缺失账本不能重新初始化为空', () => createDirectoryBackupTarget(directory, libraryId, { create: true }));
    const corruptIndex = await directory.getFileHandle('index.json', { create: true });
    const indexWriter = await corruptIndex.createWritable(); await indexWriter.write('{broken'); await indexWriter.close();
    await rejects('损坏目录账本不得当作首次空目录', () => loadBackupCatalog(target));
    await root.removeEntry(directory.name, { recursive: true });
    await root.removeEntry(foreign.name, { recursive: true });
  });
  const nativeGet = IDBObjectStore.prototype.get;
  const substitute = async (store, key, value, fn) => {
    IDBObjectStore.prototype.get = function(k) {
      const r = nativeGet.call(this, k);
      if (this.name === store && k === key) r.addEventListener('success', () => Object.defineProperty(r, 'result', { value }));
      return r;
    };
    try { await fn(); } finally { IDBObjectStore.prototype.get = nativeGet; }
  };
  await test('归档前置判断', async () => {
    const archived = { ...doc, archive: { archivedAt: 1, fileName: 'archive.zip', locationLabel: '目录', imageCount: 1, imageBytes: 70, fingerprint: 'a'.repeat(64) } };
    let imageReads = 0;
    IDBObjectStore.prototype.get = function(k) {
      if (this.name === 'images') imageReads++;
      const r = nativeGet.call(this, k);
      if (this.name === 'projects' && k === doc.id) r.addEventListener('success', () => Object.defineProperty(r, 'result', { value: archived }));
      return r;
    };
    try {
      const value = await db.readProjectBackupSnapshot(doc.id);
      check('已归档系统不读图片、不生成新快照', value.status === 'archived' && imageReads === 0);
    } finally { IDBObjectStore.prototype.get = nativeGet; }
    for (const archive of [{ archivedAt: 1 }, false, 'invalid']) {
      await substitute('projects', doc.id, { ...doc, archive }, () => rejects('无效归档标记必须失败而非当未归档', () => db.readProjectBackupSnapshot(doc.id)));
    }
  });
  await test('坏记录逐系统隔离', async () => {
    const before = await rawDump();
    for (const value of [null, 42, [], {}, { ...doc, assets: [null] }, { ...doc, id: 'wrong-id' }, { ...doc, assets: [{ ...doc.assets[0], items: [{ ...doc.assets[0].items[0], images: [image, image] }] }] }]) {
      await substitute('projects', doc.id, value, () => rejects('坏文档不能变成空白成功快照', () => db.readProjectBackupSnapshot(doc.id)));
    }
    await substitute('projectGroups', group.id, undefined, () => rejects('原组记录缺失不能伪造归属', () => db.readProjectBackupSnapshot(doc.id)));
    await substitute('settings', 'defaultPreset', { id: 'defaultPreset', preset: {} }, () => rejects('坏默认预设不能退回通用模板', () => db.readProjectBackupSnapshot(doc.id)));
    // 去掉内联字节后验证独立图片表缺失/坏结构。
    await db.saveProjectWithImages(doc);
    for (const value of [undefined, null, { data: PNG }, { key: `${doc.id}:image`, projectId: 'other', imageId: 'image', data: PNG }]) {
      await substitute('images', `${doc.id}:image`, value, () => rejects('缺图或错属图片使该系统失败', () => db.readProjectBackupSnapshot(doc.id)));
    }
    check('正常系统在坏记录后仍可读取', (await db.readProjectBackupSnapshot(doc.id)).status === 'ready');
    // 文档改为引用形态是本测试主动保存的结果；快照读取没有写入。
    await mutate(tx => tx.objectStore('projects').put(doc));
    check('异常读取未删除、修复或改写原始记录', await rawDump() === before);
  });
  await test('同事务并发保存', async () => {
    await db.saveProjectWithImages(doc);
    let concurrent;
    let queued = false;
    IDBObjectStore.prototype.get = function(k) {
      const r = nativeGet.call(this, k);
      if (!queued && this.name === 'projects' && k === doc.id) {
        queued = true;
        r.addEventListener('success', () => {
          concurrent = mutate(tx => {
            tx.objectStore('projects').put({ ...doc, meta: { ...doc.meta, systemName: '下一代系统' } });
            tx.objectStore('projectGroups').put({ ...group, projectName: '下一代项目组' });
            tx.objectStore('settings').put({ id: 'defaultPreset', preset: { ...DEFAULT_PRESET, name: '下一代预设' } });
            tx.objectStore('images').delete(`${doc.id}:image`);
          });
        });
      }
      return r;
    };
    let value;
    try { value = await db.readProjectBackupSnapshot(doc.id); }
    finally { IDBObjectStore.prototype.get = nativeGet; }
    await concurrent;
    check('并发写入不混合两代文档、图片、组、预设', value.status === 'ready' && value.snapshot.document.meta.systemName === '快照系统' && value.snapshot.group.projectName === '原项目组' && value.snapshot.defaultPreset.preset.name === '用户实际默认预设' && value.snapshot.images[0].data === PNG);
  });
  await test('事务中止安全失败并能重试', async () => {
    IDBObjectStore.prototype.get = function(k) {
      const r = nativeGet.call(this, k);
      if (this.name === 'projects') this.transaction.abort();
      return r;
    };
    try { await rejects('读取事务中止不能返回空快照', () => db.readProjectBackupSnapshot(doc.id)); }
    finally { IDBObjectStore.prototype.get = nativeGet; }
    check('中止释放连接，后续快照可完成', (await db.readProjectBackupSnapshot(doc.id)).status === 'ready');
  });
  await test('不存在数据库不创建、不升级', async () => {
    await request(indexedDB.deleteDatabase('evidence-collector-db'));
    await rejects('不存在的库不能建立空白成功快照', () => db.readProjectBackupSnapshot(doc.id));
    check('只读备份入口没有创建空数据库', !(await indexedDB.databases()).some(d => d.name === 'evidence-collector-db'));
    const r = indexedDB.open('evidence-collector-db', 3);
    r.onupgradeneeded = () => r.result.createObjectStore('projects', { keyPath: 'id' });
    const conn = await request(r);
    const tx = conn.transaction('projects', 'readwrite');
    tx.objectStore('projects').put({ ...doc, groupId: null });
    await completed(tx);
    conn.close();
    const value = await db.readProjectBackupSnapshot(doc.id);
    check('旧库内联图可读且不补表、不升级', value.status === 'ready' && value.snapshot.images[0].data === PNG && value.snapshot.defaultPreset === null && (await indexedDB.databases()).find(d => d.name === 'evidence-collector-db').version === 3);
  });
  return { results };
}
