import React, { useState, useSyncExternalStore } from 'react';
import { chooseBackupTarget, getBackupTarget, readBackupConfig } from '../utils/backupConfig';
import { executeBackup, getBackupState, refreshBackupState, setAutomaticBackup, subscribeBackupState } from '../utils/backupService';
import { BUTTON_PRIMARY, BUTTON_SECONDARY } from './dialogStyles';
import { BackupRestorePanel } from './BackupRestorePanel';

export const BackupSettingsSection: React.FC<{ onRestoreBusyChange?: (busy: boolean) => void }> = ({ onRestoreBusyChange }) => {
  const state = useSyncExternalStore(subscribeBackupState, getBackupState);
  const [changing, setChanging] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = async (action: () => Promise<unknown>) => {
    if (changing) return;
    setChanging(true); setError(null);
    try { await action(); } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setChanging(false); }
  };
  return <section aria-label="独立目录备份" className="mt-5 space-y-3 border-t border-slate-200 pt-5">
    <h3 className="font-semibold text-slate-800">独立目录备份</h3>
    <label className="flex min-h-11 items-center gap-3 text-sm font-medium text-slate-800">
      <input type="checkbox" role="switch" aria-label="自动备份" className="h-5 w-5 accent-emerald-700" checked={state.config?.mode === 'auto'} disabled={changing || restoring || !state.config} onChange={event => { void act(() => setAutomaticBackup(event.target.checked)); }} />
      自动备份
    </label>
    <p role="status" aria-live="polite" className="text-sm text-slate-700">{state.message}</p>
    <dl className="space-y-1 text-sm text-slate-600">
      <div className="flex gap-2"><dt className="shrink-0">保存位置</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{state.config?.label || '尚未选择独立目录'}</dd></div>
      <div className="flex gap-2"><dt className="shrink-0">最近整轮成功</dt><dd>{state.config?.lastSuccess ? new Date(state.config.lastSuccess).toLocaleString() : '尚未完成'}</dd></div>
      <div><dt className="sr-only">变更状态</dt><dd>{state.dirty ? '存在未备份或尚待核对的变更' : '已核对当前未归档系统与库级元数据'}</dd></div>
    </dl>
    <div className="flex flex-wrap gap-2">
      <button type="button" className={`${BUTTON_SECONDARY} min-h-11`} disabled={changing || restoring || state.busy} onClick={() => void act(async () => { await chooseBackupTarget(); await refreshBackupState(); })}>选择备份目录</button>
      <button type="button" className={`${BUTTON_SECONDARY} min-h-11`} disabled={changing || restoring || state.busy || !state.config} onClick={() => void act(async () => { await getBackupTarget(await readBackupConfig(), true); await refreshBackupState(); })}>重新授权</button>
      <button type="button" className={`${BUTTON_PRIMARY} min-h-11`} disabled={changing || restoring || state.busy || !state.config} onClick={() => void act(() => executeBackup('manual'))}>{state.busy ? '正在备份…' : '立即备份'}</button>
    </div>
    {(error || state.error) && <p role="alert" className="text-sm text-red-700 [overflow-wrap:anywhere]">{error || state.error}</p>}
    {state.report?.warnings.length ? <ul role="status" className="space-y-1 text-sm text-amber-800 [overflow-wrap:anywhere]">{state.report.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul> : null}
    <p className="text-xs leading-relaxed text-slate-500">每个系统及库级元数据各保留最近两份已校验副本。已归档系统不读取照片、不新增副本，旧副本保留。建议选择另一块磁盘；同盘副本不能抵御整盘损坏，异步备份存在时间窗口。Web 仅能检查已授权目录，无法判断所有桌面数据路径。</p>
    <BackupRestorePanel disabled={changing || state.busy} onBusyChange={value => { setRestoring(value); onRestoreBusyChange?.(value); }} />
  </section>;
};
