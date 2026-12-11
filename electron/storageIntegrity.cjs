// 仅解析磁盘文件，不打开 LevelDB；任何不支持的格式均阻止进入工作台。
const fs = require('node:fs');
const path = require('node:path');

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++) value = (value >>> 1) ^ ((value & 1) ? 0x82f63b78 : 0);
  return value >>> 0;
});
function crcUpdate(crc, bytes) {
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return crc >>> 0;
}
function crc32c(bytes) { return (crcUpdate(0xffffffff, bytes) ^ 0xffffffff) >>> 0; }
function masked(crc) { return (((crc >>> 15) | (crc << 17)) + 0xa282ead8) >>> 0; }
function expect(value, message) { if (!value) throw new Error(message); }
function regular(file) {
  const stat = fs.lstatSync(file);
  expect(stat.isFile() && !stat.isSymbolicLink(), `非普通文件：${path.basename(file)}`);
  return stat;
}
function exact(fd, size, offset) {
  expect(Number.isSafeInteger(size) && size >= 0 && size <= 64 * 1024 * 1024, '元数据块过大或范围无效。');
  const buffer = Buffer.alloc(size);
  expect(fs.readSync(fd, buffer, 0, size, offset) === size, '文件截断或检查过程中发生变化。');
  return buffer;
}
function decoder(bytes) {
  let at = 0;
  return {
    get at() { return at; },
    get remaining() { return bytes.length - at; },
    number() {
      let value = 0n;
      for (let i = 0; i < 10; i++) {
        expect(at < bytes.length, '变长整数被截断。');
        const byte = bytes[at++];
        value |= BigInt(byte & 127) << BigInt(i * 7);
        if (byte < 128) { expect(value <= BigInt(Number.MAX_SAFE_INTEGER), '不支持超出安全范围的文件偏移。'); return Number(value); }
      }
      throw new Error('变长整数格式无效。');
    },
    take(size) {
      expect(Number.isSafeInteger(size) && size >= 0 && at + size <= bytes.length, '记录边界无效。');
      const value = bytes.subarray(at, at + size); at += size; return value;
    },
    string() { return this.take(this.number()); },
  };
}

function logRecords(file, consume) {
  const stat = regular(file);
  const fd = fs.openSync(file, 'r');
  let fragments = [], fragmented = false, total = 0, count = 0;
  try {
    for (let offset = 0; offset < stat.size; offset += 32768) {
      const block = exact(fd, Math.min(32768, stat.size - offset), offset);
      for (let at = 0; at + 7 <= block.length;) {
        const crc = block.readUInt32LE(at), size = block.readUInt16LE(at + 4), type = block[at + 6];
        if (crc === 0 && size === 0 && type === 0) {
          expect(block.subarray(at).every(byte => byte === 0), '日志填充内容异常。');
          break;
        }
        if (at + 7 + size > block.length) {
          // LevelDB 忽略崩溃时未写完的最终物理记录，不把它当作新的 VersionEdit。
          expect(offset + block.length === stat.size, '日志记录跨越块边界。');
          break;
        }
        expect(type >= 1 && type <= 4, '日志记录类型不受支持。');
        const payload = block.subarray(at + 7, at + 7 + size);
        expect(masked(crc32c(Buffer.concat([Buffer.from([type]), payload]))) === crc, '日志 CRC32C 校验失败。');
        if (type === 1 || type === 2) { expect(!fragmented, '日志分片顺序异常。'); fragments = []; total = 0; }
        else expect(fragmented, '日志缺少起始分片。');
        total += size;
        expect(total <= 64 * 1024 * 1024 || !consume, 'MANIFEST 记录过大，无法安全检查。');
        if (consume) fragments.push(payload);
        fragmented = type === 2 || type === 3;
        if (type === 1 || type === 4) { if (consume) consume(Buffer.concat(fragments)); count++; }
        at += 7 + size;
      }
    }
    return count;
  } finally { fs.closeSync(fd); }
}

