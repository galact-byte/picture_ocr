const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const REPOSITORY = 'galact-byte/picture_ocr';
const MANIFEST_NAME = 'picture-ocr-update.json';
const MAX_EXE_SIZE = 1024 * 1024 * 1024;
const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function parseVersion(value) {
  if (typeof value !== 'string' || !VERSION.test(value)) throw new Error('发布版本号无效。');
  const parts = value.split('.').map(Number);
  if (parts.some(part => !Number.isSafeInteger(part))) throw new Error('发布版本号超出范围。');
  return parts;
}
function compareVersions(a, b) {
  const left = parseVersion(a), right = parseVersion(b);
  for (let i = 0; i < 3; i++) if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  return 0;
}
function assertUpdateUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')
    || !['api.github.com', 'github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname)) {
    throw new Error('更新请求被阻止：不是正式 GitHub HTTPS 资产地址。');
  }
  return url.href;
}
function validateRelease(value, currentVersion) {
  if (!value || typeof value !== 'object') throw new Error('发布信息无效。');
  if (value.draft === true || value.prerelease === true) return null;
  if (value.draft !== false || value.prerelease !== false || typeof value.tag_name !== 'string') throw new Error('发布信息缺少稳定版标记。');
  const version = value.tag_name.replace(/^v/, '');
  parseVersion(version);
  if (compareVersions(version, currentVersion) <= 0) return null;
  const file = `picture_ocr-${version}.exe`;
  if (!Array.isArray(value.assets)) throw new Error('发布缺少更新资产。');
  const exe = value.assets.filter(asset => asset?.name === file);
  const manifest = value.assets.filter(asset => asset?.name === MANIFEST_NAME);
  if (exe.length !== 1 || manifest.length !== 1 || !Number.isSafeInteger(exe[0].size) || exe[0].size < 1 || exe[0].size > MAX_EXE_SIZE
    || !Number.isSafeInteger(manifest[0].size) || manifest[0].size < 1 || manifest[0].size > 65536) throw new Error('发布缺少有效的 EXE 或更新清单，请稍后重试。');
  return { version, file, size: exe[0].size, tag: value.tag_name };
}
function validateManifest(value, release) {
  if (!value || typeof value !== 'object' || value.schemaVersion !== 1 || value.platform !== 'win32' || value.arch !== 'x64'
    || value.version !== release.version || value.file !== release.file || value.size !== release.size
    || typeof value.sha256 !== 'string' || !/^[a-fA-F0-9]{64}$/.test(value.sha256)) throw new Error('更新清单与正式发布资产不一致，已停止更新。');
  return { schemaVersion: 1, version: value.version, platform: 'win32', arch: 'x64', file: value.file, size: value.size, sha256: value.sha256.toLowerCase() };
}
function assetUrl(release, file) {
  return `https://github.com/${REPOSITORY}/releases/download/${encodeURIComponent(release.tag)}/${encodeURIComponent(file)}`;
}
function assertInstallGate({ home, ready, pendingWrites, pendingImages, lanActive, shuttingDown }) {
  if (!home || !ready || shuttingDown) throw new Error('请返回首页，结束其他操作后重试更新。');
  if (pendingWrites !== 0 || pendingImages !== 0) throw new Error('照片或修改尚未保存完成，请保存完成后重试更新。');
  if (lanActive) throw new Error('请先结束局域网采集，再安装更新。');
}
async function verifyFile(file, manifest) {
  if ((await fsp.stat(file)).size !== manifest.size) throw new Error('更新文件长度校验失败，请重新下载。');
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== manifest.sha256) throw new Error('更新文件 SHA-256 校验失败，请重新下载。');
  const handle = await fsp.open(file, 'r');
  try {
    const signature = Buffer.alloc(2);
    await handle.read(signature, 0, 2, 0);
    if (signature.toString('ascii') !== 'MZ') throw new Error('下载的文件不是 Windows 可执行程序。');
  } finally { await handle.close(); }
}

