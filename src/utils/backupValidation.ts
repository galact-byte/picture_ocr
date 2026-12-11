import type { ProjectDocument, ProjectGroup, ProjectPreset } from '../types';
import { LEGACY_PROFILE, parsePreset } from './preset';

export type BackupDefaultPreset = { id: 'defaultPreset'; preset: ProjectPreset } | null;
export interface LibraryBackupSnapshot {
  groups: ProjectGroup[];
  defaultPreset: BackupDefaultPreset;
  legacyPresetOnboarding: { id: 'legacyPresetOnboarding'; choice: 'legacy' | 'generic' } | null;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 只校验，不归一化、补默认或改写来源对象；用于读库及备份文件边界。 */
export function validateBackupDocument(raw: unknown, projectId: string): asserts raw is ProjectDocument {
  const meta = record(raw) ? raw.meta : undefined;
  if (!record(raw) || typeof projectId !== 'string' || !projectId || raw.id !== projectId || !record(meta)
    || !['projectCode', 'projectName', 'unitName', 'systemName', 'reportDate'].every(key => typeof meta[key] === 'string')
    || !Number.isFinite(raw.createdAt) || !Number.isFinite(raw.updatedAt)
    || (raw.groupId !== undefined && raw.groupId !== null && (typeof raw.groupId !== 'string' || !raw.groupId))
    || !Array.isArray(raw.categories) || !Array.isArray(raw.assets)
    || (raw.archive !== undefined && raw.archive !== null)) {
    throw new Error(`系统 ${projectId} 文档无效，不能建立或恢复备份`);
  }
  parsePreset({ version: 1, name: '备份结构校验', categories: raw.categories, profile: raw.profile ?? LEGACY_PROFILE });
  const categoryIds = new Set(raw.categories.map(category => category.id));
  const assets = new Set<string>();
  const images = new Set<string>();
  for (const asset of raw.assets) {
    if (!record(asset) || typeof asset.id !== 'string' || !asset.id || assets.has(asset.id)
      || typeof asset.name !== 'string' || !categoryIds.has(asset.categoryId) || !Array.isArray(asset.items)) {
      throw new Error(`系统 ${projectId} 资产结构无效`);
    }
    assets.add(asset.id);
    const items = new Set<string>();
    for (const item of asset.items) {
      if (!record(item) || typeof item.id !== 'string' || !item.id || items.has(item.id) || typeof item.label !== 'string'
        || typeof item.required !== 'boolean' || (item.fromTemplateId !== null && typeof item.fromTemplateId !== 'string')
        || !Array.isArray(item.images)) {
        throw new Error(`系统 ${projectId} 检查项结构无效`);
      }
      items.add(item.id);
      for (const image of item.images) {
        if (!record(image) || typeof image.id !== 'string' || !image.id || images.has(image.id) || typeof image.fileName !== 'string'
          || typeof image.caption !== 'string' || typeof image.uploadedAt !== 'string'
          || (image.data !== undefined && typeof image.data !== 'string')) {
          throw new Error(`系统 ${projectId} 图片引用无效或重复`);
        }
        images.add(image.id);
      }
    }
  }
}

export function validateBackupGroup(raw: unknown): asserts raw is ProjectGroup {
  if (!record(raw) || typeof raw.id !== 'string' || !raw.id
    || !['projectCode', 'projectName', 'unitName', 'reportDate'].every(key => typeof raw[key] === 'string')
    || !Number.isFinite(raw.createdAt) || !Number.isFinite(raw.updatedAt)) {
    throw new Error('备份中的项目组记录无效');
  }
  if (raw.profile !== undefined) parsePreset({ version: 1, name: '项目组配置校验', categories: [], profile: raw.profile });
}

export function validateBackupPreset(raw: unknown): asserts raw is BackupDefaultPreset {
  if (raw === null) return;
  if (!record(raw) || raw.id !== 'defaultPreset') throw new Error('备份中的默认预设记录无效');
  parsePreset(raw.preset);
}

export function validateLibraryBackupSnapshot(raw: unknown): asserts raw is LibraryBackupSnapshot {
  if (!record(raw) || !Array.isArray(raw.groups)) throw new Error('备份缺少库级元数据');
  const ids = new Set<string>();
  for (const group of raw.groups) {
    validateBackupGroup(group);
    if (ids.has(group.id)) throw new Error('备份中存在重复项目组');
    ids.add(group.id);
  }
  validateBackupPreset(raw.defaultPreset);
  const onboarding = raw.legacyPresetOnboarding;
  if (onboarding !== null && (!record(onboarding) || onboarding.id !== 'legacyPresetOnboarding'
    || (onboarding.choice !== 'legacy' && onboarding.choice !== 'generic'))) {
    throw new Error('备份中的默认预设引导记录无效');
  }
}
