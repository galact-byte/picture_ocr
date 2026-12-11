import { createDesktopBackupTarget, createDirectoryBackupTarget, type BackupTarget } from './backupRepository';

export interface BackupConfig {
  version: 1;
  libraryId: string;
  mode: 'manual' | 'auto';
  revision: number;
  directory?: FileSystemDirectoryHandle;
  label?: string;
  lastSuccess?: number;
}
const ID_KEY = 'evidence-backup-library-id-v1';
const DB = 'evidence-backup-config';
const KEY = 'configuration';
const listeners = new Set<(sourceChanged: boolean) => void>();
let channel: BroadcastChannel | null = null;

export function validateBackupConfig(value: unknown): asserts value is BackupConfig {
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1
    || !('libraryId' in value) || typeof value.libraryId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(value.libraryId)
    || !('mode' in value) || typeof value.mode !== 'string' || !['manual', 'auto'].includes(value.mode)
    || Object.keys(value).some(key => !['version', 'libraryId', 'mode', 'revision', 'directory', 'label', 'lastSuccess'].includes(key))
    || !('revision' in value) || !Number.isSafeInteger(value.revision) || Number(value.revision) < 0
    || ('label' in value && typeof value.label !== 'string')
    || ('lastSuccess' in value && (typeof value.lastSuccess !== 'number' || !Number.isFinite(value.lastSuccess) || value.lastSuccess < 0))
    || ('directory' in value && (typeof FileSystemDirectoryHandle === 'undefined' || !(value.directory instanceof FileSystemDirectoryHandle) || value.directory.kind !== 'directory'))) {
    throw new Error('备份配置损坏或版本不受支持；已暂停自动备份，请保留磁盘副本。');
  }
}
function libraryId(): string {
  let id = localStorage.getItem(ID_KEY);
  if (id === null) { id = crypto.randomUUID(); localStorage.setItem(ID_KEY, id); }
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Error('备份库身份损坏，不能建立新账本。');
  return id;
}
async function connection(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    let settled = false;
    const fail = (error: unknown) => { if (!settled) { settled = true; clearTimeout(timer); reject(error); } };
    const timer = setTimeout(() => fail(new Error('备份配置打开超时，请保留副本并重试。')), 15000);
    r.onupgradeneeded = () => { if (settled) r.transaction?.abort(); else r.result.createObjectStore('preferences'); };
    r.onerror = () => fail(r.error);
    r.onsuccess = () => { if (settled) r.result.close(); else { settled = true; clearTimeout(timer); resolve(r.result); } };
    r.onblocked = () => fail(new Error('备份配置被其他页面占用，请关闭旧页面后重试。'));
  });
}
async function webConfig(next?: BackupConfig, expected?: number): Promise<BackupConfig> {
  const db = await connection();
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    try { tx = db.transaction('preferences', next ? 'readwrite' : 'readonly'); }
    catch (error) { db.close(); reject(error); return; }
    const timer = setTimeout(() => { try { tx.abort(); } catch { /* 以真实终态结算。 */ } }, 15000);
    const store = tx.objectStore('preferences');
    const r = store.get(KEY);
    let config: BackupConfig;
    let failure: unknown;
    r.onsuccess = () => {
      try {
        config = r.result === undefined ? { version: 1, libraryId: libraryId(), mode: 'manual', revision: 0 } : r.result;
        validateBackupConfig(config);
        if (config.libraryId !== libraryId()) throw new Error('备份配置与库身份不一致，已停止操作。');
        if (next) {
          if (config.revision !== expected) throw new Error('备份设置已在其他窗口改变，请重试。');
          config = next; store.put(next, KEY);
        }
      } catch (error) { failure = error; tx.abort(); }
    };
    tx.oncomplete = () => { clearTimeout(timer); db.close(); resolve(config); };
    tx.onabort = () => { clearTimeout(timer); db.close(); reject(failure || tx.error || new Error('备份配置保存失败')); };
  });
}
export async function readBackupConfig(): Promise<BackupConfig> {
  if (!window.evidenceBackup) return webConfig();
  const id = libraryId();
  const config = await window.evidenceBackup.readPreferences(id);
  validateBackupConfig(config);
  if (config.libraryId !== id) throw new Error('备份配置与库身份不一致，已停止操作。');
  return config;
}
export async function updateBackupConfig(patch: Partial<Pick<BackupConfig, 'mode' | 'directory' | 'label' | 'lastSuccess'>>): Promise<BackupConfig> {
  if (!navigator.locks) throw new Error('当前浏览器不支持安全备份锁。');
  const result = await navigator.locks.request('evidence-backup-configuration', async () => {
    const before = await readBackupConfig();
    const next = { ...before, ...patch, revision: before.revision + 1 };
    validateBackupConfig(next);
    if (window.evidenceBackup) {
      const persisted = await window.evidenceBackup.writePreferences(next.libraryId, next, before.revision);
      validateBackupConfig(persisted);
      if (JSON.stringify(persisted) !== JSON.stringify(next)) throw new Error('备份设置读回不一致。');
      return persisted;
    }
    return webConfig(next, before.revision);
  });
  publishBackupChange();
  return result;
}
export function publishBackupChange(sourceChanged = false): void {
  for (const listener of listeners) listener(sourceChanged);
  getChannel()?.postMessage(sourceChanged ? 'source' : 'changed');
  if (!listeners.size) { channel?.close(); channel = null; }
}
function getChannel(): BroadcastChannel | null {
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('evidence-backup-state');
    channel.onmessage = event => { for (const listener of listeners) listener(event.data === 'source'); };
  }
  return channel;
}
export function subscribeBackupConfig(listener: (sourceChanged: boolean) => void): () => void {
  listeners.add(listener); getChannel();
  return () => { listeners.delete(listener); if (!listeners.size) { channel?.close(); channel = null; } };
}

