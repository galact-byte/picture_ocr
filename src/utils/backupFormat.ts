import JSZip from 'jszip';
import { buildArchiveZip, loadArchiveImages, openArchiveZip, sha256Hex } from './archiveFormat';
import { imageRecordKey, stripInlineImageData, type StoredImage } from './imageStore';
import type { ProjectBackupSnapshot } from './db';
import {
  validateBackupDocument, validateBackupGroup, validateBackupPreset, validateLibraryBackupSnapshot,
  type LibraryBackupSnapshot,
} from './backupValidation';

export const BACKUP_FORMAT = 'evidence-backup';
export const BACKUP_VERSION = 1;
export const MAX_BACKUP_BYTES = 4 * 1024 * 1024 * 1024;
const BACKUP_FILE = 'backup.json';
const HEX64 = /^[0-9a-f]{64}$/;
const IDENTITY = /^[a-zA-Z0-9_-]{1,64}$/;

type BackupProject = Omit<ProjectBackupSnapshot, 'images'>;
export interface BackupIdentity {
  libraryId: string;
  generationId: string;
  createdAt: number;
  appVersion: string;
}

type BackupContent =
  | { kind: 'project'; project: BackupProject; packageChecksum: string; archiveChecksum: string }
  | { kind: 'library'; metadata: LibraryBackupSnapshot };
export type BackupManifest = BackupIdentity & BackupContent & {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  signature: string;
  checksum: string;
};
export interface BuiltBackup {
  blob: Blob;
  manifest: BackupManifest;
  signature: string;
}
export interface OpenedBackup {
  manifest: BackupManifest;
  images: StoredImage[];
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateIdentity(value: unknown): asserts value is BackupIdentity {
  if (!record(value) || typeof value.libraryId !== 'string' || !IDENTITY.test(value.libraryId)
    || typeof value.generationId !== 'string' || !IDENTITY.test(value.generationId)
    || typeof value.createdAt !== 'number' || !Number.isFinite(value.createdAt) || value.createdAt < 0
    || typeof value.appVersion !== 'string' || !value.appVersion) throw new Error('备份的库身份、代际或时间无效');
}

function validateProject(raw: unknown): asserts raw is BackupProject {
  if (!record(raw) || !record(raw.document) || typeof raw.document.id !== 'string') throw new Error('备份缺少原系统文档');
  validateBackupDocument(raw.document, raw.document.id);
  if (raw.group !== null) validateBackupGroup(raw.group);
  if ((raw.document.groupId ?? null) !== (raw.group?.id ?? null)) throw new Error('备份的项目组归属不一致');
  validateBackupPreset(raw.defaultPreset);
}

async function digest(value: unknown): Promise<string> {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(value)));
}

async function finish(zip: JSZip, identity: BackupIdentity, content: BackupContent, signature: string): Promise<BuiltBackup> {
  validateIdentity(identity);
  const payload = { format: BACKUP_FORMAT, version: BACKUP_VERSION, ...identity, ...content, signature } as const;
  const manifest: BackupManifest = { ...payload, checksum: await digest(payload) };
  zip.file(BACKUP_FILE, JSON.stringify(manifest));
  const blob = await zip.generateAsync({ type: 'blob', mimeType: 'application/zip' });
  if (blob.size === 0 || blob.size > MAX_BACKUP_BYTES) throw new Error('单个备份文件超过支持的大小');
  return { blob, manifest, signature };
}

/** 在压缩和写盘前核对内容；图片字节、备注、归属和真实预设都参与签名。 */
export async function projectBackupSignature(snapshot: ProjectBackupSnapshot): Promise<string> {
  validateProject(snapshot);
  const ids = snapshot.document.assets.flatMap(asset => asset.items.flatMap(item => item.images.map(image => image.id)));
  const project = { document: stripInlineImageData(snapshot.document, new Set(ids)), group: snapshot.group, defaultPreset: snapshot.defaultPreset };
  const images = [];
  for (const image of [...snapshot.images].sort((a, b) => a.imageId.localeCompare(b.imageId))) {
    images.push([image.imageId, await digest(image.data)]);
  }
  return digest({ kind: 'project', project, images });
}
export async function libraryBackupSignature(metadata: LibraryBackupSnapshot): Promise<string> {
  validateLibraryBackupSnapshot(metadata);
  return digest({ kind: 'library', metadata });
}

