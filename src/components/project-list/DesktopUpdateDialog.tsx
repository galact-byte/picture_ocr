import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { allowBackupExit, getBackupState, subscribeBackupState } from '../../utils/backupService';
import { BUTTON_PRIMARY, BUTTON_SECONDARY, DIALOG_BODY, DIALOG_CLOSE, DIALOG_FOOTER, DIALOG_HEADER, DIALOG_OVERLAY, DIALOG_PANEL, DIALOG_TITLE } from '../dialogStyles';
import { formatBytes } from '../../utils/storageEstimate';

interface DesktopUpdateDialogProps {
  state: DesktopUpdateState | null;
  busy: boolean;
  error: string;
  lastResult: { message: string; logPath: string } | null;
  onClose: () => void;
  onAction: (action: 'check' | 'download' | 'cancel' | 'install') => Promise<void>;
}

const DesktopUpdateDialog: React.FC<DesktopUpdateDialogProps> = ({ state, busy, error, lastResult, onClose, onAction }) => {
  const backup = useSyncExternalStore(subscribeBackupState, getBackupState);
  const [acceptUnbacked, setAcceptUnbacked] = useState(false);
  const unbacked = backup.config?.mode === 'auto' && backup.dirty;
  const containerRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  const installing = state?.status === 'installing';
  const installingRef = useRef(installing);
  closeRef.current = onClose;
  installingRef.current = installing;
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const buttons = () => [...container.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    buttons()[0]?.focus();
    const focus = (event: FocusEvent) => { if (event.target instanceof Node && !container.contains(event.target)) (buttons()[0] ?? container).focus(); };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!installingRef.current) closeRef.current(); }
      if (event.key === 'Tab') {
        const available = buttons(); const first = available[0], last = available[available.length - 1];
        if (!first) { event.preventDefault(); container.focus(); }
        else if (!container.contains(document.activeElement) || (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
          event.preventDefault(); (event.shiftKey ? last : first).focus();
        }
      }
    };
    document.addEventListener('focusin', focus);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('focusin', focus);
      document.removeEventListener('keydown', key, true);
      if (previous?.isConnected && previous.getClientRects().length) previous.focus();
    };
  }, []);
  const active = state?.status === 'checking' || state?.status === 'downloading' || installing;
  return (
    <div ref={containerRef} tabIndex={-1} data-desktop-update-dialog role="dialog" aria-modal="true" aria-labelledby="desktop-update-title"
      className={`${DIALOG_OVERLAY} !z-[70]`} onClick={() => { if (!installing) onClose(); }}>
      <div className={`${DIALOG_PANEL} max-w-lg`} onClick={event => event.stopPropagation()}>
        <div className={`${DIALOG_HEADER} items-center`}>
          <h2 id="desktop-update-title" className={DIALOG_TITLE}>客户端更新</h2>
          <button type="button" onClick={onClose} disabled={installing} className={DIALOG_CLOSE} aria-label="关闭更新窗口">
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 6l12 12M18 6L6 18" /></svg>
          </button>
        </div>
        <div className={`${DIALOG_BODY} max-h-[65vh]`}>
          <div className="space-y-4 text-sm leading-6 text-[#647084]">
            <p>当前版本：{state?.currentVersion ?? __APP_VERSION__}{state?.version && <>　新版本：{state.version}</>}</p>
            <p role="status" aria-live="polite">{state?.message ?? '正在读取更新状态…'}</p>
            {state?.status === 'downloading' && state.size !== undefined && state.transferred !== undefined && <div>
              <div role="progressbar" aria-label="更新下载进度" aria-valuenow={state.transferred} aria-valuemin={0} aria-valuemax={state.size} className="h-2 w-full overflow-hidden rounded-full bg-[#efece6]">
                <div className="h-full rounded-full bg-[#0f766e]" style={{ width: `${Math.floor(state.transferred / state.size * 100)}%` }} />
              </div>
              <p className="tabular-nums">{formatBytes(state.transferred)} / {formatBytes(state.size)}（{Math.floor(state.transferred / state.size * 100)}%）</p>
            </div>}
            {state?.status === 'available' && state.size !== undefined && <p>下载大小：{formatBytes(state.size)}</p>}
            {state?.status === 'ready' && <p>{state.host === 'hosted-web' ? '刷新已部署的新版本，不清除本站项目和图片。其他页面须先保存并返回首页。' : state.host === 'local-web' ? '重启本地服务并刷新原地址，只替换发行程序文件，不更改项目和图片。旧程序保留为备份。' : '重启安装只替换客户端程序，不更改数据目录。旧版程序将保留为备份。'}</p>}
            {state?.status === 'ready' && busy && <p role="status">请等待照片保存完成，并结束首页其他操作后重试安装。活动手机采集也须先结束。</p>}
            {state?.status === 'ready' && backup.busy && <p role="status">正在提交独立副本，请等待读回校验完成后再安装。</p>}
            {state?.status === 'ready' && unbacked && <label className="flex min-h-11 items-start gap-2"><input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-emerald-700" checked={acceptUnbacked} onChange={event => setAcceptUnbacked(event.target.checked)} /><span>存在未备份变更。本次不自动补备份，仍继续重启安装。</span></label>}
            {error && <p role="alert" className="text-[#c53030]">{error}</p>}
            {lastResult && <div><p>{lastResult.message}</p><p className="break-all">更新日志：{lastResult.logPath}</p></div>}
          </div>
        </div>
        <div className={DIALOG_FOOTER}>
          <button type="button" onClick={onClose} disabled={installing} className={BUTTON_SECONDARY}>{state?.status === 'ready' ? '稍后安装' : '关闭'}</button>
          {state?.status === 'downloading' && <button type="button" className={BUTTON_SECONDARY} onClick={() => void onAction('cancel')}>取消下载</button>}
          {state?.status === 'available' && <button type="button" className={BUTTON_PRIMARY} onClick={() => void onAction('download')}>下载更新</button>}
          {state?.status === 'ready' && <button type="button" className={BUTTON_PRIMARY} disabled={busy || backup.busy || (unbacked && !acceptUnbacked)} onClick={() => { allowBackupExit(); void onAction('install'); }}>{state.host === 'hosted-web' ? '刷新并安装' : '重启并安装'}</button>}
          {!active && state?.status !== 'available' && state?.status !== 'ready' && state?.status !== 'unsupported' && <button type="button" className={BUTTON_PRIMARY} onClick={() => void onAction('check')}>重新检查</button>}
        </div>
      </div>
    </div>
  );
};
export default DesktopUpdateDialog;
