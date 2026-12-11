// 独立备份文件边界。真实路径只在主进程保存；目录内仅管理本库的独占新文件与已登记轮换项。
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { driveOf } = require('./archiveFiles.cjs');
const fsp = fs.promises;
const ID = /^[a-zA-Z0-9_-]{1,64}$/;
const HASH = /^[0-9a-f]{64}$/;
const MAX_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const queues = new Map();
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function assertId(id) {
  if (typeof id !== 'string' || !ID.test(id)) throw new Error('备份库身份无效。');
}
function contains(parent, child) {
  const relative = path.relative(parent.toLowerCase(), child.toLowerCase());
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}
async function physicalPath(dir) {
  try { return await fsp.realpath(dir); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = path.dirname(dir);
    if (parent === dir) throw error;
    return path.join(await physicalPath(parent), path.basename(dir));
  }
}
async function regularFile(file, maximum) {
  const stat = await fsp.lstat(file);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('备份文件不能是符号链接、目录或特殊文件。');
  if (stat.size > maximum) throw new Error('备份文件大小超过支持的上限。');
  return fsp.readFile(file);
}
async function readJson(file) {
  return JSON.parse((await regularFile(file, MAX_JSON_BYTES)).toString('utf8'));
}
async function atomicJson(file, value) {
  try { await regularFile(file, MAX_JSON_BYTES); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temporary = `${file}.${crypto.randomUUID()}.partial`;
  try {
    const handle = await fsp.open(temporary, 'wx');
    try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); }
    finally { await handle.close(); }
    await fsp.rename(temporary, file);
  } finally { await fsp.rm(temporary, { force: true }); }
}
function validateCatalog(value, libraryId) {
  if (!record(value) || value.format !== 'evidence-backup-index' || value.version !== 1 || value.libraryId !== libraryId
    || !Array.isArray(value.entries) || typeof value.checksum !== 'string' || !HASH.test(value.checksum)) throw new Error('备份目录账本无效。');
  const { checksum, ...payload } = value;
  if (hash(JSON.stringify(payload)) !== checksum) throw new Error('备份目录账本摘要不一致。');
  const names = new Set();
  for (const entry of value.entries) {
    if (!record(entry) || typeof entry.generationId !== 'string' || !ID.test(entry.generationId)
      || entry.fileName !== `backup-${libraryId}-${entry.generationId}.zip` || names.has(entry.fileName)
      || !['project', 'library'].includes(entry.kind)
      || (entry.kind === 'project' ? typeof entry.projectId !== 'string' || !entry.projectId : entry.projectId !== null)
      || typeof entry.createdAt !== 'number' || !Number.isFinite(entry.createdAt) || entry.createdAt < 0
      || typeof entry.signature !== 'string' || !HASH.test(entry.signature) || typeof entry.checksum !== 'string' || !HASH.test(entry.checksum)
      || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 || entry.bytes > MAX_BYTES) throw new Error('备份目录包含无效的副本登记。');
    names.add(entry.fileName);
  }
  return value;
}
async function serialized(key, run) {
  const previous = queues.get(key) || Promise.resolve();
  const current = previous.catch(() => {}).then(run);
  queues.set(key, current);
  try { return await current; }
  finally { if (queues.get(key) === current) queues.delete(key); }
}