function manifestState(file) {
  const state = { tables: new Map(), log: null, previousLog: 0 };
  const records = logRecords(file, bytes => {
    const d = decoder(bytes);
    while (d.remaining) {
      switch (d.number()) {
        case 1: d.string(); break; // comparator
        case 2: state.log = d.number(); break;
        case 3: case 4: d.number(); break; // next file / last sequence
        case 5: d.number(); d.string(); break; // compact pointer
        case 6: { const level = d.number(), number = d.number(); state.tables.delete(`${level}:${number}`); break; }
        case 7: {
          const level = d.number(), number = d.number(), size = d.number(); d.string(); d.string();
          state.tables.set(`${level}:${number}`, { number, size }); break;
        }
        case 9: state.previousLog = d.number(); break;
        default: throw new Error('MANIFEST 包含不支持的 VersionEdit 字段。');
      }
    }
  });
  expect(records > 0 && state.log !== null, 'MANIFEST 缺少有效日志状态。');
  return state;
}

// 仅用于解码索引和元数据块；图片所在数据块只分段验 CRC，不分配整块内存。
function unsnappy(bytes) {
  const d = decoder(bytes), size = d.number();
  expect(size <= 64 * 1024 * 1024, '解压后的元数据块过大。');
  const output = Buffer.alloc(size);
  let at = 0;
  while (d.remaining) {
    const tag = d.take(1)[0], kind = tag & 3;
    let length, distance;
    if (kind === 0) {
      length = tag >>> 2;
      if (length >= 60) {
        const width = length - 59, value = d.take(width);
        length = 0; for (let i = 0; i < width; i++) length += value[i] * (2 ** (8 * i));
      }
      length++;
      expect(at + length <= size, 'Snappy 字面量越界。');
      d.take(length).copy(output, at); at += length;
    } else {
      if (kind === 1) { length = 4 + ((tag >>> 2) & 7); distance = ((tag & 0xe0) << 3) | d.take(1)[0]; }
      else { length = 1 + (tag >>> 2); const value = d.take(kind === 2 ? 2 : 4); distance = kind === 2 ? value.readUInt16LE() : value.readUInt32LE(); }
      expect(distance > 0 && distance <= at && at + length <= size, 'Snappy 复制范围无效。');
      for (let i = 0; i < length; i++) { output[at] = output[at - distance]; at++; }
    }
  }
  expect(at === size, 'Snappy 解压长度不一致。');
  return output;
}
function entries(bytes) {
  expect(bytes.length >= 8, '索引块被截断。');
  const restarts = bytes.readUInt32LE(bytes.length - 4);
  const end = bytes.length - 4 - restarts * 4;
  expect(restarts > 0 && end >= 0, '索引重启表无效。');
  let last = -1;
  for (let i = 0; i < restarts; i++) {
    const offset = bytes.readUInt32LE(end + i * 4);
    expect(offset >= 0 && offset >= last && offset <= end, '索引重启偏移无效。'); last = offset;
  }
  const d = decoder(bytes.subarray(0, end)), values = [];
  let key = Buffer.alloc(0);
  while (d.remaining) {
    const shared = d.number(), extra = d.number(), size = d.number();
    expect(shared <= key.length, '索引前缀越界。');
    key = Buffer.concat([key.subarray(0, shared), d.take(extra)]);
    values.push(d.take(size));
  }
  return values;
}
function handle(bytes, requireEnd = true) {
  const d = decoder(bytes), value = { offset: d.number(), size: d.number() };
  if (requireEnd) expect(d.remaining === 0, '块句柄包含多余字节。');
  return { value, length: d.at };
}
function tableIntegrity(file, expectedSize) {
  const stat = regular(file);
  expect(stat.size === expectedSize && stat.size >= 48, 'SST 长度与 MANIFEST 不一致。');
  const fd = fs.openSync(file, 'r');
  const visited = new Map();
  const block = (h, decode) => {
    expect(h.offset >= 0 && h.size >= 0 && h.offset + h.size + 5 <= stat.size - 48, 'SST 块范围无效。');
    const trailer = exact(fd, 5, h.offset + h.size), type = trailer[0];
    expect(type === 0 || type === 1, 'SST 压缩格式不受支持。');
    let crc = 0xffffffff;
    for (let n = 0; n < h.size; n += 1024 * 1024) crc = crcUpdate(crc, exact(fd, Math.min(1024 * 1024, h.size - n), h.offset + n));
    crc = (crcUpdate(crc, trailer.subarray(0, 1)) ^ 0xffffffff) >>> 0;
    expect(masked(crc) === trailer.readUInt32LE(1), 'SST 块 CRC32C 校验失败。');
    expect(!visited.has(h.offset), 'SST 块重复引用。');
    visited.set(h.offset, h.size + 5);
    if (!decode) return null;
    const bytes = exact(fd, h.size, h.offset);
    return type === 1 ? unsnappy(bytes) : bytes;
  };
  try {
    const footer = exact(fd, 48, stat.size - 48);
    expect(footer.subarray(40).equals(Buffer.from('57fb808b247547db', 'hex')), 'SST 页脚格式不受支持或已损坏。');
    const meta = handle(footer.subarray(0, 40), false);
    const index = handle(footer.subarray(meta.length, 40), false);
    expect(footer.subarray(meta.length + index.length, 40).every(byte => byte === 0), 'SST 页脚填充无效。');
    for (const value of entries(block(index.value, true))) block(handle(value).value, false);
    for (const value of entries(block(meta.value, true))) block(handle(value).value, false);
    let end = 0;
    for (const [offset, size] of [...visited].sort((a, b) => a[0] - b[0])) {
      expect(offset === end, 'SST 块布局包含空洞或重叠。'); end = offset + size;
    }
    expect(end === stat.size - 48, 'SST 存在未检查的块。');
  } finally { fs.closeSync(fd); }
}

