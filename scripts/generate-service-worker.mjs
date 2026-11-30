import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { createHash } from 'node:crypto';

const distDirectory = resolve('dist');
const serviceWorkerPath = resolve(distDirectory, 'service-worker.js');
const ignoredExtensions = new Set(['.evidence', '.zip', '.docx']);

function listFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(directory, entry.name);
    if (path === serviceWorkerPath) return [];
    if (entry.isDirectory()) return listFiles(path);
    return [path];
  });
}

function isCacheableBuildAsset(path) {
  const url = `./${relative(distDirectory, path).replaceAll('\\', '/')}`;
  return ![...ignoredExtensions].some((extension) => url.toLowerCase().endsWith(extension));
}

if (!statSync(distDirectory).isDirectory()) {
  throw new Error('未找到 dist/；请先运行 Vite 构建。');
}

const { version } = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
writeFileSync(resolve(distDirectory, 'version.json'), JSON.stringify({ version }), 'utf8');

const assets = listFiles(distDirectory)
  .filter(isCacheableBuildAsset)
  .map((path) => `./${relative(distDirectory, path).replaceAll('\\', '/')}`)
  .sort();
const cacheVersion = createHash('sha256')
  .update(assets.map((url) => `${url}:${createHash('sha256').update(readFileSync(resolve(distDirectory, url.slice(2)))).digest('hex')}`).join('\n'))
  .digest('hex')
  .slice(0, 12);
const source = `/* 此文件由 scripts/generate-service-worker.mjs 自动生成；不要手动编辑。 */
const CACHE_NAME = 'picture-ocr-static-${cacheVersion}';
const PRECACHE_URLS = ${JSON.stringify(assets, null, 2)};
const NAVIGATION_FALLBACK = './index.html';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys
    .filter((key) => key.startsWith('picture-ocr-static-') && key !== CACHE_NAME)
    .map((key) => caches.delete(key))
  )).then(() => self.clients.claim()).then(() => notifyClients('PICTURE_OCR_UPDATE_APPLY')));
});

async function updateClients() {
  return (await self.clients.matchAll({ type: 'window', includeUncontrolled: true }))
    .filter(client => client.url.startsWith(self.registration.scope));
}
async function notifyClients(type) {
  for (const client of await updateClients()) client.postMessage({ type });
}
async function prepareClients() {
  const clients = await updateClients();
  if (!clients.length) return false;
  const ready = await Promise.all(clients.map(client => new Promise(resolve => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { channel.port1.close(); resolve(false); }, 3000);
    channel.port1.onmessage = event => {
      clearTimeout(timer); channel.port1.close(); resolve(event.data?.ready === true);
    };
    client.postMessage({ type: 'PICTURE_OCR_UPDATE_PREPARE' }, [channel.port2]);
  })));
  if (ready.every(Boolean)) return true;
  await notifyClients('PICTURE_OCR_UPDATE_UNLOCK');
  return false;
}
let applying = null;
self.addEventListener('message', event => {
  if (event.data?.type === 'PICTURE_OCR_UPDATE_LEAVE') {
    if (!event.source?.url?.startsWith(self.registration.scope) || !/^[a-f0-9]{32}$/.test(event.data.clientId)) return;
    // 页面销毁时由 Worker 持有请求生命周期，避免登记释放随文档一起被取消。
    event.waitUntil(fetch(new URL('/api/control/updates/leave', self.registration.scope), {
      method: 'POST', headers: { 'X-Evidence-Control': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId: event.data.clientId }),
    }).catch(() => {}));
  } else if (event.data?.type === 'PICTURE_OCR_UPDATE_PREPARE') {
    event.waitUntil(prepareClients().then(ready => event.ports[0]?.postMessage({ ready })));
  } else if (event.data?.type === 'PICTURE_OCR_UPDATE_APPLY') {
    // 多标签页共享一次准备，避免一页的迟到解锁打断另一页的激活。
    if (!applying) applying = prepareClients().then(ready => ready && self.skipWaiting()).finally(() => { applying = null; });
    event.waitUntil(applying);
  } else if (event.data?.type === 'PICTURE_OCR_UPDATE_UNLOCK') {
    event.waitUntil(notifyClients('PICTURE_OCR_UPDATE_UNLOCK'));
  }
});

function isUserDataRequest(request, url) {
  const path = url.pathname.toLowerCase();
  return request.method !== 'GET'
    || path.endsWith('.evidence')
    || path.endsWith('.zip')
    || path.endsWith('.docx')
    || request.headers.has('content-disposition');
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.endsWith('/version.json') || url.pathname.includes('/api/') || isUserDataRequest(request, url)) return;

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match(NAVIGATION_FALLBACK)));
    return;
  }

  // 只响应生成时明确列出的静态资源；绝不把运行时请求写入缓存，避免触及用户文件或业务数据。
  event.respondWith(caches.open(CACHE_NAME).then(cache => cache.match(request)).then((cached) => cached || fetch(request)));
});
`;

mkdirSync(distDirectory, { recursive: true });
writeFileSync(serviceWorkerPath, source, 'utf8');
console.log(`已生成 Service Worker：${assets.length} 个预缓存构建资源，缓存版本 ${cacheVersion}。`);
