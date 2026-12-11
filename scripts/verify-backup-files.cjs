// 独立备份的真实文件系统边界；仅使用项目运行时内的合成目录。
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createBackupFiles } = require('../electron/backupFiles.cjs');

const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const seal = entries => {
  const value = { format: 'evidence-backup-index', version: 1, libraryId: 'library-one', entries };
  return { ...value, checksum: hash(JSON.stringify(value)) };
};
const entry = (generationId, bytes) => ({
  fileName: `backup-library-one-${generationId}.zip`, kind: 'library', projectId: null,
  generationId, createdAt: 1, signature: 'a'.repeat(64), checksum: 'b'.repeat(64), bytes,
});
(async () => {
  const root = fs.mkdtempSync(path.resolve('.trellis/.runtime/backup-files-'));
  const dataDir = path.join(root, 'data');
  const oldDir = path.join(root, 'old');
  const outDir = path.join(root, 'out');
  const configDir = path.join(root, 'config');
  for (const dir of [dataDir, oldDir, outDir]) fs.mkdirSync(dir);
  let selected = outDir;
  let protectedDirs = [dataDir, oldDir];
  const deps = { configDir, showOpenDialog: async () => ({ canceled: !selected, filePaths: selected ? [selected] : [] }), getProtectedDirs: () => protectedDirs };
  const files = createBackupFiles(deps);
  let passed = 0;
  const test = async (name, run) => {
    try { await run(); passed++; console.log(`PASS ${name}`); }
    catch (error) { error.message = `${name}: ${error.message}`; throw error; }
  };
  try {
    await test('未选择时不创建配置或备份目录，取消返回 null', async () => {
      assert.equal(await files.getDirectory('library-one'), null);
      assert.equal(fs.existsSync(configDir), false);
      selected = null;
      assert.equal(await files.chooseDirectory('library-one'), null);
      assert.equal(fs.existsSync(configDir), false);
      selected = outDir;
    });
    await test('偏好默认手动，固定位置跨实例持久化，并拒绝身份、版本及非法字段', async () => {
      const initial = await files.readPreferences('library-one');
      assert.deepEqual(initial, { version: 1, libraryId: 'library-one', mode: 'manual', revision: 0 });
      assert.equal(fs.existsSync(configDir), false);
      const automatic = { ...initial, mode: 'auto', revision: 1, label: '独立磁盘', lastSuccess: 123 };
      assert.deepEqual(await files.writePreferences('library-one', automatic, 0), automatic);
      assert.deepEqual(await createBackupFiles(deps).readPreferences('library-one'), automatic);
      for (const invalid of [{ version: 2 }, { libraryId: 'other' }, { revision: 1.5 }, { lastSuccess: -1 }, { directory: outDir }, { mode: 'unknown' }]) {
        await assert.rejects(files.writePreferences('library-one', { ...automatic, revision: 2, ...invalid }, 1));
      }
      await assert.rejects(files.readPreferences('../outside'));
    });
    await test('偏好 CAS 同代并发只提交一次，损坏设置拒绝读写且保留原文', async () => {
      const initial = await files.readPreferences('library-one');
      const raced = await Promise.allSettled([
        files.writePreferences('library-one', { ...initial, mode: 'manual', revision: 2 }, 1),
        files.writePreferences('library-one', { ...initial, mode: 'auto', revision: 2 }, 1),
      ]);
      assert.equal(raced.filter(value => value.status === 'fulfilled').length, 1);
      const prefsFile = path.join(configDir, 'backup-preferences-library-one.json');
      const good = fs.readFileSync(prefsFile);
      fs.writeFileSync(prefsFile, '{broken');
      await assert.rejects(files.readPreferences('library-one'));
      await assert.rejects(files.writePreferences('library-one', { ...initial, revision: 3 }, 2));
      assert.equal(fs.readFileSync(prefsFile, 'utf8'), '{broken');
      fs.writeFileSync(prefsFile, good);
    });
    await test('库身份和目录重叠必须在初始化前拒绝', async () => {
      await assert.rejects(files.chooseDirectory('../escape'));
      selected = dataDir;
      await assert.rejects(files.chooseDirectory('library-one'), /数据目录|重叠/);
      selected = oldDir;
      await assert.rejects(files.chooseDirectory('library-one'), /数据目录|重叠/);
      selected = outDir;
      assert.deepEqual(fs.readdirSync(dataDir), []);
      assert.deepEqual(fs.readdirSync(oldDir), []);
    });
    const target = await files.chooseDirectory('library-one');
    const dir = target.label;
    await test('仅初始化专用子目录，配置可跨实例读回', async () => {
      assert.equal(path.dirname(dir), outDir);
      assert.equal(target.libraryId, 'library-one');
      assert.match(target.targetId, /^[0-9a-f-]{36}$/);
      assert.deepEqual(fs.readdirSync(dir).sort(), ['index.json', 'library.json']);
      const again = await createBackupFiles(deps).getDirectory('library-one');
      assert.equal(again.label, dir);
      assert.equal((await files.readCatalog(target.targetId)).entries.length, 0);
    });
    await test('未知目标、其他库文件名和路径穿越均拒绝', async () => {
      for (const name of ['../escape.zip', '..\\escape.zip', 'library.json', 'backup-another-one.zip', 'backup-library-one-x.zip/other']) {
        await assert.rejects(files.writeFile(target.targetId, name, Buffer.from('x')));
        await assert.rejects(files.removeFile(target.targetId, name));
      }
      await assert.rejects(files.readFile('unknown', 'backup-library-one-one.zip'), /失效/);
    });
    const bytes = Buffer.from('synthetic backup payload');
    const one = entry('one', bytes.length);
    await test('独占写入、实际读回和同名拒绝，无 partial 残留', async () => {
      await files.writeFile(target.targetId, one.fileName, bytes);
      assert.deepEqual(await files.readFile(target.targetId, one.fileName), bytes);
      await assert.rejects(files.writeFile(target.targetId, one.fileName, Buffer.from('new')), /存在/);
      assert.equal(fs.readdirSync(dir).some(name => name.endsWith('.partial')), false);
      await assert.rejects(files.writeFile(target.targetId, 'backup-library-one-empty.zip', Buffer.alloc(0)), /大小/);
    });
    let catalog = await files.readCatalog(target.targetId);
    await test('账本只登记本次实际写入并读回的文件，不能接管外来文件', async () => {
      const foreign = entry('foreign', bytes.length);
      fs.writeFileSync(path.join(dir, foreign.fileName), bytes);
      await assert.rejects(files.writeCatalog(target.targetId, seal([foreign]), catalog.checksum), /写入|登记/);
      await assert.rejects(files.removeFile(target.targetId, foreign.fileName), /轮换|授权/);
      assert.deepEqual(fs.readFileSync(path.join(dir, foreign.fileName)), bytes);
      catalog = await files.writeCatalog(target.targetId, seal([one]), catalog.checksum);
      assert.deepEqual((await files.readCatalog(target.targetId)).entries, [one]);
    });
    await test('旧校验和与损坏账本不能覆盖有效目录账本', async () => {
      await assert.rejects(files.writeCatalog(target.targetId, seal([]), '0'.repeat(64)), /更新|一致/);
      const invalid = { ...seal([one]), checksum: '0'.repeat(64) };
      await assert.rejects(files.writeCatalog(target.targetId, invalid, catalog.checksum), /摘要/);
      assert.deepEqual((await files.readCatalog(target.targetId)).entries, [one]);
    });
    await test('主进程拒绝删除某个系统或库级元数据的最后两份登记', async () => {
      await assert.rejects(files.writeCatalog(target.targetId, seal([]), catalog.checksum), /两份|轮换/);
      assert.deepEqual((await files.readCatalog(target.targetId)).entries, [one]);
      for (const generation of ['two', 'three']) {
        const next = entry(generation, bytes.length);
        await files.writeFile(target.targetId, next.fileName, bytes);
        await files.readFile(target.targetId, next.fileName);
        catalog = await files.writeCatalog(target.targetId, seal([next, ...catalog.entries]), catalog.checksum);
        if (generation === 'two') await assert.rejects(files.writeCatalog(target.targetId, seal([next]), catalog.checksum), /两份|轮换/);
      }
    });
    await test('移除登记前不能删除，移除后也不能删掉被外部替换的文件', async () => {
      await assert.rejects(files.removeFile(target.targetId, one.fileName), /轮换|授权/);
      await files.readFile(target.targetId, one.fileName);
      catalog = await files.writeCatalog(target.targetId, seal(catalog.entries.filter(item => item.fileName !== one.fileName)), catalog.checksum);
      fs.writeFileSync(path.join(dir, one.fileName), 'user replacement');
      await assert.rejects(files.removeFile(target.targetId, one.fileName), /变化|替换/);
      assert.equal(fs.readFileSync(path.join(dir, one.fileName), 'utf8'), 'user replacement');
    });
    await test('合法轮换只删指定文件，不删目录或用户其他文件', async () => {
      const two = entry('two', bytes.length);
      const four = entry('four', bytes.length);
      await files.writeFile(target.targetId, four.fileName, bytes);
      await files.readFile(target.targetId, four.fileName);
      catalog = await files.writeCatalog(target.targetId, seal([four, ...catalog.entries]), catalog.checksum);
      catalog = await files.writeCatalog(target.targetId, seal(catalog.entries.filter(item => item.fileName !== two.fileName)), catalog.checksum);
      fs.unlinkSync(path.join(dir, four.fileName));
      await assert.rejects(files.removeFile(target.targetId, two.fileName), /两份|保留/);
      assert.equal(fs.existsSync(path.join(dir, two.fileName)), true);
      fs.writeFileSync(path.join(dir, four.fileName), bytes);
      await files.removeFile(target.targetId, two.fileName);
      assert.equal(fs.existsSync(path.join(dir, two.fileName)), false);
      assert.equal(fs.existsSync(path.join(dir, one.fileName)), true);
      assert.equal(fs.existsSync(path.join(dir, 'backup-library-one-foreign.zip')), true);
      assert.equal(fs.existsSync(dir), true);
    });
    await test('读回后被同长度替换的副本不得登记或用于轮换', async () => {
      const stale = entry('stale', bytes.length);
      await files.writeFile(target.targetId, stale.fileName, bytes);
      await files.readFile(target.targetId, stale.fileName);
      fs.writeFileSync(path.join(dir, stale.fileName), Buffer.alloc(bytes.length, 3));
      await assert.rejects(files.writeCatalog(target.targetId, seal([stale, ...catalog.entries]), catalog.checksum), /变化|替换|一致/);
      assert.deepEqual((await files.readCatalog(target.targetId)).entries, catalog.entries);
    });
    await test('动态保护目录和目录身份变化会立即阻止文件操作', async () => {
      protectedDirs = [dir];
      await assert.rejects(files.readCatalog(target.targetId), /数据目录|重叠/);
      protectedDirs = [dataDir, oldDir];
      const marker = path.join(dir, 'library.json');
      const original = fs.readFileSync(marker);
      fs.writeFileSync(marker, JSON.stringify({ format: 'evidence-backup-directory', version: 1, libraryId: 'another' }));
      await assert.rejects(files.readFile(target.targetId, one.fileName), /身份|属于/);
      fs.writeFileSync(marker, original);
      fs.unlinkSync(path.join(dir, 'index.json'));
      await assert.rejects(createBackupFiles(deps).getDirectory('library-one'));
      assert.equal(fs.existsSync(path.join(dir, 'index.json')), false);
      fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(catalog));
    });
    await test('符号链接文件和 junction 不能借备份路径访问外部目录', async () => {
      const external = path.join(root, 'external'); fs.mkdirSync(external);
      fs.writeFileSync(path.join(external, 'keep.txt'), 'keep');
      const linked = path.join(outDir, 'linked');
      fs.symlinkSync(external, linked, 'junction');
      selected = linked;
      await assert.rejects(files.chooseDirectory('library-one'), /联接|链接/);
      selected = outDir;
      const moved = `${dir}-moved`; fs.renameSync(dir, moved);
      fs.symlinkSync(external, dir, 'junction');
      await assert.rejects(files.readCatalog(target.targetId), /联接|链接|路径/);
      assert.equal(fs.readFileSync(path.join(external, 'keep.txt'), 'utf8'), 'keep');
      fs.unlinkSync(dir); fs.renameSync(moved, dir);
    });
    await test('磁盘满导致部分写入时不登记成功、不改账本或旧副本', async () => {
      const before = fs.readFileSync(path.join(dir, 'index.json'));
      const hashes = catalog.entries.map(item => [item.fileName, hash(fs.readFileSync(path.join(dir, item.fileName)))]);
      const open = fs.promises.open;
      const name = 'backup-library-one-diskfull.zip';
      fs.promises.open = async function(file, ...args) {
        const handle = await open.call(this, file, ...args);
        if (String(file).startsWith(path.join(dir, name))) {
          handle.writeFile = async value => {
            await handle.write(value.subarray(0, 4));
            throw Object.assign(new Error('synthetic disk full'), { code: 'ENOSPC' });
          };
        }
        return handle;
      };
      try { await assert.rejects(files.writeFile(target.targetId, name, bytes), { code: 'ENOSPC' }); }
      finally { fs.promises.open = open; }
      assert.equal(fs.existsSync(path.join(dir, name)), false);
      assert.equal(fs.readdirSync(dir).some(item => item.endsWith('.partial')), false);
      assert.deepEqual(fs.readFileSync(path.join(dir, 'index.json')), before);
      for (const [file, expected] of hashes) assert.equal(hash(fs.readFileSync(path.join(dir, file))), expected);
      await assert.rejects(files.writeCatalog(target.targetId, seal([entry('diskfull', bytes.length), ...catalog.entries]), catalog.checksum));
    });
    await test('实际中断写入进程后重开不接管半成品，原账本及有效副本不变', async () => {
      const before = fs.readFileSync(path.join(dir, 'index.json'));
      const hashes = catalog.entries.map(item => [item.fileName, hash(fs.readFileSync(path.join(dir, item.fileName)))]);
      const name = 'backup-library-one-interrupted.zip';
      const code = `
        const fs = require('node:fs');
        const { createBackupFiles } = require('./electron/backupFiles.cjs');
        (async () => {
          const files = createBackupFiles({ configDir: process.argv[1], getProtectedDirs: () => [process.argv[2]] });
          const target = await files.getDirectory('library-one');
          const open = fs.promises.open;
          fs.promises.open = async function(file, ...args) {
            const handle = await open.call(this, file, ...args);
            if (String(file).includes(process.argv[3])) handle.writeFile = async value => {
              await handle.write(value.subarray(0, 4));
              await handle.sync();
              process.send({ partial: String(file) });
              await new Promise(() => {});
            };
            return handle;
          };
          await files.writeFile(target.targetId, process.argv[3], Buffer.from('synthetic interrupted payload'));
        })().catch(error => { console.error(error); process.exitCode = 1; });
      `;
      const child = spawn(process.execPath, ['-e', code, configDir, dataDir, name], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
      let partial;
      let stderr = '';
      child.stderr.on('data', chunk => { stderr += chunk; });
      const timer = setTimeout(() => child.kill(), 15000);
      try {
        await new Promise((resolve, reject) => {
          child.once('error', reject);
          child.once('message', message => { partial = message.partial; child.kill(); });
          child.once('close', () => partial ? resolve() : reject(new Error(`子进程未进入实际部分写入：${stderr}`)));
        });
      } finally { clearTimeout(timer); if (child.exitCode === null && !child.killed) child.kill(); }
      assert.equal(path.dirname(partial), dir);
      assert.equal(fs.statSync(partial).size, 4);
      assert.equal(fs.existsSync(path.join(dir, name)), false);
      const reopened = createBackupFiles(deps);
      const next = await reopened.getDirectory('library-one');
      assert.deepEqual(await reopened.readCatalog(next.targetId), catalog);
      assert.deepEqual(fs.readFileSync(path.join(dir, 'index.json')), before);
      for (const [file, expected] of hashes) assert.equal(hash(fs.readFileSync(path.join(dir, file))), expected);
      await assert.rejects(reopened.writeCatalog(next.targetId, seal([entry('interrupted', 4), ...catalog.entries]), catalog.checksum));
      assert.equal(fs.existsSync(partial), true);
    });
    await test('损坏的固定位置配置不得回落首次使用', async () => {
      const file = path.join(configDir, 'backup-library-one.json');
      fs.writeFileSync(file, '{invalid');
      await assert.rejects(createBackupFiles(deps).getDirectory('library-one'), /配置/);
    });
    console.log(`verify-backup-files: ${passed} 项通过`);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });
