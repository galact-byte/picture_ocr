import React, { useEffect, useRef, useState } from 'react';
import { useAppState } from '../context/AppContext';
import { expand, fullName, type AssetRow } from '../utils/assetRows';
import { imageRows } from '../utils/assetImage';
import { readOffice } from '../utils/assetSheet';
import { BUTTON_PRIMARY, BUTTON_SECONDARY, DIALOG_HEADER, DIALOG_FOOTER, DIALOG_TITLE } from './dialogStyles';

interface Props {
  categoryId: string;
  onClose: () => void;
  onImport: (categoryId: string, names: string[]) => void;
}
const field = 'min-w-0 w-full rounded-lg border border-[#d8dee8] bg-white px-3 py-2 text-sm text-[#1c2230] focus:outline-teal-600';

export const AssetImportDialog: React.FC<Props> = ({categoryId, onClose, onImport}) => {
  const {categories, assets} = useAppState();
  const [target, setTarget] = useState(categoryId);
  const category = categories.find(c => c.id === target);
  const modal = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<AssetRow[]>([]);
  const [prefix, setPrefix] = useState('');
  const [count, setCount] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  const [image, setImage] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);
  if (!category) return null;
  const seen = new Set(assets.filter(a => a.categoryId === target).map(a => a.name.trim()));
  const names: string[] = [];
  const status = rows.map(row => {
    const name = fullName(row);
    if (!row.name.trim()) return '缺名称';
    if (seen.has(name)) return '重复';
    seen.add(name);
    names.push(name);
    return '';
  });
  const conflict = rows.some(row => row.category && row.category !== category.name);
  const check = image || conflict;
  const start = page * 50;
  async function preview(source: File | string[][]) {
    if (busy || !category) return;
    setBusy(true); setError(''); setConfirmed(false); setPage(0);
    try {
      const photo = source instanceof File && /^image\/(png|jpeg)$/.test(source.type);
      setImage(photo);
      if (source instanceof File && source.size > 10485760) throw new Error('文件超过 10 MB，请拆分后导入。');
      const data = source instanceof File ? await (photo ? imageRows(source) : readOffice(source)) : source;
      setRows(expand(data, category.name));
    } catch (err) {
      setError(err instanceof Error && /[\u4e00-\u9fff]/.test(err.message) ? err.message : '文件无法读取，请使用未加密的 xlsx、docx 或 PNG、JPEG 图片。');
    } finally { setBusy(false); }
  }
  return <dialog ref={modal} role="dialog" aria-modal="true" aria-labelledby="asset-import-title" onCancel={onClose} onKeyDown={e => e.stopPropagation()}
    onPaste={e => {
      e.stopPropagation();
      if (rows.length || busy) return;
      const file = e.clipboardData.files[0], text = e.clipboardData.getData('text/plain');
      if (!file && (!text || (e.target instanceof HTMLInputElement && !/[\t\n]/.test(text)))) return;
      e.preventDefault();
      const table = text.trimEnd().split(/\r?\n/).map(line => line.split('\t'));
      void preview(file && !text.includes('\t') ? file : table);
    }}
    className="m-auto w-[calc(100%-2rem)] max-w-xl overflow-hidden rounded-[18px] border border-[#e3e7ef] bg-white p-0 text-sm text-[#475266] shadow-xl backdrop:bg-slate-900/20 backdrop:backdrop-blur-[3px]">
    <div className="flex max-h-[88dvh] flex-col">
      <header className={DIALOG_HEADER}><h2 id="asset-import-title" className={DIALOG_TITLE}>导入资产 · {category.name}</h2></header>
      {!rows.length ? <div className="space-y-5 overflow-auto p-5">
        <input hidden ref={picker} type="file" accept=".xlsx,.docx,.png,.jpg,.jpeg" onChange={e => {
          const file = e.target.files?.[0]; e.target.value = ''; if (file) void preview(file);
        }}/>
        <button disabled={busy} onClick={() => picker.current?.click()} className="flex w-full flex-col items-center gap-2 rounded-xl border border-dashed border-[#a9cfc9] bg-[#f6fbfa] px-3 py-6 text-[#0b665f] hover:bg-[#edf9f7]">
          <strong>{busy ? '正在读取清单…' : '选择文件，或按 Ctrl + V 粘贴表格、图片'}</strong>
          <span className="text-xs text-[#647084]">Excel 首张工作表、Word 表格、PNG 或 JPEG</span>
        </button>
        <form className="space-y-3 border-t border-[#edf0f5] pt-4" onSubmit={e => { e.preventDefault(); void preview([['名称前缀','数量'],[prefix,count]]); }}>
          <h3 className="font-semibold text-[#1c2230]">按数量创建</h3>
          <div className="flex flex-wrap items-end gap-3">
            <label className="min-w-28 flex-1">名称前缀<input className={`${field} mt-1`} value={prefix} placeholder={category.name} onChange={e => setPrefix(e.target.value)}/></label>
            <label className="w-24">数量<input required type="number" min="1" max="2000" className={`${field} mt-1`} value={count} onChange={e => setCount(e.target.value)}/></label>
            <button className={BUTTON_SECONDARY} disabled={busy}>预览</button>
          </div>
        </form>
        {error && <p role="alert" className="text-red-700">{error}</p>}
      </div> : <>
        <div className="space-y-2 px-5 py-3">
          <label className="flex items-center gap-3 whitespace-nowrap">导入到<select className={field} value={target} onChange={e => {setTarget(e.target.value); setConfirmed(false);}}>{categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <p>共 {rows.length} 项，新增 {names.length} 项，跳过重复 {status.filter(v => v === '重复').length} 项</p>
          {check && <label className="flex items-center gap-2 text-amber-800"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>{image ? '已核对图片识别的名称、数量和 IP。' : ''}{conflict ? '来源分类不同，确认统一导入当前分类。' : ''}</label>}
        </div>
        <div className="min-h-0 flex-1 overflow-auto border-t border-[#edf0f5] px-4" key={page}>
          {rows.slice(start,start+50).map((row,k) => {
            const i = start+k;
            return <div key={i} className="flex items-center gap-1 border-b border-[#edf0f5] py-2">
              <span className="w-9 shrink-0 text-xs text-[#647084]" title={`来源第 ${row.line} 行`}>{i+1}</span>
              {(['name','ip'] as const).map(key => <input key={key} className={`${field} ${key==='name'?'flex-[2]':'flex-1'}`} placeholder={key==='name'?'名称':'IP'} aria-label={`${i+1} ${key==='name'?'名称':'IP'}`} value={row[key]} onChange={e => setRows(rows.map((r,n) => n === i ? {...r,[key]:e.target.value} : r))}/>)}
              {status[i] && <span className="shrink-0 text-xs text-amber-800">{status[i]}</span>}
              <button className="h-9 w-8 shrink-0 rounded-lg text-lg hover:bg-slate-100" aria-label={`排除第 ${i+1} 项`} onClick={() => {setRows(rows.filter((_,n) => n !== i)); if (page && rows.length===start+1) setPage(page-1);}}>×</button>
            </div>;
          })}
        </div>
        {rows.length>50 && <div className="flex justify-center gap-4 py-2"><button disabled={!page} onClick={() => setPage(page-1)}>上一页</button>{page+1} / {Math.ceil(rows.length/50)}<button disabled={start+50>=rows.length} onClick={() => setPage(page+1)}>下一页</button></div>}
      </>}
      <footer className={DIALOG_FOOTER}>
        {!!rows.length && <button className="mr-auto text-[#0b665f]" onClick={() => setRows([])}>重新选择</button>}
        <button className={BUTTON_SECONDARY} onClick={onClose}>取消</button>
        {!!rows.length && <button className={BUTTON_PRIMARY} disabled={!names.length || status.includes('缺名称') || (check && !confirmed)} onClick={() => onImport(target,names)}>导入 {names.length} 项</button>}
      </footer>
    </div>
  </dialog>;
};