type PermissionHandle = FileSystemDirectoryHandle & {
  queryPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission(options: { mode: 'readwrite' }): Promise<PermissionState>;
  resolve(possibleDescendant: FileSystemHandle): Promise<string[] | null>;
};
export async function getBackupTarget(config: BackupConfig, authorize = false): Promise<BackupTarget | null> {
  const bridge = window.evidenceBackup;
  if (bridge) {
    const choice = await bridge.getDirectory(config.libraryId);
    if (choice && choice.libraryId !== config.libraryId) throw new Error('备份目录与当前库身份不一致。');
    return choice ? createDesktopBackupTarget(choice) : null;
  }
  if (!config.directory) return null;
  const dir = config.directory as PermissionHandle;
  let permission = await dir.queryPermission({ mode: 'readwrite' });
  if (permission !== 'granted' && authorize) permission = await dir.requestPermission({ mode: 'readwrite' });
  if (permission !== 'granted') throw new DOMException('备份目录权限已失效，请点击重新授权。', 'NotAllowedError');
  return createDirectoryBackupTarget(dir, config.libraryId);
}
export async function chooseBackupTarget(): Promise<BackupTarget | null> {
  const config = await readBackupConfig();
  const bridge = window.evidenceBackup;
  if (bridge) {
    const choice = await bridge.chooseDirectory(config.libraryId);
    if (!choice) return null;
    if (choice.libraryId !== config.libraryId) throw new Error('备份目录与当前库身份不一致。');
    await updateBackupConfig({ label: choice.label });
    return createDesktopBackupTarget(choice);
  }
  const picker = (window as Window & { showDirectoryPicker?: (options: { id: string; mode: string }) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
  if (!picker) throw new Error('当前浏览器不支持外部目录备份，请使用 Chrome 或 Edge。');
  let selected: FileSystemDirectoryHandle;
  try { selected = await picker({ id: 'evidence-backup', mode: 'readwrite' }); }
  catch (error) { if (error instanceof DOMException && error.name === 'AbortError') return null; throw error; }
  // 浏览器不提供任意绝对路径；拒绝已授权且可辨识的数据目录，不把 OPFS 当成外部备份。
  if (selected.name === 'IndexedDB' || selected.name.endsWith('.leveldb') || selected.name.endsWith('.blob')) throw new Error('不能把备份放进浏览器数据库目录。');
  for (const name of ['IndexedDB', 'CURRENT', 'data-location.json']) {
    let found = false;
    try { await selected.getDirectoryHandle(name); found = true; } catch (error) { if (!(error instanceof DOMException && ['NotFoundError', 'TypeMismatchError'].includes(error.name))) throw error; }
    if (!found) try { await selected.getFileHandle(name); found = true; } catch (error) { if (!(error instanceof DOMException && ['NotFoundError', 'TypeMismatchError'].includes(error.name))) throw error; }
    if (found) throw new Error('所选目录包含应用数据或数据库文件，请选择独立目录。');
  }
  if (config.directory) {
    const previous = config.directory as PermissionHandle;
    const same = await previous.isSameEntry(selected);
    if (!same && (await previous.resolve(selected) !== null || await (selected as PermissionHandle).resolve(previous) !== null)) {
      throw new Error('新位置与现有备份目录重叠，请选择独立目录。');
    }
    if (same) return getBackupTarget(config, true);
  }
  const directory = await selected.getDirectoryHandle(`证据采集备份-${config.libraryId}`, { create: true });
  const target = await createDirectoryBackupTarget(directory, config.libraryId, { create: true });
  await updateBackupConfig({ directory, label: directory.name });
  return target;
}
