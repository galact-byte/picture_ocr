import React from 'react';
import AppLogo from '../AppLogo';
import { LIST_ACTION_CLASS } from './projectListUi';

interface ProjectListHeaderProps {
  search: string;
  searchLabel: string;
  showSelection: boolean;
  selectedCount: number;
  exportDisabled: boolean;
  onExportSelected: () => void;
  onSearchChange: (value: string) => void;
  onDeleteSelected: () => void;
  onCreateProject: () => void;
  onOpenStorageSettings: () => void;
  onOpenPresetSettings: () => void;
  onOpenUpdate?: () => void;
  updateAvailable?: boolean;
}

const ProjectListHeader: React.FC<ProjectListHeaderProps> = ({
  search,
  searchLabel,
  showSelection,
  selectedCount,
  exportDisabled,
  onExportSelected,
  onSearchChange,
  onDeleteSelected,
  onCreateProject,
  onOpenStorageSettings,
  onOpenPresetSettings,
  onOpenUpdate,
  updateAvailable,
}) => {
  const ghostButton = 'inline-flex h-11 min-w-11 items-center justify-center gap-2 rounded-[10px] border border-transparent bg-transparent px-3 text-sm font-medium text-[#556072] transition-all hover:bg-[#edf1f6] hover:text-[#1c2230] active:translate-y-px focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0d9488] disabled:cursor-not-allowed disabled:opacity-35';

  return (
    <div className="mx-auto max-w-[1260px] px-4 pt-5 sm:px-6">
      <header className="rounded-[18px] border border-[#e3e7ef] bg-white/90 px-4 py-2.5 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_6px_20px_rgba(15,23,42,0.04)] backdrop-blur-md">
        <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between xl:gap-4">
          <div className="flex shrink-0 items-center gap-2.5 pl-0.5">
            <AppLogo className="h-9 w-9" />
            <h1 className="whitespace-nowrap text-[16.5px] font-bold tracking-[-0.02em] text-[#1c2230] sm:text-lg">证据采集平台</h1>
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2 xl:flex-wrap">
            <label className="flex h-11 min-w-0 basis-full items-center rounded-[10px] border border-[#e3e7ef] bg-[#f4f6fa] px-3 text-[#8a94a6] transition-all focus-within:border-[#0d9488] focus-within:bg-white focus-within:ring-2 focus-within:ring-[#0d9488]/15 sm:basis-[16rem] sm:flex-1 xl:w-[320px] xl:flex-none">
              <svg className="mr-2.5 h-4 w-4 flex-shrink-0 text-[#8a94a6]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-5.2-5.2M10.5 18a7.5 7.5 0 100-15 7.5 7.5 0 000 15z" />
              </svg>
              <input
                type="search"
                value={search}
                onChange={(event) => onSearchChange(event.target.value)}
                placeholder={searchLabel}
                aria-label={searchLabel}
                className="min-w-0 flex-1 bg-transparent text-sm text-[#1c2230] placeholder:text-[#98a2b3] focus:outline-none"
              />
            </label>
            {showSelection && <button type="button"
              onClick={onExportSelected}
              disabled={selectedCount === 0 || exportDisabled}
              className={`${LIST_ACTION_CLASS} border-[#b8e6e0] bg-[#edf9f7] text-[#0b665f] hover:bg-[#dbf3ef]`}
              title="批量 ZIP，解压后可逐个导入"
            >导出选中{selectedCount > 0 ? ` ${selectedCount}` : ''}</button>}
            {showSelection && <button
              type="button"
              onClick={onDeleteSelected}
              disabled={selectedCount === 0}
              className={`${ghostButton} min-w-[104px] hover:bg-[#fff1f2] hover:text-[#c53030]`}
              title="勾选系统后批量删除"
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.8 12.1A2 2 0 0116.2 21H7.8a2 2 0 01-2-1.9L5 7m5 4v6m4-6v6M9 7V4h6v3M4 7h16" />
              </svg>
              删除选中{selectedCount > 0 ? ` ${selectedCount}` : ''}
            </button>}
            {onOpenUpdate && <button type="button" onClick={onOpenUpdate} className={ghostButton} style={{ paddingInline: '10px' }} title={updateAvailable ? '发现新版本，点击查看更新' : '检查客户端更新'}>
              <svg className="h-4 w-4 text-[#8a94a6]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 12a9 9 0 0115.36-6.36L21 8m0-5v5h-5m5 4a9 9 0 01-15.36 6.36L3 16m5 0H3v5" />
              </svg>
              {updateAvailable ? '发现更新' : '检查更新'}
            </button>}
            <button
              type="button"
              onClick={onOpenStorageSettings}
              className={ghostButton}
              title="存储设置"
              aria-label="存储设置"
            >
              <svg className="h-4 w-4 text-[#8a94a6]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15a3 3 0 100-6 3 3 0 000 6z" />
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 11-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 11-2.83-2.83l-.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 110-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 112.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 114 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 112.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9c.2.61.74 1.05 1.38 1.15" />
              </svg>
              <span className="hidden sm:inline">存储设置</span>
            </button>
            <button
              type="button"
              onClick={onOpenPresetSettings}
              className={ghostButton}
              title="模板预设"
            >
              <svg className="h-4 w-4 text-[#8a94a6]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8l-5-5zm0 0v5h5" />
              </svg>
              模板预设
            </button>
            <button
              type="button"
              onClick={onCreateProject}
              className="ml-0.5 inline-flex h-11 min-w-[112px] items-center justify-center gap-1.5 rounded-[10px] border border-[#96dcd4] bg-[#e2f5f2] px-4 text-sm font-semibold text-[#0b665f] shadow-[inset_0_1px_0_rgba(255,255,255,0.85),0_1px_2px_rgba(13,148,136,0.10)] transition-all hover:border-[#78cfc5] hover:bg-[#d1efe9] active:translate-y-px focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0d9488]"
            >
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.2} d="M12 4v16m8-8H4" />
              </svg>
              新建项目
            </button>
          </div>
        </div>
        {showSelection && selectedCount > 0 && <p className="mt-2 text-right text-xs text-[#647084]">解压后可逐个导入</p>}
      </header>
    </div>
  );
};

export default ProjectListHeader;
