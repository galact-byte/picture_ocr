import { createDirectoryHandleTarget, type ArchiveTarget } from './archiveTarget';
import { sha256Hex } from './archiveFormat';
import { MAX_BACKUP_BYTES, openBackup, type BackupManifest, type BuiltBackup } from './backupFormat';

const INDEX_FILE = 'index.json';
const MARKER_FILE = 'library.json';
const ID = /^[a-zA-Z0-9_-]{1,64}$/;
const HASH = /^[0-9a-f]{64}$/;

export interface BackupEntry {
  fileName: string;
  kind: 'project' | 'library';
  projectId: string | null;
  generationId: string;
  createdAt: number;
  signature: string;
  checksum: string;
  bytes: number;
}
export interface BackupCatalog {
  format: 'evidence-backup-index';
  version: 1;
  libraryId: string;
  entries: BackupEntry[];
  checksum: string;
}
/** 每个 target 只能访问一个已绑定 libraryId 的程序专用目录。 */
export interface BackupTarget extends ArchiveTarget {
  libraryId: string;
  readCatalog(): Promise<unknown>;
  writeCatalog(catalog: BackupCatalog, expectedChecksum: string): Promise<void>;
  remove(name: string): Promise<void>;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fileName(libraryId: string, generationId: string): string {
  if (!ID.test(libraryId) || !ID.test(generationId)) throw new Error('备份库或代际身份无效');
  return `backup-${libraryId}-${generationId}.zip`;
}

async function digest(value: unknown): Promise<string> {
  return sha256Hex(new TextEncoder().encode(JSON.stringify(value)));
}

async function seal(libraryId: string, entries: BackupEntry[]): Promise<BackupCatalog> {
  const content = { format: 'evidence-backup-index', version: 1, libraryId, entries } as const;
  return { ...content, checksum: await digest(content) };
}

export async function loadBackupCatalog(target: BackupTarget): Promise<BackupCatalog> {
  const raw = await target.readCatalog();
  if (!record(raw) || raw.format !== 'evidence-backup-index' || raw.version !== 1 || raw.libraryId !== target.libraryId
    || !Array.isArray(raw.entries) || typeof raw.checksum !== 'string' || !HASH.test(raw.checksum)) throw new Error('备份目录账本无效，已停止写入与轮换');
  const { checksum, ...content } = raw;
  if (await digest(content) !== checksum) throw new Error('备份目录账本摘要不一致，已停止写入与轮换');
  const names = new Set<string>();
  for (const entry of raw.entries) {
    if (!record(entry) || typeof entry.generationId !== 'string' || !ID.test(entry.generationId)
      || entry.fileName !== fileName(target.libraryId, entry.generationId) || names.has(entry.fileName)
      || (entry.kind !== 'project' && entry.kind !== 'library')
      || (entry.kind === 'project' ? typeof entry.projectId !== 'string' || !entry.projectId : entry.projectId !== null)
      || typeof entry.createdAt !== 'number' || !Number.isFinite(entry.createdAt) || entry.createdAt < 0
      || typeof entry.signature !== 'string' || !HASH.test(entry.signature) || typeof entry.checksum !== 'string' || !HASH.test(entry.checksum)
      || typeof entry.bytes !== 'number' || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 || entry.bytes > MAX_BACKUP_BYTES) {
      throw new Error('备份目录包含无效或重复的副本记录');
    }
    names.add(entry.fileName);
  }
  return raw as unknown as BackupCatalog;
}

function entryFor(manifest: BackupManifest, bytes: number): BackupEntry {
  return {
    fileName: fileName(manifest.libraryId, manifest.generationId), kind: manifest.kind,
    projectId: manifest.kind === 'project' ? manifest.project.document.id : null,
    generationId: manifest.generationId, createdAt: manifest.createdAt,
    signature: manifest.signature, checksum: manifest.checksum, bytes,
  };
}

export async function verifyBackupEntry(target: BackupTarget, entry: BackupEntry): Promise<void> {
  const blob = await target.read(entry.fileName);
  const opened = await openBackup(blob);
  if (opened.manifest.libraryId !== target.libraryId || JSON.stringify(entryFor(opened.manifest, blob.size)) !== JSON.stringify(entry)) {
    throw new Error('磁盘副本与目录登记的信息不一致');
  }
}

/** 新文件 → 磁盘读回 → 提交并读回账本 → 轮换；任何前置失败都不删除旧文件。 */
export async function commitBackup(target: BackupTarget, built: BuiltBackup): Promise<{
  status: 'written' | 'unchanged'; catalog: BackupCatalog; warnings: string[];
}> {
  if (built.manifest.libraryId !== target.libraryId) throw new Error('不能向另一库的目录写入副本');
  if (!navigator.locks) throw new Error('当前环境缺少安全备份锁，不能执行备份轮换');
  return navigator.locks.request(`evidence-backup:${target.libraryId}`, async () => {
    const catalog = await loadBackupCatalog(target);
    const entry = entryFor(built.manifest, built.blob.size);
    const sameScope = (item: BackupEntry) => item.kind === entry.kind && item.projectId === entry.projectId;
    const history = catalog.entries.filter(sameScope);
    if (history[0]?.signature === entry.signature) {
      try {
        await verifyBackupEntry(target, history[0]);
        return { status: 'unchanged', catalog, warnings: [] };
      } catch { /* 原副本已失效时仍允许生成新的可用副本，绝不按未变更跳过。 */ }
    }
    await target.write(entry.fileName, built.blob);
    await verifyBackupEntry(target, entry);
    const keep: BackupEntry[] = [entry];
    const prune: BackupEntry[] = [];
    const warnings: string[] = [];
    let previousValid = false;
    for (const old of history) {
      try {
        await verifyBackupEntry(target, old);
        if (previousValid) prune.push(old);
        else { keep.push(old); previousValid = true; }
      } catch (error) {
        keep.push(old);
        warnings.push(`旧副本「${old.fileName}」读取或校验失败，已保留：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const next = await seal(target.libraryId, [...keep, ...catalog.entries.filter(item => !sameScope(item))]);
    await target.writeCatalog(next, catalog.checksum);
    const persisted = await loadBackupCatalog(target);
    if (persisted.checksum !== next.checksum) throw new Error('备份目录账本读回不一致，未执行旧副本轮换');
    for (const old of prune) {
      try {
        // 账本提交期间文件可能被外部替换，删除前重新确认内容仍属于原代际。
        await verifyBackupEntry(target, old);
        await target.remove(old.fileName);
      } catch (error) { warnings.push(`旧副本「${old.fileName}」未能轮换：${error instanceof Error ? error.message : String(error)}`); }
    }
    return { status: 'written', catalog: persisted, warnings };
  });
}

/** 只持有受限目标标识；桌面文件路径、文件归属和删除授权由主进程再次检查。 */
export async function createDesktopBackupTarget(choice: BackupDirectoryChoice): Promise<BackupTarget> {
  const bridge = window.evidenceBackup;
  if (!bridge) throw new Error('桌面备份能力不可用');
  const target: BackupTarget = {
    label: choice.label, sameDriveAsData: choice.sameDriveAsData, libraryId: choice.libraryId,
    async exists(name) { return bridge.exists(choice.targetId, name); },
    async write(name, blob) { await bridge.writeFile(choice.targetId, name, new Uint8Array(await blob.arrayBuffer())); },
    async read(name) { const bytes = await bridge.readFile(choice.targetId, name); return new Blob([new Uint8Array(bytes)]); },
    async remove(name) { await bridge.removeFile(choice.targetId, name); },
    async readCatalog() { return bridge.readCatalog(choice.targetId); },
    async writeCatalog(catalog, expectedChecksum) { await bridge.writeCatalog(choice.targetId, catalog, expectedChecksum); },
  };
  await loadBackupCatalog(target);
  return target;
}

/** Web 目录适配器；生产调用方须传入用户明确选择目录内的独立子目录，不用 OPFS。 */
export async function createDirectoryBackupTarget(
  dir: FileSystemDirectoryHandle, libraryId: string, options: { create?: boolean } = {},
): Promise<BackupTarget> {
  if (!ID.test(libraryId)) throw new Error('备份库身份无效');
  const writeJson = async (name: string, value: unknown) => {
    const handle = await dir.getFileHandle(name, { create: true });
    const writer = await handle.createWritable();
    try { await writer.write(JSON.stringify(value)); await writer.close(); }
    catch (error) { await writer.abort().catch(() => undefined); throw error; }
  };
  const readJson = async (name: string): Promise<unknown> => JSON.parse(await (await (await dir.getFileHandle(name)).getFile()).text());
  const checkMarker = async () => {
    const marker = await readJson(MARKER_FILE);
    if (!record(marker) || marker.format !== 'evidence-backup-directory' || marker.version !== 1 || marker.libraryId !== libraryId) {
      throw new Error('备份目录不属于当前库，不能写入或轮换');
    }
  };
  let markerExists = true;
  try { await dir.getFileHandle(MARKER_FILE); }
  catch (error) {
    if (!(error instanceof DOMException) || error.name !== 'NotFoundError') throw error;
    markerExists = false;
  }
  if (!markerExists) {
    if (!options.create) throw new Error('备份目录身份文件缺失，不能视为首次使用');
    const entries = dir as FileSystemDirectoryHandle & { values(): AsyncIterableIterator<FileSystemHandle> };
    if (!(await entries.values().next()).done) throw new Error('不能接管没有身份标记的非空备份目录');
    await writeJson(INDEX_FILE, await seal(libraryId, []));
    await writeJson(MARKER_FILE, { format: 'evidence-backup-directory', version: 1, libraryId });
  }
  await checkMarker();
  const archive = createDirectoryHandleTarget(dir);
  const checkName = (name: string) => {
    const prefix = `backup-${libraryId}-`;
    if (!name.startsWith(prefix) || !name.endsWith('.zip') || !ID.test(name.slice(prefix.length, -4))) throw new Error('不能访问未登记的备份文件名');
  };
  const target: BackupTarget = {
    ...archive, libraryId,
    async exists(name) { await checkMarker(); checkName(name); return archive.exists(name); },
    async write(name, blob) { await checkMarker(); checkName(name); await archive.write(name, blob); },
    async read(name) { await checkMarker(); checkName(name); return archive.read(name); },
    async remove(name) { await checkMarker(); checkName(name); await dir.removeEntry(name); },
    async readCatalog() { await checkMarker(); return readJson(INDEX_FILE); },
    async writeCatalog(catalog, expectedChecksum) {
      if ((await loadBackupCatalog(target)).checksum !== expectedChecksum) throw new Error('备份目录已被其他操作更新，请重试');
      await writeJson(INDEX_FILE, catalog);
    },
  };
  await loadBackupCatalog(target);
  return target;
}