// Electron net 使用系统代理；每一跳都在 followRedirect 前校验，不转发令牌或 cookies。
function createElectronTransport(net) {
  return (url, { signal }) => new Promise((resolve, reject) => {
    assertUpdateUrl(url);
    const request = net.request({ url, redirect: 'manual', useSessionCookies: false });
    let redirects = 0;
    let settled = false;
    const abort = () => request.abort();
    signal.addEventListener('abort', abort, { once: true });
    const cleanup = () => signal.removeEventListener('abort', abort);
    request.setHeader('User-Agent', 'picture-ocr-desktop-updater');
    request.setHeader('Accept', 'application/octet-stream, application/vnd.github+json');
    request.on('redirect', (_status, _method, target) => {
      try {
        if (++redirects > 5) throw new Error('更新下载重定向次数过多。');
        assertUpdateUrl(target);
        request.followRedirect();
      } catch (error) { reject(error); request.abort(); }
    });
    request.on('response', response => {
      if (response.statusCode !== 200) {
        reject(new Error(`GitHub 更新请求失败（HTTP ${response.statusCode}），请检查网络或稍后重试。`));
        request.abort(); cleanup(); return;
      }
      settled = true;
      response.once('end', cleanup);
      response.once('error', cleanup);
      resolve(response);
    });
    request.on('error', error => { cleanup(); if (!settled) reject(new Error(`无法连接 GitHub 更新服务：${error.code || '网络错误'}。`)); });
    request.on('abort', () => { cleanup(); if (!settled) reject(new Error('更新请求已取消或超时。')); });
    if (signal.aborted) { request.abort(); reject(new Error('更新请求已取消。')); }
    else request.end();
  });
}
function createUpdater({ version, directory, transport, supported, unsupportedReason = '仅 Windows x64 便携正式客户端可安装更新。', onState = () => {} }) {
  parseVersion(version);
  let state = { status: supported ? 'idle' : 'unsupported', currentVersion: version, message: supported ? '尚未检查更新。' : unsupportedReason };
  let release = null, manifest = null, downloadedFile = null, operation = null, controller = null, disposed = false;
  const setState = (status, message, extra = {}) => {
    state = { status, currentVersion: version, ...(release ? { version: release.version } : {}), message, ...extra };
    onState({ ...state });
  };
  const json = async (url, signal, maxBytes) => {
    const response = await transport(assertUpdateUrl(url), { signal });
    const chunks = []; let length = 0;
    for await (const chunk of response) {
      signal.throwIfAborted(); length += chunk.length;
      if (length > maxBytes) { response.destroy(); throw new Error('更新服务响应超出大小限制。'); }
      chunks.push(Buffer.from(chunk));
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw new Error('更新服务返回的 JSON 无法解析。'); }
  };
  const run = (action, budget) => {
    if (operation) return operation;
    if (disposed || !supported || state.status === 'installing') return Promise.resolve({ ...state });
    controller = new AbortController();
    const active = controller;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; active.abort(); }, budget);
    operation = (async () => {
      try { await action(active.signal); }
      catch (error) {
        downloadedFile = null;
        if (!disposed) {
          if (active.signal.aborted && !timedOut) setState(release && manifest ? 'available' : 'idle', '下载已取消，可重新下载。');
          else setState('error', timedOut ? '更新请求超时，请检查网络后重试。' : (error instanceof Error ? error.message : '更新失败，请重试。'));
        }
      } finally { clearTimeout(timer); controller = null; operation = null; }
      return { ...state };
    })();
    return operation;
  };
  const check = () => {
    if (state.status === 'ready' || state.status === 'installing') return Promise.resolve({ ...state });
    return run(async signal => {
      release = null; manifest = null;
      setState('checking', '正在检查正式稳定版…');
      const metadata = await json(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, signal, 2 * 1024 * 1024);
      release = validateRelease(metadata, version);
      if (!release) { setState('current', '当前已是最新稳定版。'); return; }
      manifest = validateManifest(await json(assetUrl(release, MANIFEST_NAME), signal, 65536), release);
      setState('available', `发现新版本 ${release.version}。`, { size: manifest.size });
    }, 30000);
  };
  const download = () => {
    if (state.status === 'ready') return Promise.resolve({ ...state });
    return run(async signal => {
      if (!manifest || !release) throw new Error('请先检查更新。');
      setState('downloading', '正在下载更新…', { transferred: 0, size: manifest.size });
      await fsp.mkdir(directory, { recursive: true });
      const file = path.join(directory, `update-${crypto.randomUUID()}.part`);
      let handle;
      try {
        handle = await fsp.open(file, 'wx');
        const response = await transport(assetUrl(release, manifest.file), { signal });
        let received = 0, lastNotification = 0;
        for await (const chunk of response) {
          signal.throwIfAborted(); received += chunk.length;
          if (received > manifest.size) { response.destroy(); throw new Error('更新下载超出清单大小，已停止。'); }
          await handle.writeFile(chunk);
          if (Date.now() - lastNotification >= 150) {
            lastNotification = Date.now();
            setState('downloading', '正在下载更新…', { transferred: received, size: manifest.size });
          }
        }
        await handle.sync(); await handle.close(); handle = null;
        signal.throwIfAborted();
        await verifyFile(file, manifest);
        const complete = file.replace(/\.part$/, '.exe');
        await fsp.rename(file, complete); downloadedFile = complete;
        setState('ready', '更新已下载并通过校验。可稍后安装，或现在重启安装。', { size: manifest.size });
      } finally {
        if (handle) await handle.close();
        await fsp.rm(file, { force: true });
      }
    }, 10 * 60 * 1000);
  };
  return {
    getState: () => ({ ...state }), check, download,
    cancel: () => controller?.abort(),
    getDownloadedFile: () => downloadedFile,
    getManifest: () => manifest ? { ...manifest } : null,
    installing: () => setState('installing', '正在准备重启安装，请勿关闭电脑。'),
    installFailed: message => setState('ready', message, { size: manifest?.size }),
    dispose: async () => { disposed = true; controller?.abort(); await operation; if (downloadedFile) await fsp.rm(downloadedFile, { force: true }); },
  };
}
module.exports = { REPOSITORY, MANIFEST_NAME, MAX_EXE_SIZE, compareVersions, validateRelease, validateManifest, assertUpdateUrl, assertInstallGate, verifyFile, createUpdater, createElectronTransport };
