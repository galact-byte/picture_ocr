const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

if (process.argv.includes('--seed')) {
  const { app, BrowserWindow } = require('electron');
  const profile = process.env.INTEGRITY_QA_PROFILE;
  if (!profile || !profile.includes('storage-integrity-')) throw new Error('Missing isolated profile');
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false });
    await win.loadFile(path.join(profile, '..', 'probe.html'));
    await win.webContents.executeJavaScript(`(async () => {
      const r = indexedDB.open('evidence-collector-db', 6);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('projects', { keyPath: 'id' });
        r.result.createObjectStore('images', { keyPath: 'id' });
      };
      const db = await new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
      const tx = db.transaction(['projects', 'images'], 'readwrite');
      const random = new Uint8Array(524288);
      for (let i = 0; i < random.length; i += 65536) crypto.getRandomValues(random.subarray(i, i + 65536));
      tx.objectStore('images').put({ id: 'picture', data: new Blob([random], { type: 'application/octet-stream' }) });
      for (let i = 0; i < 10000; i++) tx.objectStore('projects').put({ id: 'system-' + i, data: 'padding-'.repeat(256) });
      await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error); });
      db.close();
    })()`);
    win.destroy();
    setTimeout(() => app.quit(), 1000);
  }).catch(error => { console.error(error); app.exit(1); });
} else {
  const { checkIndexedDBIntegrity, crc32c, manifestState } = require('../electron/storageIntegrity.cjs');
  const root = fs.mkdtempSync(path.resolve('.trellis/.runtime/storage-integrity-'));
  const profile = path.join(root, 'healthy');
  fs.mkdirSync(profile);
  fs.writeFileSync(path.join(root, 'probe.html'), '<!doctype html><title>Storage integrity test</title>');
  const env = { ...process.env, INTEGRITY_QA_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  function inventory(dir) {
    if (!fs.existsSync(dir)) return null;
    return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
      const file = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) return [[entry.name, 'link:' + fs.readlinkSync(file)]];
      return entry.isDirectory() ? inventory(file).map(item => [entry.name + '/' + item[0], item[1]])
        : [[entry.name, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]];
    });
  }
  function check(dir, status) {
    const before = inventory(dir);
    const result = checkIndexedDBIntegrity(dir);
    assert.equal(result.status, status, JSON.stringify(result));
    assert.deepEqual(inventory(dir), before, '检查必须是只读的');
    console.log('PASS', path.basename(dir), status, result.reason || '');
    return result;
  }
  function copy(name) {
    const dir = path.join(root, name);
    fs.cpSync(profile, dir, { recursive: true });
    return dir;
  }
  function database(dir) {
    const indexed = path.join(dir, 'IndexedDB');
    return path.join(indexed, fs.readdirSync(indexed).find(name => name.endsWith('.indexeddb.leveldb')));
  }
  function flip(file, offset) {
    const value = fs.readFileSync(file); value[offset] ^= 0x40; fs.writeFileSync(file, value);
  }
  assert.equal(crc32c(Buffer.from('123456789')), 0xe3069283);
  check(path.join(root, 'first-start'), 'new');
  const seeded = spawnSync(require('electron'), [__filename, '--seed'], { env, timeout: 60000, encoding: 'utf8' });
  assert.equal(seeded.status, 0, seeded.stderr);
  const healthy = check(profile, 'healthy');
  assert.ok(healthy.tables > 0 && healthy.logs > 0, '必须校验真实 SST 和日志');
  const live = manifestState(path.join(database(profile), fs.readFileSync(path.join(database(profile), 'CURRENT'), 'utf8').trim()));
  const tableNames = [...live.tables.values()].map(({ number }) => {
    const stem = String(number).padStart(6, '0');
    return fs.existsSync(path.join(database(profile), stem + '.ldb')) ? stem + '.ldb' : stem + '.sst';
  });
  assert.ok(tableNames.length > 0, '夹具必须有 MANIFEST 在用的 SST');
  const tableName = tableNames[0];
  // 压实可能留下未引用文件；修改这种文件不能证明在用数据库受保护。
  for (const name of tableNames) {
    const target = copy('table-byte-flip-' + name); flip(path.join(database(target), name), 64); check(target, 'blocked');
  }
  let target = copy('unreferenced-table');
  const unused = path.join(database(target), '999999.ldb');
  assert.ok(!fs.existsSync(unused));
  fs.copyFileSync(path.join(database(target), tableName), unused); flip(unused, 64); check(target, 'healthy');
  target = copy('table-footer-flip'); const table = path.join(database(target), tableName); flip(table, fs.statSync(table).size - 1); check(target, 'blocked');
  target = copy('manifest-flip'); const manifest = fs.readFileSync(path.join(database(target), 'CURRENT'), 'utf8').trim(); flip(path.join(database(target), manifest), 8); check(target, 'blocked');
  target = copy('current-path-traversal'); fs.writeFileSync(path.join(database(target), 'CURRENT'), '../MANIFEST-000001\n'); check(target, 'blocked');
  target = copy('missing-current'); fs.unlinkSync(path.join(database(target), 'CURRENT')); check(target, 'blocked');
  target = copy('missing-table'); fs.unlinkSync(path.join(database(target), tableName)); check(target, 'blocked');
  target = copy('wal-byte-flip');
  const log = fs.readdirSync(database(target)).find(name => /^\d+\.log$/.test(name)
    && (Number.parseInt(name, 10) >= live.log || Number.parseInt(name, 10) === live.previousLog)
    && fs.statSync(path.join(database(target), name)).size > 8);
  assert.ok(log, '夹具必须有实际 WAL'); flip(path.join(database(target), log), 8); check(target, 'blocked');
  target = copy('wal-incomplete-tail');
  fs.appendFileSync(path.join(database(target), log), Buffer.from([1, 2, 3])); check(target, 'healthy');
  target = copy('missing-wal');
  for (const name of fs.readdirSync(database(target)).filter(name => /^\d+\.log$/.test(name))) fs.unlinkSync(path.join(database(target), name));
  check(target, 'blocked');
  target = copy('no-database-with-blob');
  fs.rmSync(database(target), { recursive: true }); check(target, 'blocked');
  target = copy('unknown-manifest-field');
  const payload = Buffer.from([127]);
  const record = Buffer.alloc(8); record.writeUInt16LE(1, 4); record[6] = 1; record[7] = 127;
  const crc = crc32c(Buffer.concat([Buffer.from([1]), payload]));
  record.writeUInt32LE((((crc >>> 15) | (crc << 17)) + 0xa282ead8) >>> 0);
  const manifestPath = path.join(database(target), fs.readFileSync(path.join(database(target), 'CURRENT'), 'utf8').trim());
  const remaining = 32768 - fs.statSync(manifestPath).size % 32768;
  if (remaining < record.length) fs.appendFileSync(manifestPath, Buffer.alloc(remaining));
  fs.appendFileSync(manifestPath, record); check(target, 'blocked');
  target = copy('database-junction');
  const physical = database(target), moved = physical + '-outside'; fs.renameSync(physical, moved);
  fs.symlinkSync(moved, physical, 'junction'); check(target, 'blocked');
  target = copy('unreadable-current');
  const originalRead = fs.readFileSync;
  fs.readFileSync = function(file, ...args) {
    if (path.resolve(file) === path.join(database(target), 'CURRENT')) throw Object.assign(new Error('EACCES test'), { code: 'EACCES' });
    return originalRead.call(this, file, ...args);
  };
  let unreadable;
  try { unreadable = checkIndexedDBIntegrity(target); } finally { fs.readFileSync = originalRead; }
  assert.equal(unreadable.status, 'blocked');
  console.log('PASS unreadable-current blocked', unreadable.reason);
  check(profile, 'healthy');
  fs.writeFileSync(path.join(root, 'report.json'), JSON.stringify({ electron: require('electron/package.json').version, healthy, result: 'passed' }, null, 2));
  console.log('Evidence:', root);
}