function checkIndexedDBIntegrity(userData) {
  let tables = 0, logs = 0;
  try {
    const root = path.join(userData, 'IndexedDB');
    let rootStat;
    try { rootStat = fs.lstatSync(root); }
    catch (error) { if (error.code === 'ENOENT') return { status: 'new', tables, logs }; throw error; }
    expect(rootStat.isDirectory() && !rootStat.isSymbolicLink(), 'IndexedDB 必须是普通目录，不能是目录联接或符号链接。');
    const dirs = fs.readdirSync(root).filter(name => name.endsWith('.indexeddb.leveldb'));
    if (!dirs.length) { expect(fs.readdirSync(root).length === 0, 'IndexedDB 有历史文件但缺少数据库目录。'); return { status: 'new', tables, logs }; }
    for (const name of dirs) {
      const dir = path.join(root, name);
      expect(fs.lstatSync(dir).isDirectory() && !fs.lstatSync(dir).isSymbolicLink(), '数据库目录格式无效。');
      const before = fs.readdirSync(dir).sort().map(n => { const s = regular(path.join(dir, n)); return [n, s.size, s.mtimeMs]; });
      const currentFile = path.join(dir, 'CURRENT');
      expect(regular(currentFile).size <= 100, 'CURRENT 文件长度异常。');
      const current = fs.readFileSync(currentFile, 'utf8');
      expect(/^MANIFEST-\d+\n$/.test(current), 'CURRENT 未引用合法的 MANIFEST。');
      const state = manifestState(path.join(dir, current.trim())); logs++;
      for (const value of state.tables.values()) {
        const stem = String(value.number).padStart(6, '0');
        const table = fs.existsSync(path.join(dir, `${stem}.ldb`)) ? `${stem}.ldb` : `${stem}.sst`;
        tableIntegrity(path.join(dir, table), value.size); tables++;
      }
      if (state.log > 0) regular(path.join(dir, `${String(state.log).padStart(6, '0')}.log`));
      if (state.previousLog > 0) regular(path.join(dir, `${String(state.previousLog).padStart(6, '0')}.log`));
      // Recover 会读取当前日志号及之后的日志，也会读取 previousLog。
      for (const file of fs.readdirSync(dir).filter(n => /^\d+\.log$/.test(n))) {
        const number = Number.parseInt(file, 10);
        if (number >= state.log || number === state.previousLog) { logRecords(path.join(dir, file)); logs++; }
      }
      const after = fs.readdirSync(dir).sort().map(n => { const s = regular(path.join(dir, n)); return [n, s.size, s.mtimeMs]; });
      expect(JSON.stringify(before) === JSON.stringify(after), '检查过程中数据库发生变化，请先关闭其他客户端。');
    }
    return { status: 'healthy', tables, logs };
  } catch (error) { return { status: 'blocked', tables, logs, reason: error.message }; }
}

module.exports = { checkIndexedDBIntegrity, crc32c, manifestState };