/** configDir 及 getProtectedDirs 必须由主进程构造，不接受渲染进程提供的路径。 */
function createBackupFiles({ configDir, showOpenDialog, getProtectedDirs }) {
  const targets = new Map();
  const configFile = libraryId => { assertId(libraryId); return path.join(configDir, `backup-${libraryId}.json`); };
  async function checkOutsideData(dir) {
    for (const protectedDir of [...getProtectedDirs(), configDir]) {
      const real = await physicalPath(path.resolve(protectedDir));
      if (contains(real, dir) || contains(dir, real)) throw new Error('备份目录不能与数据目录、迁移旧副本或配置目录重叠。');
    }
  }
  async function checkRoot(target) {
    const stat = await fsp.lstat(target.dir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('备份目录不能是符号链接或目录联接。');
    if ((await fsp.realpath(target.dir)).toLowerCase() !== target.dir.toLowerCase()) throw new Error('备份目录的实际路径已变化。');
    await checkOutsideData(target.dir);
    const marker = await readJson(path.join(target.dir, 'library.json'));
    if (!record(marker) || marker.format !== 'evidence-backup-directory' || marker.version !== 1 || marker.libraryId !== target.libraryId) {
      throw new Error('备份目录身份不属于当前库。');
    }
  }
  async function resolve(targetId, name) {
    const target = targets.get(targetId);
    if (!target) throw new Error('备份目标已失效，请重新选择目录。');
    await checkRoot(target);
    if (name !== undefined) {
      const prefix = `backup-${target.libraryId}-`;
      if (typeof name !== 'string' || !name.startsWith(prefix) || !name.endsWith('.zip') || !ID.test(name.slice(prefix.length, -4))) throw new Error('备份文件名无效。');
    }
    return target;
  }
  async function catalogOf(target) {
    return validateCatalog(await readJson(path.join(target.dir, 'index.json')), target.libraryId);
  }
  // 轮换凭据绑定读回时的文件哈希，不能仅把账本中的文件名当作仍然存在的副本。
  async function retainedCopies(target, entries, expectedHashes = target.reads) {
    const copies = new Map();
    for (const entry of entries) {
      const expected = expectedHashes.get(entry.fileName);
      if (!expected) continue;
      try {
        const bytes = await regularFile(path.join(target.dir, entry.fileName), MAX_BYTES);
        if (bytes.length === entry.bytes && hash(bytes) === expected) copies.set(entry.fileName, expected);
      } catch { /* 不可读或已消失的文件不能计入保留份数。 */ }
    }
    if (copies.size < 2) throw new Error('轮换必须保留至少两份实际存在且与读回内容一致的副本。');
    return copies;
  }
  async function register(directory, libraryId) {
    const target = { dir: directory, libraryId, written: new Map(), reads: new Map(), pruning: new Map() };
    await checkRoot(target);
    await catalogOf(target);
    const targetId = crypto.randomUUID(); targets.set(targetId, target);
    return { targetId, label: directory, libraryId, drive: driveOf(directory), sameDriveAsData: driveOf(directory) === driveOf(getProtectedDirs()[0]) };
  }
  async function readConfig(libraryId) {
    try {
      const config = await readJson(configFile(libraryId));
      if (!record(config) || config.format !== 'evidence-backup-target' || config.version !== 1 || config.libraryId !== libraryId
        || typeof config.directory !== 'string' || !path.isAbsolute(config.directory)) throw new Error('配置字段无效');
      return config;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error(`无法读取备份配置：${error.message}`);
    }
  }
  function validatePreferences(config, libraryId) {
    if (!record(config) || config.version !== 1 || config.libraryId !== libraryId || !['manual', 'auto'].includes(config.mode)
      || !Number.isSafeInteger(config.revision) || config.revision < 0
      || (config.label !== undefined && typeof config.label !== 'string')
      || (config.lastSuccess !== undefined && (typeof config.lastSuccess !== 'number' || !Number.isFinite(config.lastSuccess) || config.lastSuccess < 0))
      || Object.keys(config).some(key => !['version', 'libraryId', 'mode', 'revision', 'label', 'lastSuccess'].includes(key))) throw new Error('备份设置损坏或版本不受支持。');
    return config;
  }
  const preferencesFile = libraryId => { assertId(libraryId); return path.join(configDir, `backup-preferences-${libraryId}.json`); };
  async function readPreferences(libraryId) {
    try { return validatePreferences(await readJson(preferencesFile(libraryId)), libraryId); }
    catch (error) {
      if (error.code === 'ENOENT') return { version: 1, libraryId, mode: 'manual', revision: 0 };
      throw error;
    }
  }
  return {
    readPreferences,
    async writePreferences(libraryId, config, expectedRevision) {
      return serialized(preferencesFile(libraryId), async () => {
        const before = await readPreferences(libraryId);
        validatePreferences(config, libraryId);
        if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || before.revision !== expectedRevision || config.revision !== expectedRevision + 1) throw new Error('备份设置已被其他窗口更新。');
        await fsp.mkdir(configDir, { recursive: true });
        await atomicJson(preferencesFile(libraryId), config);
        const persisted = await readPreferences(libraryId);
        if (JSON.stringify(persisted) !== JSON.stringify(config)) throw new Error('备份设置落盘读回不一致。');
        return persisted;
      });
    },
    async getDirectory(libraryId) {
      const config = await readConfig(libraryId);
      return config ? register(config.directory, libraryId) : null;
    },
    async chooseDirectory(libraryId) {
      assertId(libraryId);
      await readConfig(libraryId);
      const choice = await showOpenDialog({ title: '选择独立备份保存位置', properties: ['openDirectory', 'createDirectory'] });
      if (choice.canceled || !choice.filePaths?.[0]) return null;
      const selected = path.resolve(choice.filePaths[0]);
      const stat = await fsp.lstat(selected);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('保存位置不能是符号链接或目录联接。');
      const dir = path.join(await fsp.realpath(selected), `证据采集备份-${libraryId}`);
      await checkOutsideData(dir);
      await fsp.mkdir(dir, { recursive: true });
      const current = await fsp.lstat(dir);
      if (current.isSymbolicLink() || !current.isDirectory()) throw new Error('备份目录不能是符号链接或目录联接。');
      const names = await fsp.readdir(dir);
      if (names.length === 0) {
        const payload = { format: 'evidence-backup-index', version: 1, libraryId, entries: [] };
        await atomicJson(path.join(dir, 'index.json'), { ...payload, checksum: hash(JSON.stringify(payload)) });
        await atomicJson(path.join(dir, 'library.json'), { format: 'evidence-backup-directory', version: 1, libraryId });
      }
      const target = await register(dir, libraryId);
      await fsp.mkdir(configDir, { recursive: true });
      await atomicJson(configFile(libraryId), { format: 'evidence-backup-target', version: 1, libraryId, directory: dir });
      if ((await readConfig(libraryId))?.directory !== dir) throw new Error('备份目标配置读回失败。');
      return target;
    },
    async exists(targetId, name) {
      const target = await resolve(targetId, name);
      try { await fsp.lstat(path.join(target.dir, name)); return true; }
      catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    },
    async writeFile(targetId, name, bytes) {
      const target = await resolve(targetId, name);
      if (!(bytes instanceof Uint8Array) && !(bytes instanceof ArrayBuffer)) throw new Error('备份内容格式无效。');
      const buffer = bytes instanceof ArrayBuffer ? Buffer.from(bytes) : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      if (buffer.length === 0 || buffer.length > MAX_BYTES) throw new Error('备份内容大小无效。');
      const file = path.join(target.dir, name);
      const temporary = `${file}.${crypto.randomUUID()}.partial`;
      try {
        const handle = await fsp.open(temporary, 'wx');
        try { await handle.writeFile(buffer); await handle.sync(); }
        finally { await handle.close(); }
        try { await fsp.link(temporary, file); }
        catch (error) {
          if (error.code === 'EEXIST') throw new Error('同名备份文件已存在。');
          // 不支持硬链接的文件系统仍用独占复制，不能退化为可能覆盖目标的 rename。
          await fsp.copyFile(temporary, file, fs.constants.COPYFILE_EXCL);
        }
        target.written.set(name, hash(buffer));
      } finally { await fsp.rm(temporary, { force: true }); }
    },
    async readFile(targetId, name) {
      const target = await resolve(targetId, name);
      const bytes = await regularFile(path.join(target.dir, name), MAX_BYTES);
      target.reads.set(name, hash(bytes));
      return bytes;
    },
    async readCatalog(targetId) { return catalogOf(await resolve(targetId)); },
    async writeCatalog(targetId, value, expectedChecksum) {
      const target = await resolve(targetId);
      return serialized(target.dir, async () => {
        await checkRoot(target);
        const before = await catalogOf(target);
        if (before.checksum !== expectedChecksum) throw new Error('备份目录已被其他操作更新。');
        const next = validateCatalog(value, target.libraryId);
        const prior = new Map(before.entries.map(entry => [entry.fileName, entry]));
        for (const entry of next.entries) {
          const old = prior.get(entry.fileName);
          if (old ? JSON.stringify(entry) !== JSON.stringify(old) : !target.written.has(entry.fileName)
            || target.written.get(entry.fileName) !== target.reads.get(entry.fileName)) throw new Error('副本未由本目标写入并读回，不能登记。');
          if (!old) {
            const bytes = await regularFile(path.join(target.dir, entry.fileName), MAX_BYTES);
            if (bytes.length !== entry.bytes || hash(bytes) !== target.written.get(entry.fileName)) throw new Error('副本在读回后发生变化或被替换，不能登记。');
          }
        }
        const names = new Set(next.entries.map(entry => entry.fileName));
        const removed = before.entries.filter(entry => !names.has(entry.fileName));
        const authorizations = new Map();
        for (const entry of removed) {
          const retained = next.entries.filter(item => item.kind === entry.kind && item.projectId === entry.projectId);
          if (retained.length < 2) throw new Error('轮换必须保留同一系统或库级元数据的至少两份副本。');
          if (!target.reads.has(entry.fileName)) throw new Error('未读回的旧副本不能授权轮换。');
          authorizations.set(entry.fileName, { hash: target.reads.get(entry.fileName), copies: await retainedCopies(target, retained) });
        }
        await atomicJson(path.join(target.dir, 'index.json'), next);
        const persisted = await catalogOf(target);
        if (persisted.checksum !== next.checksum) throw new Error('备份目录账本读回不一致。');
        for (const [name, authorization] of authorizations) target.pruning.set(name, authorization);
        return persisted;
      });
    },
    async removeFile(targetId, name) {
      const target = await resolve(targetId, name);
      return serialized(target.dir, async () => {
        await checkRoot(target);
        const authorization = target.pruning.get(name);
        const catalog = await catalogOf(target);
        if (!authorization || catalog.entries.some(entry => entry.fileName === name)) throw new Error('该文件没有已提交的轮换删除授权。');
        if (hash(await regularFile(path.join(target.dir, name), MAX_BYTES)) !== authorization.hash) throw new Error('旧副本已被替换或内容发生变化，未执行删除。');
        await retainedCopies(target, catalog.entries, authorization.copies);
        await fsp.unlink(path.join(target.dir, name));
        target.pruning.delete(name); target.reads.delete(name); target.written.delete(name);
      });
    },
  };
}
module.exports = { createBackupFiles };
