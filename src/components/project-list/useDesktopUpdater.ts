import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { backupBlocksUpdate, resumeBackupScheduling } from '../../utils/backupService';
import { getPendingWriteCount } from '../../utils/pendingWrites';

export function useDesktopUpdater(busy: boolean) {
  const bridge = window.evidenceUpdater;
  const [state, setState] = useState<DesktopUpdateState | null>(null);
  const [open, setOpen] = useState(false);
  const [actionError, setActionError] = useState('');
  const [lastResult, setLastResult] = useState<{ message: string; logPath: string } | null>(null);
  const [pendingWrites, setPendingWrites] = useState(getPendingWriteCount);
  const busyRef = useRef(true);
  const mountedRef = useRef(false);
  const actionRef = useRef(false);
  useLayoutEffect(() => { busyRef.current = busy; }, [busy]);
  useEffect(() => {
    if (!bridge) return;
    mountedRef.current = true;
    let received = false;
    const unsubscribe = bridge.onState(next => { received = true; setState(next); setActionError(''); });
    const unsubscribeReadiness = bridge.onReadinessRequest(() => mountedRef.current && !busyRef.current
      && !backupBlocksUpdate() && getPendingWriteCount() === 0 && ['', '#', '#/'].includes(location.hash)
      && !document.querySelector('[role="dialog"]:not([data-desktop-update-dialog])'));
    void bridge.getState().then(next => { if (mountedRef.current && !received) setState(next); }).catch(() => {
      if (mountedRef.current) setActionError('无法查询桌面更新状态，请重新打开窗口。');
    });
    void bridge.lastResult().then(result => { if (mountedRef.current) setLastResult(result); }).catch(() => {});
    const timer = setInterval(() => setPendingWrites(getPendingWriteCount()), 250);
    return () => {
      mountedRef.current = false; busyRef.current = true;
      clearInterval(timer); unsubscribe(); unsubscribeReadiness();
    };
  }, [bridge]);
  const act = useCallback(async (action: 'check' | 'download' | 'cancel' | 'install') => {
    if (!bridge || (actionRef.current && action !== 'cancel')) return;
    if (action === 'cancel') { await bridge.cancel().catch(() => { if (mountedRef.current) setActionError('取消下载失败，请重试。'); }); return; }
    actionRef.current = true; setActionError('');
    try { await bridge[action](); }
    catch (error) { if (action === 'install') resumeBackupScheduling(); if (mountedRef.current) setActionError(error instanceof Error ? error.message : '更新操作失败，请重试。'); }
    finally { actionRef.current = false; }
  }, [bridge]);
  const show = useCallback(() => {
    setOpen(true);
    if (state?.status === 'idle') void act('check');
  }, [state?.status, act]);
  return { enabled: !!bridge, state, open, show, close: () => setOpen(false), act, actionError, lastResult,
    installing: state?.status === 'installing', busy: busy || pendingWrites > 0 };
}
