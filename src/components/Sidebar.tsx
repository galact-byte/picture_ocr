import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useAppState, useDispatch } from '../context/AppContext';
import { getAssetsForCategory } from '../context/appReducer';
import { useConfirmDialog } from './ConfirmDialog';
import AppLogo from './AppLogo';
import { AssetImportDialog } from './AssetImportDialog';
import { exportSheet } from '../utils/assetSheet';
import { isAssessmentCategories } from '../utils/preset';

const ASSESSMENT_ASSET_EXAMPLES: Record<string, string> = {
  'cat-physical': 'xx机房', 'cat-network': 'xx交换机', 'cat-security': 'xx防火墙',
  'cat-host': 'xx服务器', 'cat-system-mgmt': 'xx数据库', 'cat-app': 'xx应用系统',
  'cat-management': 'xx管理制度', 'cat-other': 'xx资产',
};

const SIDEBAR_WIDTH_KEY = 'sidebar-width';
const SIDEBAR_DEFAULT_WIDTH = 288;
const SIDEBAR_MIN_WIDTH = 224;
const SIDEBAR_MAX_WIDTH = 560;
const SIDEBAR_KEYBOARD_STEP = 16;

function clampSidebarWidth(value: number): number {
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(value)));
}

function readStoredSidebarWidth(): number {
  try {
    const parsed = Number(window.localStorage.getItem(SIDEBAR_WIDTH_KEY) ?? SIDEBAR_DEFAULT_WIDTH);
    if (!Number.isFinite(parsed)) return SIDEBAR_DEFAULT_WIDTH;
    return clampSidebarWidth(parsed);
  } catch {
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

function persistSidebarWidth(width: number): void {
  try {
    window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(width));
  } catch {
    // 隐私模式或配额不足时忽略，宽度仍可在当前会话使用。
  }
}

function renderCategoryIcon(categoryId: string): React.ReactNode {
  const commonProps = { strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, strokeWidth: 2 };
  if (categoryId === 'cat-physical') {
    return <path {...commonProps} d="M4 6h16v10H4zM8 20h8M10 16v4m4-4v4M8 10h.01M12 10h.01" />;
  }
  if (categoryId === 'cat-network') {
    return <path {...commonProps} d="M12 5v4m-6 8h12M6 17a2 2 0 100-4 2 2 0 000 4zm12 0a2 2 0 100-4 2 2 0 000 4zm-6-8a2 2 0 100-4 2 2 0 000 4zm0 0v4" />;
  }
  if (categoryId === 'cat-security') {
    return <path {...commonProps} d="M12 3l7 4v5c0 4.2-2.9 7.2-7 9-4.1-1.8-7-4.8-7-9V7l7-4zM9.5 12l1.8 1.8 3.7-4" />;
  }
  if (categoryId === 'cat-host') {
    return <path {...commonProps} d="M7 3h10a2 2 0 012 2v14H5V5a2 2 0 012-2zm2 4h6M9 11h6M8 19v2m8-2v2" />;
  }
  if (categoryId === 'cat-system-mgmt') {
    return <path {...commonProps} d="M12 8a4 4 0 100 8 4 4 0 000-8zm8 4h2M2 12h2m14.1-6.1l1.4-1.4M4.5 19.5l1.4-1.4m0-12.2L4.5 4.5m15 15l-1.4-1.4" />;
  }
  if (categoryId === 'cat-app') {
    return <path {...commonProps} d="M4 5h16v14H4zM4 9h16M8 13h3m-3 3h8" />;
  }
  if (categoryId === 'cat-management') {
    return <path {...commonProps} d="M8 4h8l2 2v14H6V6l2-2zm1 8h6m-6 4h6m-4-8h2" />;
  }
  return <path {...commonProps} d="M4 6h16v12H4zM8 10h8m-8 4h5" />;
}

interface AssetDropTarget {
  assetId: string;
  targetId: string | null;
  after: boolean;
}

interface AssetDragRow {
  element: HTMLElement;
  id: string;
  top: number;
  height: number;
}

interface AssetDragSession extends AssetDropTarget {
  categoryId: string;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  moved: boolean;
  scrollTop: number;
  maxScrollTop: number;
  rows: AssetDragRow[];
  reduceMotion: boolean;
  lastFrame: number;
}

function animateAssetRows(previousRects: Map<HTMLElement, DOMRect>): void {
  const offsets = Array.from(previousRects, ([element, previous]) => ({
    element,
    delta: element.isConnected ? previous.top - element.getBoundingClientRect().top : 0,
  }));
  for (const { element, delta } of offsets) {
    if (Math.abs(delta) <= 0.5) continue;
    element.animate(
      [{ transform: `translateY(${delta}px)` }, { transform: 'translateY(0)' }],
      { duration: 160, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
    );
  }
}

interface SidebarProps {
  compact?: boolean;
  onClose?: () => void;
  onSelectAsset?: () => void;
}

const Sidebar: React.FC<SidebarProps> = ({ compact = false, onClose, onSelectAsset }) => {
  const { categories, assets, activeCategoryId, activeAssetId } = useAppState();
  const assessmentCategories = isAssessmentCategories(categories);
  const dispatch = useDispatch();
  const [importId, setImportId] = useState<string | null>(null);
  const [renamingAssetId, setRenamingAssetId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [addingCategory, setAddingCategory] = useState(false);
  const [categoryName, setCategoryName] = useState('');
  const [renamingCategoryId, setRenamingCategoryId] = useState<string | null>(null);
  const [addingToCategoryId, setAddingToCategoryId] = useState<string | null>(null);
  const [newAssetName, setNewAssetName] = useState('');
  const [expandedCategories, setExpandedCategories] = useState<Set<string>>(
    new Set(activeCategoryId ? [activeCategoryId] : [])
  );
  const [sidebarWidth, setSidebarWidth] = useState(readStoredSidebarWidth);
  const [isResizing, setIsResizing] = useState(false);
  const sidebarWidthRef = useRef(sidebarWidth);
  const resizeSessionRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const assetListRef = useRef<HTMLDivElement>(null);
  const assetInsertionRef = useRef<HTMLSpanElement>(null);
  const assetDragRef = useRef<AssetDragSession | null>(null);
  const assetDragFrameRef = useRef<number | null>(null);
  const assetSettleRectsRef = useRef<Map<HTMLElement, DOMRect> | null>(null);
  const [assetDropTarget, setAssetDropTarget] = useState<AssetDropTarget | null>(null);
  const { confirm, dialog } = useConfirmDialog();

  useEffect(() => {
    if (compact) { resizeSessionRef.current = null; setIsResizing(false); }
  }, [compact]);

  // Ensure active category is always expanded without updating state during render.
  useEffect(() => {
    if (!activeCategoryId) return;
    setExpandedCategories((prev) => {
      if (prev.has(activeCategoryId)) return prev;
      return new Set([...prev, activeCategoryId]);
    });
  }, [activeCategoryId]);

  useEffect(() => {
    if (!isResizing) return;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
    };
  }, [isResizing]);

  const toggleCategory = (catId: string) => {
    const next = new Set(expandedCategories);
    if (next.has(catId)) {
      next.delete(catId);
    } else {
      next.add(catId);
    }
    setExpandedCategories(next);
    // Also set it as the active category for content area
    dispatch({ type: 'SET_ACTIVE_CATEGORY', payload: catId });
  };

  const handleAddCategory = () => {
    if (!categoryName.trim()) return;
    dispatch({ type: 'ADD_CATEGORY', payload: { name: categoryName, categoryType: 'checklist' } });
    setCategoryName('');
    setAddingCategory(false);
  };

  const handleRenameCategory = (categoryId: string) => {
    if (categoryName.trim()) dispatch({ type: 'RENAME_CATEGORY', payload: { categoryId, name: categoryName } });
    setCategoryName('');
    setRenamingCategoryId(null);
  };

  const handleAddAsset = () => {
    if (!addingToCategoryId || !newAssetName.trim()) return;
    dispatch({
      type: 'ADD_ASSET',
      payload: { categoryId: addingToCategoryId, assetName: newAssetName.trim() },
    });
    setNewAssetName('');
    setAddingToCategoryId(null);
  };

  const handleRemoveAsset = async (assetId: string, assetName: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const confirmed = await confirm({
      title: '删除资产',
      message: `确定要删除“${assetName}”吗？\n\n该资产下的检查项和截图也会被删除，此操作不可撤销。`,
      confirmText: '删除资产',
      tone: 'danger',
    });
    if (confirmed) {
      dispatch({ type: 'REMOVE_ASSET', payload: { assetId } });
    }
  };

  const handleStartRename = (assetId: string, currentName: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setRenamingAssetId(assetId);
    setRenameValue(currentName);
  };

  const handleFinishRename = () => {
    if (renamingAssetId && renameValue.trim()) {
      dispatch({
        type: 'RENAME_ASSET',
        payload: { assetId: renamingAssetId, newName: renameValue.trim() },
      });
    }
    setRenamingAssetId(null);
    setRenameValue('');
  };

  const applySidebarWidth = (nextWidth: number, persist = false) => {
    const clamped = clampSidebarWidth(nextWidth);
    sidebarWidthRef.current = clamped;
    setSidebarWidth(clamped);
    if (persist) persistSidebarWidth(clamped);
    return clamped;
  };

  const stopResizing = (pointerId?: number) => {
    const session = resizeSessionRef.current;
    if (!session) return;
    if (pointerId !== undefined && session.pointerId !== pointerId) return;
    resizeSessionRef.current = null;
    setIsResizing(false);
    persistSidebarWidth(sidebarWidthRef.current);
  };

  const handleResizePointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeSessionRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: sidebarWidth,
    };
    setIsResizing(true);
  };

  const handleResizePointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const session = resizeSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    applySidebarWidth(session.startWidth + (event.clientX - session.startX));
  };

  const handleResizePointerUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    stopResizing(event.pointerId);
  };

  const handleResizeKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      applySidebarWidth(sidebarWidth - SIDEBAR_KEYBOARD_STEP, true);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      applySidebarWidth(sidebarWidth + SIDEBAR_KEYBOARD_STEP, true);
    } else if (event.key === 'Home') {
      event.preventDefault();
      applySidebarWidth(SIDEBAR_MIN_WIDTH, true);
    } else if (event.key === 'End') {
      event.preventDefault();
      applySidebarWidth(SIDEBAR_MAX_WIDTH, true);
    }
  };

  const clearAssetDrag = useCallback((mode: 'cancel' | 'commit' | 'discard' = 'cancel') => {
    if (assetDragFrameRef.current !== null) cancelAnimationFrame(assetDragFrameRef.current);
    assetDragFrameRef.current = null;
    if (assetInsertionRef.current) assetInsertionRef.current.style.display = 'none';
    if (mode === 'discard') assetSettleRectsRef.current = null;
    const drag = assetDragRef.current;
    if (drag) {
      const visibleRects = new Map(drag.rows.map(({ element }) => [element, element.getBoundingClientRect()]));
      for (const { element } of drag.rows) {
        element.style.transform = '';
        element.style.transition = '';
        element.style.zIndex = '';
        element.style.willChange = '';
      }
      if (!drag.reduceMotion && drag.moved) {
        if (mode === 'cancel') animateAssetRows(visibleRects);
        else if (mode === 'commit') assetSettleRectsRef.current = visibleRects;
      }
    }
    assetDragRef.current = null;
    setAssetDropTarget(null);
  }, []);
  const cancelAssetDrag = useCallback(() => clearAssetDrag(), [clearAssetDrag]);

  useLayoutEffect(() => {
    const previous = assetSettleRectsRef.current;
    assetSettleRectsRef.current = null;
    if (previous) animateAssetRows(previous);
  }, [assets]);

  const updateAssetDropTarget = useCallback(() => {
    assetDragFrameRef.current = null;
    const drag = assetDragRef.current;
    const list = assetListRef.current;
    if (!drag?.moved || !list) return;
    const bounds = list.getBoundingClientRect();
    const inside = drag.x >= bounds.left && drag.x <= bounds.right && drag.y >= bounds.top && drag.y <= bounds.bottom;
    const now = performance.now();
    const elapsed = Math.min(32, now - drag.lastFrame);
    drag.lastFrame = now;
    let speed = 0;
    if (inside) {
      if (drag.y < bounds.top + 40) speed = -480 * (1 - (drag.y - bounds.top) / 40);
      else if (drag.y > bounds.bottom - 40) speed = 480 * (1 - (bounds.bottom - drag.y) / 40);
    }
    if (speed) list.scrollTop = Math.max(0, Math.min(drag.maxScrollTop, list.scrollTop + speed * elapsed / 1000));
    const scrollDelta = list.scrollTop - drag.scrollTop;
    // 使用拖动前的布局命中落点，避免让位动画反过来改变命中区域而来回抖动。
    const row = inside ? drag.rows.find((candidate) => drag.y + scrollDelta >= candidate.top - 2 && drag.y + scrollDelta <= candidate.top + candidate.height + 2) : undefined;
    drag.targetId = row && row.id !== drag.assetId ? row.id : null;
    drag.after = !!row && drag.y + scrollDelta > row.top + row.height / 2;
    const from = drag.rows.findIndex((candidate) => candidate.id === drag.assetId);
    const source = drag.rows[from];
    const preview = drag.rows.filter((candidate) => candidate !== source);
    const targetIndex = preview.findIndex((candidate) => candidate.id === drag.targetId);
    const to = targetIndex < 0 ? from : targetIndex + (drag.after ? 1 : 0);
    preview.splice(to, 0, source);
    let top = drag.rows[0].top;
    const gap = drag.rows.length > 1 ? drag.rows[1].top - drag.rows[0].top - drag.rows[0].height : 4;
    for (const candidate of preview) {
      const offset = candidate === source ? drag.y - drag.startY + scrollDelta : top - candidate.top;
      candidate.element.style.transform = `translateY(${offset}px)`;
      candidate.element.style.transition = candidate === source || drag.reduceMotion ? 'none' : 'transform 160ms cubic-bezier(0.2, 0, 0, 1)';
      candidate.element.style.zIndex = candidate === source ? '10' : '';
      candidate.element.style.willChange = 'transform';
      if (candidate === source && assetInsertionRef.current) {
        const marker = assetInsertionRef.current;
        const markerTop = top - scrollDelta - bounds.top - 2;
        marker.style.display = drag.targetId && markerTop >= 0 && markerTop <= list.clientHeight ? 'block' : 'none';
        marker.style.top = `${markerTop}px`;
      }
      top += candidate.height + gap;
    }
    setAssetDropTarget((previous) => previous?.assetId === drag.assetId && previous.targetId === drag.targetId && previous.after === drag.after
      ? previous : { assetId: drag.assetId, targetId: drag.targetId, after: drag.after });
    if (speed < 0 ? list.scrollTop > 0 : speed > 0 && list.scrollTop < drag.maxScrollTop) {
      assetDragFrameRef.current = requestAnimationFrame(updateAssetDropTarget);
    }
  }, []);

  const draggingAsset = assetDropTarget !== null;
  useEffect(() => {
    if (!draggingAsset) return;
    const previousCursor = document.body.style.cursor;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';
    window.addEventListener('blur', cancelAssetDrag);
    return () => {
      document.body.style.cursor = previousCursor;
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener('blur', cancelAssetDrag);
    };
  }, [draggingAsset, cancelAssetDrag]);

  useEffect(() => {
    const cancel = () => clearAssetDrag('discard');
    window.addEventListener('resize', cancel);
    return () => { window.removeEventListener('resize', cancel); clearAssetDrag('discard'); };
  }, [clearAssetDrag]);

  const handleAssetPointerDown = (event: React.PointerEvent<HTMLButtonElement>, assetId: string, categoryId: string) => {
    if (event.button !== 0 || !event.isPrimary || assetDragRef.current) return;
    const list = assetListRef.current;
    if (!list) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    const rows = Array.from(list.querySelectorAll<HTMLElement>('[data-asset-id]')).filter((element) => element.dataset.categoryId === categoryId).map((element) => {
      element.getAnimations().forEach((animation) => animation.cancel());
      const rect = element.getBoundingClientRect();
      return { element, id: element.dataset.assetId!, top: rect.top, height: rect.height };
    });
    assetSettleRectsRef.current = null;
    assetDragRef.current = { assetId, categoryId, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, moved: false, targetId: null, after: false, scrollTop: list.scrollTop, maxScrollTop: Math.max(0, list.scrollHeight - list.clientHeight), rows, reduceMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches, lastFrame: performance.now() };
  };

  const handleAssetPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = assetDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (Math.hypot(drag.x - drag.startX, drag.y - drag.startY) >= 6) drag.moved = true;
    if (drag.moved && assetDragFrameRef.current === null) {
      drag.lastFrame = performance.now();
      assetDragFrameRef.current = requestAnimationFrame(updateAssetDropTarget);
    }
  };

  const handleAssetPointerUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = assetDragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (assetDragFrameRef.current !== null) cancelAnimationFrame(assetDragFrameRef.current);
    updateAssetDropTarget();
    const previousIds = getAssetsForCategory(assets, drag.categoryId).map((asset) => asset.id);
    const assetIds = previousIds.filter((id) => id !== drag.assetId);
    const targetIndex = drag.targetId ? assetIds.indexOf(drag.targetId) : -1;
    if (drag.moved && targetIndex >= 0) assetIds.splice(targetIndex + (drag.after ? 1 : 0), 0, drag.assetId);
    const commit = drag.moved && targetIndex >= 0 && assetIds.some((id, index) => id !== previousIds[index]);
    clearAssetDrag(commit ? 'commit' : 'cancel');
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (commit) dispatch({ type: 'REORDER_ASSETS', payload: { categoryId: drag.categoryId, assetIds } });
  };

  const handleAssetSortKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, assetId: string, categoryId: string) => {
    if (event.key === 'Escape' && assetDragRef.current) {
      event.preventDefault(); event.stopPropagation(); cancelAssetDrag();
      return;
    }
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault(); event.stopPropagation();
    if (assetDragRef.current) return;
    const assetIds = getAssetsForCategory(assets, categoryId).map((asset) => asset.id);
    const from = assetIds.indexOf(assetId);
    const to = from + (event.key === 'ArrowUp' ? -1 : 1);
    if (from < 0 || to < 0 || to >= assetIds.length) return;
    [assetIds[from], assetIds[to]] = [assetIds[to], assetIds[from]];
    dispatch({ type: 'REORDER_ASSETS', payload: { categoryId, assetIds } });
  };

  return (
    <aside
      className={`relative shrink-0 bg-white/95 backdrop-blur-md flex h-full text-[#475266] ${compact ? 'border-r border-[#e3e7ef]' : 'rounded-[18px] border border-[#e3e7ef] shadow-[0_1px_2px_rgba(15,23,42,0.04),0_6px_20px_rgba(15,23,42,0.04)]'} ${isResizing ? 'select-none' : ''}`}
      style={{ width: compact ? '100%' : sidebarWidth }}
    >
      <div ref={assetListRef} className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto ${draggingAsset ? 'scroll-auto select-none' : 'scroll-smooth'}`}>
        <div className="flex items-center gap-2.5 border-b border-[#edf0f5] px-4 py-3.5">
        <AppLogo className="h-8 w-8" />
        <p className="text-sm font-bold tracking-[-0.01em] text-[#1c2230]">证据采集平台</p>
        {compact && <button type="button" onClick={onClose} aria-label="关闭分类导航" className="ml-auto flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[10px] text-[#647084] hover:bg-[#edf1f6] hover:text-[#1c2230]">
          <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button>}
      </div>
      <div className="flex items-center justify-between px-4 py-1.5 text-xs font-medium text-[#8a94a6]">
        <span>分类导航</span>
        <button type="button" aria-label="新增分类" onClick={() => { setAddingCategory(true); setRenamingCategoryId(null); setCategoryName(''); }} className="min-h-11 min-w-11 rounded-[10px] text-lg text-[#7b8496] transition-colors hover:bg-[#edf1f6] hover:text-[#0d7c73]">+</button>
      </div>
      {addingCategory && <div className="mx-3 mb-3 space-y-2 rounded-[12px] border border-[#e3e7ef] bg-[#f8fafc] p-3">
        <label className="block text-sm text-[#3b4454]">分类名称<input autoFocus value={categoryName} onChange={(e) => setCategoryName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') handleAddCategory(); if (e.key === 'Escape') setAddingCategory(false); }} className="mt-1 min-h-11 w-full rounded-[9px] border border-[#d8dee8] bg-white px-2.5 text-[#1c2230] focus:border-[#0d9488] focus:outline-none focus:ring-2 focus:ring-[#0d9488]/15" /></label>
        <div className="flex justify-end gap-2"><button type="button" onClick={() => setAddingCategory(false)} className="min-h-11 rounded-[8px] px-3 text-sm text-[#647084] hover:bg-[#edf1f6]">取消</button><button type="button" disabled={!categoryName.trim()} onClick={handleAddCategory} className="min-h-11 rounded-[8px] px-3 text-sm font-semibold text-[#0b665f] hover:bg-[#e6f6f4] disabled:opacity-45">确定</button></div>
      </div>}
      {categories.map((cat) => {
        const isActive = cat.id === activeCategoryId;
        const catAssets = getAssetsForCategory(assets, cat.id);
        const isExpanded = expandedCategories.has(cat.id);
        const isFreestyle = cat.type === 'freestyle';
        const isAdding = addingToCategoryId === cat.id;

        return (
          <div key={cat.id} className="border-b border-[#f0f3f8] last:border-b-0">
            {/* Category header */}
            <div
              className={`mx-2 my-1 flex flex-wrap items-center justify-between rounded-[10px] px-2.5 py-2 cursor-pointer transition-colors select-none
                ${isActive
                  ? 'bg-[#f1f5f9] text-[#1c2230] font-semibold'
                  : 'text-[#475266] hover:bg-[#f6f8fb] hover:text-[#1c2230]'
                }`}
              onClick={() => toggleCategory(cat.id)}
            >
              <div className="flex max-w-full items-center gap-1.5 min-w-0">
                <svg
                  className={`h-4 w-4 flex-shrink-0 transition-colors ${isActive || isExpanded ? 'text-[#0d7c73]' : 'text-[#8a94a6]'}`}
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  {renderCategoryIcon(cat.id)}
                </svg>
                <button type="button" onClick={(e) => { e.stopPropagation(); toggleCategory(cat.id); }} className="min-h-11 min-w-11 truncate text-left font-medium" title={cat.name}>{cat.name}</button>
                {catAssets.length > 0 && (
                  <span className="rounded-md bg-[#eef1f6] px-1.5 py-0.5 text-xs text-[#647084] tabular-nums">
                    {catAssets.length}
                  </span>
                )}
              </div>

              <div className="ml-auto flex shrink-0 items-center gap-0.5 [&>button]:min-h-9 [&>button]:min-w-7 [&>button]:justify-center lg:[&>button]:min-w-6">
                {['导入资产','导出清单'].map((label, i) => <button key={label} type="button" title={label} aria-label={`${label} ${cat.name}`}
                  className="flex items-center rounded-md text-[#8a94a6] transition-colors hover:text-[#0d7c73]"
                  onClick={e => {
                    e.stopPropagation();
                    if (!i) setImportId(cat.id);
                    else void exportSheet(cat.name, catAssets.map(a => a.name)).catch(() => window.alert('资产清单导出失败，请重试。'));
                  }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M4 15v5h16v-5"/><path d={i ? 'M12 16V3m-5 5 5-5 5 5' : 'M12 3v13m-5-5 5 5 5-5'}/>
                  </svg>
                </button>)}
                <button type="button" aria-label={`重命名分类 ${cat.name}`} onClick={(e) => { e.stopPropagation(); setAddingCategory(false); setRenamingCategoryId(cat.id); setCategoryName(cat.name); }} className="flex min-h-11 min-w-11 items-center justify-center rounded-md text-[#8a94a6] transition-colors hover:text-[#1c2230]" title="重命名分类"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="m16 3 5 5-12 12-6 1 1-6Z M14 5l5 5" /></svg></button>
                {/* Add asset button */}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setAddingToCategoryId(isAdding && isExpanded ? null : cat.id);
                  setExpandedCategories((prev) => new Set(prev).add(cat.id));
                  setNewAssetName('');
                }}
                className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md p-1 text-[#8a94a6] transition-colors hover:text-[#0d7c73] lg:min-h-0 lg:min-w-0"
                title={isFreestyle ? '添加材料' : '添加资产'}
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                </svg>
              </button>
            </div>
            </div>

            {renamingCategoryId === cat.id && <div className="mx-3 my-2 space-y-2 rounded-[12px] border border-[#e3e7ef] bg-[#f8fafc] p-3">
              <label className="block text-sm text-[#3b4454]">分类名称<input autoFocus value={categoryName} onChange={(e) => setCategoryName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') handleRenameCategory(cat.id); if (e.key === 'Escape') setRenamingCategoryId(null); }} className="mt-1 min-h-11 w-full rounded-[9px] border border-[#d8dee8] bg-white px-2.5 text-[#1c2230] focus:border-[#0d9488] focus:outline-none" /></label>
              <div className="flex justify-end gap-2"><button type="button" onClick={() => setRenamingCategoryId(null)} className="min-h-11 rounded-[8px] px-3 text-sm text-[#647084] hover:bg-[#edf1f6]">取消</button><button type="button" disabled={!categoryName.trim()} onClick={() => handleRenameCategory(cat.id)} className="min-h-11 rounded-[8px] px-3 text-sm font-semibold text-[#0b665f] hover:bg-[#e6f6f4] disabled:opacity-45">确定</button></div>
            </div>}
            {/* Expanded: show assets + add input */}
            {isExpanded && (
              <div className="py-1.5">
                {/* Adding input */}
                {isAdding && (
                  <div className="py-1.5 pl-6 pr-3">
                    <input
                      type="text"
                      value={newAssetName}
                      onChange={(e) => setNewAssetName(e.target.value)}
                      onBlur={() => {
                        if (!newAssetName.trim()) setAddingToCategoryId(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleAddAsset();
                        if (e.key === 'Escape') {
                          setAddingToCategoryId(null);
                          setNewAssetName('');
                        }
                      }}
                      placeholder={assessmentCategories && ASSESSMENT_ASSET_EXAMPLES[cat.id]
                        ? `${isFreestyle ? '材料' : '资产'}名称（如：${ASSESSMENT_ASSET_EXAMPLES[cat.id]}）`
                        : isFreestyle ? '材料名称（如：信息安全管理规定）' : '资产名称（如：核心交换机(192.168.1.1)）'}
                      className="w-full text-sm border border-[#d8dee8] bg-white text-[#1c2230] placeholder:text-[#98a2b3] rounded-[9px] px-3 py-2 focus:outline-none focus:ring-2 focus:ring-[#0d9488]/15 focus:border-[#0d9488]"
                      autoFocus
                    />
                  </div>
                )}

                {/* Asset list */}
                {catAssets.length === 0 && !isAdding && (
                  <div className="py-2 pl-9 pr-3">
                    <p className="text-xs text-[#98a2b3]">
                      {isFreestyle ? '暂无材料，点击 + 添加' : '暂无资产，点击 + 添加'}
                    </p>
                  </div>
                )}

                {catAssets.map((asset) => {
                  const requiredTotal = asset.items.filter((i) => i.required).length;
                  const missingCount = asset.items.filter((i) => i.required && i.images.length === 0).length;
                  return (
                  <div
                    key={asset.id}
                    data-asset-id={asset.id}
                    data-category-id={cat.id}
                    onClick={() => {
                      dispatch({ type: 'SET_ACTIVE_CATEGORY', payload: cat.id });
                      dispatch({ type: 'SET_ACTIVE_ASSET', payload: asset.id });
                      onSelectAsset?.();
                    }}
                    className={`group relative ml-5 mr-2.5 my-1 flex cursor-pointer items-center justify-between rounded-[10px] border px-2.5 py-2 text-sm transition-all duration-150 motion-reduce:transition-none
                      ${assetDropTarget?.assetId === asset.id ? 'cursor-grabbing border-[#96dcd4] bg-white ring-1 ring-[#0d9488]/30 shadow-[0_4px_14px_rgba(15,23,42,0.10)]' : ''}
                      ${asset.id === activeAssetId
                        ? 'border-[#bde6e0] bg-[#eef9f7] font-semibold text-[#0b665f] shadow-[0_1px_2px_rgba(13,148,136,0.08)]'
                        : `border-transparent text-[#556072] hover:text-[#1c2230] ${assetDropTarget?.assetId === asset.id ? '' : 'hover:bg-[#f4f6fa]'}`
                      }`}
                  >
                    {renamingAssetId === asset.id ? (
                      <input
                        type="text"
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onBlur={handleFinishRename}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleFinishRename();
                          if (e.key === 'Escape') setRenamingAssetId(null);
                        }}
                        className="min-w-0 flex-1 text-sm border border-[#0d9488] bg-white text-[#1c2230] rounded-md px-2 py-1 focus:outline-none focus:ring-2 focus:ring-[#0d9488]/15"
                        autoFocus
                        onClick={(e) => e.stopPropagation()}
                      />
                    ) : (
                      <div
                        className="flex items-center gap-2 min-w-0"
                        onDoubleClick={(e) => handleStartRename(asset.id, asset.name, e)}
                      >
                        <button
                          type="button"
                          aria-label={`拖动排序 ${asset.name}`}
                          aria-keyshortcuts="ArrowUp ArrowDown"
                          title="拖动排序，也可用上下方向键调整"
                          disabled={catAssets.length < 2}
                          onPointerDown={(event) => handleAssetPointerDown(event, asset.id, cat.id)}
                          onPointerMove={handleAssetPointerMove}
                          onPointerUp={handleAssetPointerUp}
                          onPointerCancel={cancelAssetDrag}
                          onLostPointerCapture={cancelAssetDrag}
                          onKeyDown={(event) => handleAssetSortKeyDown(event, asset.id, cat.id)}
                          onClick={(event) => event.stopPropagation()}
                          onDoubleClick={(event) => event.stopPropagation()}
                          className="group/handle relative -mx-0.5 flex min-h-11 min-w-11 shrink-0 touch-none cursor-grab items-center justify-center rounded text-[#8a94a6] hover:text-[#0d7c73] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0d9488] active:cursor-grabbing disabled:cursor-default lg:min-h-0 lg:min-w-0 lg:h-5 lg:w-[18px]"
                        >
                          <span
                            className={`h-2 w-2 rounded-full ${catAssets.length > 1 ? 'group-hover/handle:opacity-0 group-focus-visible/handle:opacity-0' : ''} ${
                              missingCount > 0
                                ? 'bg-[#ef4444] shadow-[0_0_0_2.5px_rgba(239,68,68,0.14)]'
                                : requiredTotal > 0
                                  ? 'bg-[#10b981] shadow-[0_0_0_2.5px_rgba(16,185,129,0.14)]'
                                  : 'bg-[#cbd3df]'
                            }`}
                            aria-hidden="true"
                          />
                          {catAssets.length > 1 && <svg className="absolute h-3.5 w-3.5 opacity-0 group-hover/handle:opacity-100 group-focus-visible/handle:opacity-100" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <circle cx="9" cy="5" r="1.5" /><circle cx="15" cy="5" r="1.5" /><circle cx="9" cy="12" r="1.5" /><circle cx="15" cy="12" r="1.5" /><circle cx="9" cy="19" r="1.5" /><circle cx="15" cy="19" r="1.5" />
                          </svg>}
                        </button>
                        <button type="button" className="min-h-11 min-w-0 truncate text-left font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0d9488] lg:min-h-0"><span title={asset.name}>{asset.name}</span></button>
                        {requiredTotal > 0 && (
                          <span
                            className={`ml-auto shrink-0 text-[11px] tabular-nums ${missingCount === 0 ? 'text-[#0d7c73]' : 'text-[#949cad]'}`}
                            title={missingCount > 0 ? `有 ${missingCount} 项必填未上传截图` : '必填项已齐'}
                          >
                            {requiredTotal - missingCount}/{requiredTotal}
                          </span>
                        )}
                      </div>
                    )}
                    <div className="flex shrink-0 items-center gap-0.5 opacity-100 transition-opacity lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100">
                      <button
                        type="button"
                        onClick={(e) => handleStartRename(asset.id, asset.name, e)}
                        className="flex min-h-11 min-w-11 items-center justify-center p-1 text-[#8a94a6] hover:text-[#0d7c73] lg:min-h-0 lg:min-w-0"
                        title="重命名"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handleRemoveAsset(asset.id, asset.name, e)}
                        className="flex min-h-11 min-w-11 items-center justify-center p-1 text-[#8a94a6] hover:text-[#c53030] lg:min-h-0 lg:min-w-0"
                        title="删除"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      </button>
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      </div>
      <span ref={assetInsertionRef} aria-hidden="true" className="pointer-events-none absolute left-5 right-2.5 z-[1] hidden h-0.5 bg-blue-500" />
      {dialog}
      <button
        type="button"
        aria-label="拖动调整侧栏宽度"
        disabled={compact}
        aria-valuemin={SIDEBAR_MIN_WIDTH}
        aria-valuemax={SIDEBAR_MAX_WIDTH}
        aria-valuenow={sidebarWidth}
        onPointerDown={handleResizePointerDown}
        onPointerMove={handleResizePointerMove}
        onPointerUp={handleResizePointerUp}
        onPointerCancel={handleResizePointerUp}
        onLostPointerCapture={() => stopResizing()}
        onKeyDown={handleResizeKeyDown}
        className="group/resize absolute inset-y-0 right-0 z-10 hidden w-3 translate-x-1/2 cursor-col-resize touch-none border-0 bg-transparent p-0 focus:outline-none lg:block"
      >
        <span
          className={`pointer-events-none absolute inset-y-2 left-1/2 w-0.5 -translate-x-1/2 rounded-full ${isResizing ? 'bg-[#0d9488]' : 'bg-transparent group-hover/resize:bg-[#0d9488]/60 group-focus-visible/resize:bg-[#0d9488]'}`}
          aria-hidden="true"
        />
      </button>
      {importId && <AssetImportDialog categoryId={importId} onClose={() => setImportId(null)} onImport={(categoryId, names) => {
        dispatch({type:'IMPORT_ASSETS', payload:{categoryId,names}});
        setExpandedCategories(prev => new Set(prev).add(categoryId));
        setImportId(null);
      }}/>}
    </aside>
  );
};

export default Sidebar;
