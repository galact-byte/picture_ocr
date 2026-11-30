const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const crypto = require('node:crypto');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const modulePath = path.resolve('electron/updater.cjs');

test('便携更新器行为契约', async (t) => {
  assert.ok(require('node:fs').existsSync(modulePath), '缺少桌面更新能力 electron/updater.cjs');
  const { compareVersions, validateRelease, validateManifest, assertUpdateUrl, createUpdater, assertInstallGate } = require(modulePath);
  const bytes = Buffer.from('MZ isolated update fixture');
  const manifest = { schemaVersion: 1, version: '0.14.0', platform: 'win32', arch: 'x64', file: 'picture_ocr-0.14.0.exe', size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  const release = { tag_name: 'v0.14.0', draft: false, prerelease: false, assets: [{ name: manifest.file, size: bytes.length }, { name: 'picture-ocr-update.json', size: 300 }] };
  const dir = path.resolve('.trellis/.runtime/update-unit-' + crypto.randomUUID());
  await fs.mkdir(dir, { recursive: true });
  await t.test('版本、发布与清单边界', () => {
    assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
    assert.equal(compareVersions('0.13.1', '0.13.1'), 0);
    assert.throws(() => compareVersions('1.2.3-beta', '1.2.3'));
    assert.equal(validateRelease(release, '0.13.1').version, '0.14.0');
    assert.equal(validateRelease(release, '0.14.0'), null);
    assert.equal(validateRelease(release, '0.15.0'), null);
    assert.equal(validateRelease({ ...release, prerelease: true }, '0.13.1'), null);
    assert.equal(validateRelease({ ...release, draft: true }, '0.13.1'), null);
    assert.throws(() => validateRelease({ ...release, tag_name: 'vbad' }, '0.13.1'));
    assert.throws(() => validateRelease({ ...release, assets: [] }, '0.13.1'));
    assert.deepEqual(validateManifest(manifest, validateRelease(release, '0.13.1')), manifest);
    for (const patch of [{ file: '../bad.exe' }, { size: 1 }, { version: '0.13.0' }, { platform: 'linux' }, { arch: 'arm64' }, { sha256: 'bad' }, { schemaVersion: 2 }]) assert.throws(() => validateManifest({ ...manifest, ...patch }, validateRelease(release, '0.13.1')));
    for (const url of ['http://github.com/a', 'https://github.com.evil/a', 'https://evil/a', 'https://user@github.com/a', 'https://github.com:444/a']) assert.throws(() => assertUpdateUrl(url));
    assertUpdateUrl('https://release-assets.githubusercontent.com/github-production-release-asset/a');
  });
  await t.test('安装安全门禁', () => {
    const safe = { home: true, ready: true, pendingWrites: 0, pendingImages: 0, lanActive: false, shuttingDown: false };
    assert.doesNotThrow(() => assertInstallGate(safe));
    for (const patch of [{ home: false }, { ready: false }, { pendingWrites: 1 }, { pendingImages: 1 }, { lanActive: true }, { shuttingDown: true }]) assert.throws(() => assertInstallGate({ ...safe, ...patch }));
  });
  let exeRequests = 0;
  let corrupt = false;
  let fail = false;
  let block = false;
  const transport = async (url, { signal }) => {
    if (fail) throw new Error('isolated network failure');
    let data;
    if (url.endsWith('/latest')) data = Buffer.from(JSON.stringify(release));
    else if (url.endsWith('.json')) data = Buffer.from(JSON.stringify(manifest));
    else { exeRequests++; data = corrupt ? Buffer.from('bad') : bytes; }
    return Readable.from((async function* () {
      if (block && url.endsWith('.exe')) await new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
      yield data;
    })());
  };
  const updater = createUpdater({ version: '0.13.1', directory: dir, transport, supported: true });
  await t.test('检查、重复下载、校验与就绪', async () => {
    await Promise.all([updater.check(), updater.check()]);
    assert.equal(updater.getState().status, 'available');
    await Promise.all([updater.download(), updater.download()]);
    assert.equal(exeRequests, 1);
    assert.equal(updater.getState().status, 'ready');
    assert.ok(!JSON.stringify(updater.getState()).includes(dir));
    assert.equal(await fs.readFile(updater.getDownloadedFile(), 'utf8'), bytes.toString());
    await updater.download();
    assert.equal(exeRequests, 1);
  });
  await t.test('网络失败不伪装最新版', async () => {
    const other = createUpdater({ version: '0.13.1', directory: dir, transport, supported: true });
    fail = true; await other.check(); fail = false;
    assert.equal(other.getState().status, 'error');
  });
  await t.test('损坏下载与取消删除半成品并可重试', async () => {
    const other = createUpdater({ version: '0.13.1', directory: dir, transport, supported: true });
    await other.check(); corrupt = true; await other.download(); corrupt = false;
    assert.equal(other.getState().status, 'error');
    assert.equal(other.getDownloadedFile(), null);
    block = true; const pending = other.download();
    await new Promise(resolve => setTimeout(resolve, 30));
    other.cancel(); await pending; block = false;
    assert.equal(other.getState().status, 'available');
    await other.download(); assert.equal(other.getState().status, 'ready');
    assert.ok(!(await fs.readdir(dir)).some(name => name.endsWith('.part')));
    await other.dispose();
  });
  await updater.dispose();
  console.log('更新逻辑与受控网络验证通过（非线上下载证据）');
});

test('Electron 传输：逐跳白名单、响应、取消与连接失败', async t => {
  const { createElectronTransport } = require(modulePath);
  const make = scenario => {
    const request = new EventEmitter();
    const headers = {};
    let follows = 0;
    request.setHeader = (key, value) => { headers[key] = value; };
    request.followRedirect = () => { follows++; };
    request.abort = () => request.emit('abort');
    request.end = () => queueMicrotask(() => scenario(request));
    const transport = createElectronTransport({ request(options) {
      assert.equal(options.redirect, 'manual');
      assert.equal(options.useSessionCookies, false);
      return request;
    } });
    return { request, transport, headers, follows: () => follows };
  };
  const url = 'https://github.com/galact-byte/picture_ocr/releases/latest';
  await t.test('允许的重定向与真实可迭代响应', async () => {
    const fixture = make(request => {
      request.emit('redirect', 302, 'GET', 'https://release-assets.githubusercontent.com/fixture');
      const response = Readable.from([Buffer.from('fixture')]);
      response.statusCode = 200;
      request.emit('response', response);
    });
    const response = await fixture.transport(url, { signal: new AbortController().signal });
    const chunks = [];
    for await (const chunk of response) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), 'fixture');
    assert.equal(fixture.follows(), 1);
    assert.equal(fixture.headers['User-Agent'], 'picture-ocr-desktop-updater');
    assert.equal(fixture.headers.Authorization, undefined);
  });
  await t.test('拒绝重定向到未知域名，不跟随请求', async () => {
    const fixture = make(request => request.emit('redirect', 302, 'GET', 'https://example.org/file.exe'));
    await assert.rejects(fixture.transport(url, { signal: new AbortController().signal }), /正式 GitHub/);
    assert.equal(fixture.follows(), 0);
  });
  await t.test('最多五跳，阻止重定向循环', async () => {
    const fixture = make(request => {
      for (let i = 0; i < 6; i++) request.emit('redirect', 302, 'GET', 'https://github.com/loop');
    });
    await assert.rejects(fixture.transport(url, { signal: new AbortController().signal }), /次数过多/);
    assert.equal(fixture.follows(), 5);
  });
  await t.test('HTTP 错误保留状态码', async () => {
    for (const code of [403, 404, 429, 500]) {
      const fixture = make(request => request.emit('response', { statusCode: code }));
      await assert.rejects(fixture.transport(url, { signal: new AbortController().signal }), new RegExp('HTTP ' + code));
    }
  });
  await t.test('连接异常与主动取消均结束等待', async () => {
    const fixture = make(request => request.emit('error', { code: 'ERR_CONNECTION_RESET' }));
    await assert.rejects(fixture.transport(url, { signal: new AbortController().signal }), /ERR_CONNECTION_RESET/);
    const controller = new AbortController();
    const blocked = make(() => controller.abort());
    await assert.rejects(blocked.transport(url, { signal: controller.signal }), /取消或超时/);
  });
});
