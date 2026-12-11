import { useEffect, useRef } from 'react';
import { useConfirmDialog } from '../components/ConfirmDialog';
import { allowBackupExit, backupBlocksUpdate, backupNeedsExitReminder, getBackupState, resumeBackupScheduling, subscribeBackupState, waitForBackupIdle } from '../utils/backupService';
import { hasPendingWrites, waitForPendingWrites } from '../utils/pendingWrites';
import { reportCriticalError } from '../utils/errorLog';

export function useBackupLifecycle() {
  const { confirm, dialog } = useConfirmDialog();
  const asking = useRef(false);
  useEffect(() => {
    const bridge = window.evidenceBackup;
    const report = () => {
      const state = getBackupState();
      bridge?.reportExitState({ busy: state.busy, dirty: !state.busy && backupBlocksUpdate() });
    };
    const unsubscribe = subscribeBackupState(report);
    report();
    const unsubscribeCancelled = bridge?.onCloseCancelled(() => resumeBackupScheduling());
    const unsubscribeClose = bridge?.onCloseRequest(() => {
      if (asking.current) return;
      asking.current = true;
      void (async () => {
        try {
          if (backupNeedsExitReminder()) {
            const ok = await confirm({ title: getBackupState().busy ? '等待副本安全收尾' : '存在未备份变更', message: getBackupState().busy ? '正在提交的副本需要完成读回校验后才能关闭。自动队列将停止后续系统，已主动发起的手动任务会继续完成；未备份的最新修改可能不在副本中。' : '最新修改已由原保存流程保护，但还没有写入独立副本。本次不自动补备份，是否仍要退出？', confirmText: getBackupState().busy ? '安全收尾后退出' : '仍要退出', cancelText: '取消' });
            if (!ok) return;
          }
          allowBackupExit();
          await waitForBackupIdle();
          await waitForPendingWrites();
          report();
          if (hasPendingWrites()) throw new Error('仍有未保存修改，请稍后关闭。');
          await bridge?.closeAfterReminder();
        } catch (error) { resumeBackupScheduling(); reportCriticalError({ type: 'manual', message: error instanceof Error ? error.message : String(error), context: 'backup:close' }); }
        finally { asking.current = false; }
      })();
    });
    const unload = (event: BeforeUnloadEvent) => {
      if (backupBlocksUpdate()) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', unload);
    return () => { unsubscribe(); unsubscribeClose?.(); unsubscribeCancelled?.(); window.removeEventListener('beforeunload', unload); };
  }, [confirm]);
  return dialog;
}
