import { listBackupProjectIds, readLibraryBackupSnapshot, readProjectBackupSnapshot } from './db';
import { buildLibraryBackup, buildProjectBackup, libraryBackupSignature, projectBackupSignature } from './backupFormat';
import { commitBackup, loadBackupCatalog, verifyBackupEntry, type BackupTarget } from './backupRepository';
import { chooseBackupTarget, getBackupTarget, publishBackupChange, readBackupConfig, subscribeBackupConfig, updateBackupConfig, type BackupConfig } from './backupConfig';
import { hasPendingWrites, subscribeSuccessfulWrites, trackWrite } from './pendingWrites';
import { inspectStorageHistory } from './storageHistory';
import { recordError } from './errorLog';

export const AUTO_BACKUP_INTERVAL_MS = 5 * 60 * 1000;
export interface BackupRoundReport {
  written: number; unchanged: number; archived: number;
  failed: Array<{ id: string; reason: string }>;
  warnings: string[]; stopped: boolean;
}
interface RoundOptions {
  source: 'manual' | 'auto';
  canContinue?: () => Promise<boolean>;
  onProgress?: (message: string) => void;
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const commonTargetError = (error: unknown) => error instanceof DOMException && ['NotAllowedError', 'SecurityError', 'QuotaExceededError', 'NotFoundError', 'InvalidStateError'].includes(error.name)
  || /磁盘|权限|目录|目标|空间|ENOSPC|EACCES|ENOENT|EPERM|失效|账本|index|catalog/i.test(message(error));

/** 两种模式只有一个执行器；锁覆盖快照到提交整轮，单个副本仍由仓库完成读回和轮换。 */
export async function runBackupRound(target: BackupTarget, options: RoundOptions): Promise<BackupRoundReport> {
  if (!navigator.locks) throw new Error('当前环境缺少安全备份锁。');
  return navigator.locks.request(`evidence-backup-round:${target.libraryId}`, async () => {
    const report: BackupRoundReport = { written: 0, unchanged: 0, archived: 0, failed: [], warnings: [], stopped: false };
    const ids = await listBackupProjectIds();
    for (const id of [null, ...ids]) {
      if (options.source === 'auto' && options.canContinue && !await options.canContinue()) { report.stopped = true; break; }
      options.onProgress?.(id ? `正在核对系统 ${id}` : '正在核对项目组与默认预设');
      let signature: string;
      let build: () => ReturnType<typeof buildLibraryBackup>;
      // 源读取失败按系统隔离；不能把一次坏请求当作整个目标失效。
      try {
        const identity = { libraryId: target.libraryId, generationId: crypto.randomUUID(), createdAt: Date.now(), appVersion: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'unknown' };
        if (id === null) {
          const snapshot = await readLibraryBackupSnapshot();
          signature = await libraryBackupSignature(snapshot);
          build = () => buildLibraryBackup(snapshot, identity);
        } else {
          const result = await readProjectBackupSnapshot(id);
          if (result.status === 'archived') { report.archived++; continue; }
          signature = await projectBackupSignature(result.snapshot);
          build = () => buildProjectBackup(result.snapshot, identity);
        }
      } catch (error) { report.failed.push({ id: id ?? '库级元数据', reason: message(error) }); continue; }
      try {
        const catalog = await loadBackupCatalog(target);
        const prior = catalog.entries.find(entry => entry.projectId === id && entry.kind === (id === null ? 'library' : 'project'));
        if (prior?.signature === signature) {
          // 签名相同也须确认当前磁盘副本仍完整；不重新压缩源快照。
          try {
            await verifyBackupEntry(target, prior);
            report.unchanged++; continue;
          } catch (error) { if (commonTargetError(error)) throw error; }
        }
        const built = await build();
        if (options.source === 'auto' && options.canContinue && !await options.canContinue()) { report.stopped = true; break; }
        options.onProgress?.(id ? `正在写入并读回系统 ${id}` : '正在写入并读回库级元数据');
        const committed = await trackWrite(commitBackup(target, built), false);
        report[committed.status === 'written' ? 'written' : 'unchanged']++;
        report.warnings.push(...committed.warnings);
      } catch (error) {
        report.failed.push({ id: id ?? '库级元数据', reason: message(error) });
        if (commonTargetError(error)) { report.stopped = true; break; }
      }
    }
    return report;
  });
}

export interface BackupServiceState {
  config: BackupConfig | null; busy: boolean; dirty: boolean;
  message: string; error: string | null; report: BackupRoundReport | null;
}
let state: BackupServiceState = { config: null, busy: false, dirty: true, message: '正在读取备份设置', error: null, report: null };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;
let active: Promise<BackupRoundReport | null> | null = null;
let references = 0;
let stopServiceResources: (() => void) | undefined;
let changeEpoch = 0;
let auditEpoch = 0;
let suspended = false;
function emit(patch: Partial<BackupServiceState>): void {
  state = { ...state, ...patch }; for (const listener of listeners) listener();
}
export function getBackupState(): BackupServiceState { return state; }
export function subscribeBackupState(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function backupNeedsExitReminder(): boolean { return state.busy || (state.config?.mode === 'auto' && state.dirty); }
export function backupBlocksUpdate(): boolean { return state.busy || (!suspended && state.config?.mode === 'auto' && state.dirty); }
export async function waitForBackupIdle(): Promise<void> { if (active) await active; }
export function allowBackupExit(): void { suspended = true; if (timer) clearTimeout(timer); timer = undefined; emit({}); }
export function resumeBackupScheduling(): void { suspended = false; emit({}); schedule(); }

async function audit(target: BackupTarget): Promise<boolean> {
  const catalog = await loadBackupCatalog(target);
  const metadata = await readLibraryBackupSnapshot();
  const library = catalog.entries.find(e => e.kind === 'library');
  if (!library || library.signature !== await libraryBackupSignature(metadata)) return true;
  await verifyBackupEntry(target, library);
  for (const id of await listBackupProjectIds()) {
    const snapshot = await readProjectBackupSnapshot(id);
    if (snapshot.status === 'archived') continue;
    const prior = catalog.entries.find(e => e.kind === 'project' && e.projectId === id);
    if (!prior || prior.signature !== await projectBackupSignature(snapshot.snapshot)) return true;
    await verifyBackupEntry(target, prior);
  }
  return false;
}
export async function refreshBackupState(): Promise<void> {
  const generation = ++auditEpoch;
  try {
    const config = await readBackupConfig();
    if (generation !== auditEpoch) return;
    emit({ config, error: state.report?.failed.length ? state.error : null });
    // 不在后台请求权限，更不创建任何目标文件。
    const target = await getBackupTarget(config);
    const dirty = target ? await audit(target) : true;
    if (generation !== auditEpoch) return;
    emit({ dirty, message: state.busy || state.report ? state.message : config.mode === 'manual' ? '手动模式，仅点击立即备份时执行' : '自动模式，有变更时约每五分钟空闲备份' });
  } catch (error) {
    if (generation === auditEpoch) emit({ error: message(error), dirty: true });
  } finally { schedule(); }
}
function schedule(): void {
  if (!references || suspended || state.config?.mode !== 'auto') {
    if (timer) clearTimeout(timer); timer = undefined; return;
  }
  if (timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    if (hasPendingWrites() || active) { schedule(); return; }
    void executeBackup('auto');
  }, AUTO_BACKUP_INTERVAL_MS);
}
export async function setAutomaticBackup(enabled: boolean): Promise<void> {
  try {
    if (enabled) {
      const config = await readBackupConfig();
      let target = await getBackupTarget(config, true);
      if (!target) target = await chooseBackupTarget();
      if (!target) { emit({ error: '已取消目录选择，自动备份保持关闭。' }); return; }
      await loadBackupCatalog(target);
    }
    const config = await updateBackupConfig({ mode: enabled ? 'auto' : 'manual' });
    emit({ config, error: null, message: !enabled && state.busy ? '已切换手动，当前副本正在安全收尾' : enabled ? '自动模式已开启，约五分钟后核对变更' : '手动模式，仅点击立即备份时执行' });
    schedule();
  } catch (error) {
    emit({ error: message(error) });
    // 失败时不乐观更新开关；重新读取实际配置。
    try { emit({ config: await readBackupConfig() }); } catch { /* 保留错误，不伪造默认配置。 */ }
    throw error;
  }
}
export async function executeBackup(source: 'manual' | 'auto' = 'manual'): Promise<BackupRoundReport | null> {
  if (active) return active;
  auditEpoch++;
  emit({ busy: true, error: null, report: null, message: '正在准备独立备份' });
  active = (async () => {
    const startedEpoch = changeEpoch;
    try {
      const config = await readBackupConfig();
      if (source === 'auto' && (config.mode !== 'auto' || suspended)) return null;
      let target = await getBackupTarget(config, source === 'manual');
      if (!target && source === 'manual') target = await chooseBackupTarget();
      if (!target) { if (source === 'manual') emit({ error: '尚未选择备份目录，未生成副本。' }); return null; }
      emit({ message: '正在等待安全备份锁' });
      publishBackupChange();
      const report = await runBackupRound(target, {
        source,
        canContinue: async () => {
          const current = await readBackupConfig();
          return references > 0 && !suspended && current.mode === 'auto' && current.revision === config.revision;
        },
        onProgress: message => emit({ message }),
      });
      if (!report.failed.length && !report.stopped && !report.warnings.length && (await readBackupConfig()).revision === config.revision) {
        const config = await updateBackupConfig({ lastSuccess: Date.now() });
        emit({ config });
      }
      emit({ report, dirty: changeEpoch !== startedEpoch || report.stopped || report.failed.length > 0,
        message: `已验证 ${report.written} 份新副本，${report.unchanged} 份未变更，跳过 ${report.archived} 个归档系统${report.stopped ? '；本轮已停止' : ''}`,
        error: report.failed.length ? report.failed.map(item => `${item.id}：${item.reason}`).join('；') : null });
      return report;
    } catch (error) {
      emit({ error: message(error), dirty: true });
      recordError({ type: 'manual', message: message(error), context: 'backup:round' });
      return null;
    } finally { active = null; emit({ busy: false }); publishBackupChange(); schedule(); }
  })();
  return active;
}
/** 独立于设置弹窗；StrictMode 重挂载只保留一套订阅与调度。 */
export function startBackupService(): () => void {
  references++;
  if (references === 1) {
    let live = true;
    const changed = () => {
      // 仅已提交的用户操作可确认空库是主动清空；普通启动不能据空库抹掉历史。
      void trackWrite(inspectStorageHistory(true), false).then(reason => {
        if (live && reason) { emit({ error: reason }); recordError({ type: 'manual', message: reason, context: 'backup:history' }); }
      });
      publishBackupChange(true);
    };
    const unsubWrites = subscribeSuccessfulWrites(changed);
    const unsubConfig = subscribeBackupConfig(sourceChanged => {
      changeEpoch++; auditEpoch++; emit({ dirty: true });
      // 保存只标脏；在实际备份轮次或重新进入页面时核对，避免每次编辑都读取整库照片。
      if (sourceChanged) { schedule(); return; }
      if (!active) void refreshBackupState();
    });
    const visible = () => { if (document.visibilityState === 'visible') void refreshBackupState(); };
    document.addEventListener('visibilitychange', visible);
    stopServiceResources = () => {
      live = false; auditEpoch++;
      unsubWrites(); unsubConfig(); document.removeEventListener('visibilitychange', visible);
      if (timer) clearTimeout(timer); timer = undefined;
    };
    void refreshBackupState();
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    references--;
    if (references) return;
    stopServiceResources?.(); stopServiceResources = undefined;
  };
}