/** 同一快照生成普通数据包和独立恢复信息，照片不重编码、不重复嵌入文档 JSON。 */
export async function buildProjectBackup(snapshot: ProjectBackupSnapshot, identity: BackupIdentity): Promise<BuiltBackup> {
  validateIdentity(identity);
  validateProject(snapshot);
  const records = new Map(snapshot.images.map(image => [image.imageId, image]));
  const ids = snapshot.document.assets.flatMap(asset => asset.items.flatMap(item => item.images.map(image => image.id)));
  if (records.size !== snapshot.images.length || records.size !== ids.length) throw new Error('系统备份的图片集合不完整');
  const hydrated = {
    ...snapshot.document,
    assets: snapshot.document.assets.map(asset => ({ ...asset, items: asset.items.map(item => ({
      ...item,
      images: item.images.map(image => {
        const stored = records.get(image.id);
        if (!stored || stored.projectId !== snapshot.document.id || stored.key !== imageRecordKey(snapshot.document.id, image.id)
          || typeof stored.data !== 'string' || !/^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/]+={0,2}$/.test(stored.data)) {
          throw new Error(`图片「${image.fileName || image.id}」缺失或归属错误，不能备份`);
        }
        return { ...image, data: stored.data };
      }),
    })) })),
  };
  const project = { document: stripInlineImageData(snapshot.document, new Set(ids)), group: snapshot.group, defaultPreset: snapshot.defaultPreset };
  const built = await buildArchiveZip({ doc: hydrated, group: snapshot.group, archivedAt: identity.createdAt, appVersion: identity.appVersion });
  if (new Set(built.manifest.images.map(image => image.path)).size !== ids.length
    || built.manifest.images.some(image => !/^images\/[^/\\]+$/.test(image.path) || image.path.includes('..'))) {
    throw new Error('备份图片文件名冲突或路径无效');
  }
  const packageChecksum = await sha256Hex(await built.zip.file('manifest.json')!.async('uint8array'));
  const archiveChecksum = await sha256Hex(await built.zip.file('archive.json')!.async('uint8array'));
  const signature = await projectBackupSignature(snapshot);
  return finish(built.zip, identity, { kind: 'project', project, packageChecksum, archiveChecksum }, signature);
}

export async function buildLibraryBackup(metadata: LibraryBackupSnapshot, identity: BackupIdentity): Promise<BuiltBackup> {
  validateLibraryBackupSnapshot(metadata);
  return finish(new JSZip(), identity, { kind: 'library', metadata }, await libraryBackupSignature(metadata));
}

/** 只读校验；成功返回才能显示为可恢复副本或计入轮换，不修改任何源库。 */
export async function openBackup(blob: Blob): Promise<OpenedBackup> {
  if (blob.size === 0 || blob.size > MAX_BACKUP_BYTES) throw new Error('备份文件大小无效或超过支持的上限');
  let zip: JSZip;
  let raw: unknown;
  try {
    zip = await JSZip.loadAsync(blob);
    const file = zip.file(BACKUP_FILE);
    if (!file) throw new Error('缺少 backup.json');
    raw = JSON.parse(await file.async('string'));
  } catch {
    throw new Error('备份文件损坏或缺少独立备份清单');
  }
  if (!record(raw) || raw.format !== BACKUP_FORMAT || raw.version !== BACKUP_VERSION) throw new Error('不支持的备份格式或版本');
  const { checksum, ...payload } = raw;
  if (typeof checksum !== 'string' || !HEX64.test(checksum) || await digest(payload) !== checksum) throw new Error('备份文档或元数据摘要不一致');
  if (typeof raw.signature !== 'string' || !HEX64.test(raw.signature)) throw new Error('备份内容签名无效');
  // 字段完成运行时校验后，才向调用方公开带领域类型的清单。
  validateIdentity(raw);
  let images: StoredImage[] = [];
  let signature: string;
  if (raw.kind === 'library') {
    validateLibraryBackupSnapshot(raw.metadata);
    if (Object.values(zip.files).some(file => !file.dir && file.name !== BACKUP_FILE)) throw new Error('库级元数据副本包含非预期文件');
    signature = await digest({ kind: 'library', metadata: raw.metadata });
  } else if (raw.kind === 'project') {
    validateProject(raw.project);
    const packageFile = zip.file('manifest.json');
    const archiveFile = zip.file('archive.json');
    if (!packageFile || !archiveFile || await sha256Hex(await packageFile.async('uint8array')) !== raw.packageChecksum
      || await sha256Hex(await archiveFile.async('uint8array')) !== raw.archiveChecksum) throw new Error('备份中的数据包或图片清单摘要不一致');
    const archive = await openArchiveZip(zip);
    const document = raw.project.document;
    if (archive.manifest.projectId !== document.id || archive.manifest.groupId !== (document.groupId ?? null)) throw new Error('备份的系统或组身份不一致');
    const refs = document.assets.flatMap(asset => asset.items.flatMap(item => item.images));
    const entries = new Set(archive.manifest.images.map(image => image.id));
    if (refs.length !== entries.size || refs.some(image => !entries.has(image.id) || image.data !== undefined)
      || new Set(archive.manifest.images.map(image => image.path)).size !== entries.size
      || archive.manifest.images.some(image => !/^images\/[^/\\]+$/.test(image.path) || image.path.includes('..'))) {
      throw new Error('备份原文档和图片清单不一致');
    }
    const ownedFiles = new Set([BACKUP_FILE, 'manifest.json', 'archive.json', ...archive.manifest.images.map(image => image.path)]);
    if (Object.values(zip.files).some(file => !file.dir && !ownedFiles.has(file.name))) throw new Error('系统副本包含非预期文件，不能纳入备份轮换');
    images = await loadArchiveImages(archive);
    signature = await projectBackupSignature({ ...raw.project, images });
  } else throw new Error('备份类型无效');
  if (signature !== raw.signature) throw new Error('备份内容与记录的签名不一致');
  return { manifest: raw as unknown as BackupManifest, images };
}
