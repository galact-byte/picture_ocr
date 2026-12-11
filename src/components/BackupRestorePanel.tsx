import React, { useRef, useState } from 'react';
import { openBackup, type BackupManifest } from '../utils/backupFormat';
import { restoreBackup } from '../utils/db';
import { hasPendingWrites } from '../utils/pendingWrites';
import { useConfirmDialog } from './ConfirmDialog';
import { BUTTON_PRIMARY, BUTTON_SECONDARY } from './dialogStyles';

interface BackupRestorePanelProps { onRestored?: () => void | Promise<void>; completionLabel?: string; disabled?: boolean; onBusyChange?: (busy: boolean) => void }
interface Candidate { file: File; manifest: BackupManifest; selected: boolean; imageCount: number }

export const BackupRestorePanel: React.FC<BackupRestorePanelProps> = ({ onRestored, completionLabel = '完成并刷新', disabled = false, onBusyChange }) => {
  const filesRef = useRef<HTMLInputElement>(null);
  const directoryRef = useRef<HTMLInputElement>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [restorePreset, setRestorePreset] = useState(true);
  const [errors, setErrors] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<string[]>([]);
  const [canFinish, setCanFinish] = useState(false);
  const active = useRef(false);
  const setWorking = (value: boolean) => { active.current = value; setBusy(value); onBusyChange?.(value); };
  const { confirm, dialog } = useConfirmDialog();
  const inspect = async (files: FileList | null) => {
    if (!files || disabled || active.current) return;
    setWorking(true); setErrors([]); setOutcomes([]); setCandidates([]); setCanFinish(false);
    const valid: Candidate[] = [];
    const failures: string[] = [];
    try {
      for (const file of Array.from(files).filter(file => file.name.toLowerCase().endsWith('.zip'))) {
        try {
          const opened = await openBackup(file);
          valid.push({ file, manifest: opened.manifest, imageCount: opened.images.length, selected: false });
        } catch (error) { failures.push(`${file.name}：${error instanceof Error ? error.message : String(error)}`); }
      }
      valid.sort((a, b) => b.manifest.createdAt - a.manifest.createdAt);
      const scopes = new Set<string>();
      for (const candidate of valid) {
        const m = candidate.manifest;
        const scope = `${m.libraryId}:${m.kind === 'project' ? m.project.document.id : 'metadata'}`;
        candidate.selected = !scopes.has(scope); scopes.add(scope);
      }
      if (!valid.length && !failures.length) failures.push('所选位置没有完整的 ZIP 副本；未完成文件不能恢复。');
      setCandidates(valid); setErrors(failures);
    } finally { setWorking(false); }
  };
  const restore = async () => {
    if (active.current || disabled || hasPendingWrites()) { setErrors(['请等待当前保存或副本提交完成后恢复。']); return; }
    const selected = candidates.filter(candidate => candidate.selected);
    if (!selected.length) return;
    setWorking(true); setErrors([]); setOutcomes([]); setCanFinish(false);
    const results: string[] = [];
    const failures: string[] = [];
    try {
      const approved = await confirm({ title: '确认从独立副本恢复', message: `将恢复所选 ${selected.length} 份副本。保留原系统 ID 与组归属；已有同 ID 系统、冲突项目组及默认预设不会覆盖。${restorePreset ? '仅在当前没有默认预设时恢复副本预设。' : '不恢复默认预设。'}不同时间的元数据可能存在差异，结果会逐项列出。`, confirmText: '确认恢复' });
      if (!approved) return;
      // 先系统、后库级元数据；发生组冲突时不会由旧元数据盖掉系统实际所属组。
      for (const candidate of [...selected].sort((a, b) => Number(a.manifest.kind === 'library') - Number(b.manifest.kind === 'library'))) {
        const name = candidate.manifest.kind === 'project' ? candidate.manifest.project.document.meta.systemName || candidate.file.name : '库级元数据';
        try {
          const opened = await openBackup(candidate.file);
          const result = await restoreBackup(opened, { restoreDefaultPreset: restorePreset });
          results.push(`${name}：${result.message}`);
        } catch (error) { failures.push(`${name}：${error instanceof Error ? error.message : String(error)}`); }
      }
      setOutcomes(results); setErrors(failures); setCanFinish(failures.length === 0 && results.length > 0);
    } finally { setWorking(false); }
  };
  const finishRestore = async () => {
    if (active.current || !canFinish) return;
    setWorking(true);
    try { if (onRestored) await onRestored(); else window.location.reload(); }
    catch (error) { setErrors([`结束恢复失败，已提交数据仍保留：${error instanceof Error ? error.message : String(error)}`]); }
    finally { setWorking(false); }
  };
  return (
    <section aria-label="从独立副本恢复" className="space-y-3 border-t border-slate-200 pt-4">
      <h3 className="font-semibold text-slate-800">从独立副本恢复</h3>
      <p className="text-sm text-slate-600">选择备份 ZIP 或专属备份目录，先校验再确认。恢复默认不覆盖已有系统；需要补图时请使用原数据包的合并导入。</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={`${BUTTON_SECONDARY} min-h-11`} disabled={busy || disabled} onClick={() => filesRef.current?.click()}>选择备份文件</button>
        <button type="button" className={`${BUTTON_SECONDARY} min-h-11`} disabled={busy || disabled} onClick={() => { directoryRef.current?.setAttribute('webkitdirectory', ''); directoryRef.current?.click(); }}>选择备份目录</button>
      </div>
      <input ref={filesRef} type="file" accept=".zip" multiple className="hidden" aria-label="备份 ZIP 文件" onChange={event => { void inspect(event.target.files); event.target.value = ''; }} />
      <input ref={directoryRef} type="file" multiple className="hidden" aria-label="备份目录" onChange={event => { void inspect(event.target.files); event.target.value = ''; }} />
      {busy && <p role="status" className="text-sm text-slate-600">正在校验或恢复，请勿关闭窗口…</p>}
      {candidates.length > 0 && <>
        <ul className="max-h-64 space-y-2 overflow-y-auto">
          {candidates.map((candidate, index) => {
            const m = candidate.manifest;
            return <li key={`${m.libraryId}:${m.generationId}`} className="rounded-md border border-slate-200 px-3 py-2">
              <label className="flex min-h-11 items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1 h-4 w-4 shrink-0 accent-emerald-700" checked={candidate.selected} disabled={busy || disabled} onChange={event => setCandidates(current => current.map((item, i) => i === index ? { ...item, selected: event.target.checked } : item))} />
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                  <span className="block font-medium text-slate-800">{m.kind === 'project' ? m.project.document.meta.systemName || m.project.document.meta.projectName || '未命名系统' : '项目组与默认预设'}</span>
                  <span className="block text-slate-600">{new Date(m.createdAt).toLocaleString()} · {candidate.imageCount} 张照片{m.kind === 'project' ? ` · ${m.project.group?.projectName || '独立系统'} · 默认预设${m.project.defaultPreset ? `「${m.project.defaultPreset.preset.name}」` : '未保存'}` : ` · ${m.metadata.groups.length} 个项目组 · 默认预设${m.metadata.defaultPreset ? `「${m.metadata.defaultPreset.preset.name}」` : '未保存'}`}</span>
                  <span className="block text-xs text-slate-500">{candidate.file.name}</span>
                </span>
              </label>
            </li>;
          })}
        </ul>
        <label className="flex min-h-11 items-center gap-2 text-sm text-slate-700"><input type="checkbox" className="h-4 w-4 accent-emerald-700" checked={restorePreset} disabled={busy || disabled} onChange={event => setRestorePreset(event.target.checked)} />同时恢复默认预设（已有预设保留）</label>
        <button type="button" className={`${BUTTON_PRIMARY} min-h-11`} disabled={busy || disabled || !candidates.some(candidate => candidate.selected)} onClick={() => void restore()}>恢复所选副本</button>
      </>}
      {errors.length > 0 && <ul role="alert" className="space-y-1 text-sm text-red-700 [overflow-wrap:anywhere]">{errors.map((error, index) => <li key={index}>{error}</li>)}</ul>}
      {outcomes.length > 0 && <div role="status" className="space-y-2 text-sm text-emerald-800"><ul className="space-y-1 [overflow-wrap:anywhere]">{outcomes.map((outcome, index) => <li key={index}>{outcome}</li>)}</ul>{canFinish && <button type="button" className={`${BUTTON_SECONDARY} min-h-11`} disabled={busy} onClick={() => void finishRestore()}>{completionLabel}</button>}</div>}
      {dialog}
    </section>
  );
};
