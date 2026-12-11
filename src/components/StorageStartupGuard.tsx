import React, { useEffect, useState } from 'react';
import { inspectStorageHistory } from '../utils/storageHistory';
import { listBackupProjectIds, readLibraryBackupSnapshot, readProjectBackupSnapshot } from '../utils/db';
import { recordError } from '../utils/errorLog';
import { startBackupService } from '../utils/backupService';
import { BackupRestorePanel } from './BackupRestorePanel';
import { BUTTON_SECONDARY } from './dialogStyles';
import { useBackupLifecycle } from '../hooks/useBackupLifecycle';

const ProtectedContent: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  useEffect(() => startBackupService(), []);
  const dialog = useBackupLifecycle();
  return <>{children}{dialog}</>;
};
export const StorageStartupGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [checking, setChecking] = useState(true);
  const [reason, setReason] = useState<string | null>(null);
  const [desktopRecovery, setDesktopRecovery] = useState<{ from: string; to: string } | null>(null);
  const [completionError, setCompletionError] = useState('');
  const [restoring, setRestoring] = useState(false);
  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const recovery = await window.evidenceData?.getBackupRecovery?.();
        if (!current) return;
        if (recovery) { setDesktopRecovery(recovery); setReason('原数据库未打开。请在所选全新目录中从有效副本恢复，完成后重启。'); }
        else {
          const warning = await inspectStorageHistory();
          if (!current) return;
          setReason(warning);
          if (!warning && window.evidenceData) {
            try {
              const info = await window.evidenceData.getLocation();
              if (info.backup?.preserve === false && Date.now() - info.backup.createdAt >= 7 * 86400000) {
                // 到期才逐系统验证文档、图片和库级元数据，不以打开库或列表成功代替完整读回。
                await readLibraryBackupSnapshot();
                for (const id of await listBackupProjectIds()) await readProjectBackupSnapshot(id);
                if (!current) return;
                const result = await window.evidenceData.confirmMigrationRead();
                if (result.error) throw new Error(result.error);
              }
            } catch (error) {
              recordError({ type: 'manual', message: `迁移旧文件未清理：${error instanceof Error ? error.message : String(error)}`, context: 'storage:migrationRead' });
            }
          }
        }
      } catch (error) { if (current) setReason(`存储检查失败：${error instanceof Error ? error.message : String(error)}`); }
      finally { if (current) setChecking(false); }
    })();
    return () => { current = false; };
  }, []);
  if (checking) return <main className="flex min-h-screen items-center justify-center bg-[#faf9f5] p-6"><p role="status" className="text-sm text-[#5c5850]">正在检查存储状态…</p></main>;
  if (!reason) return <ProtectedContent>{children}</ProtectedContent>;
  return <main className="min-h-screen bg-[#faf9f5] px-4 py-8 text-[#3d3a34]">
    <div className="mx-auto max-w-2xl space-y-4 rounded-lg border border-[#e6e2da] bg-white p-4 sm:p-6">
      <h1 className="text-lg font-semibold">存储保护与备份恢复</h1>
      <p role="alert" className="text-sm leading-relaxed text-red-800 [overflow-wrap:anywhere]">{reason}</p>
      {desktopRecovery ? <dl className="space-y-2 text-sm text-[#5c5850] [overflow-wrap:anywhere]"><div><dt className="font-medium">保留的原目录</dt><dd>{desktopRecovery.from}</dd></div><div><dt className="font-medium">本次恢复目录</dt><dd>{desktopRecovery.to}</dd></div></dl> : <p className="text-sm leading-relaxed text-[#6e6a61]">浏览器引擎可能已重建本地数据库，页面不能阻止或撤回引擎删除。独立磁盘副本不受同一数据库重建影响；没有副本的数据无法凭空恢复。若站点全部存储都被清除，历史标记也可能丢失。</p>}
      <BackupRestorePanel onBusyChange={setRestoring} completionLabel={desktopRecovery ? '完成并重启' : '完成并刷新'} onRestored={async () => {
        try {
          if (desktopRecovery && window.evidenceData) {
            await window.evidenceData.completeBackupRecovery();
            await window.evidenceData.relaunch();
          } else window.location.reload();
        } catch (error) { setCompletionError(`结束恢复失败，已恢复数据仍保留：${error instanceof Error ? error.message : String(error)}`); }
      }} />
      {completionError && <p role="alert" className="text-sm text-red-700">{completionError}</p>}
      <button type="button" className={`${BUTTON_SECONDARY} min-h-11`} disabled={restoring} onClick={() => window.location.reload()}>重新检查</button>
    </div>
  </main>;
};
