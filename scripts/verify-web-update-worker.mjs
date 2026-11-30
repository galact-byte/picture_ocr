import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { MessageChannel } from 'node:worker_threads';

const source = readFileSync('dist/service-worker.js', 'utf8');
const handlers = new Map();
let skipped = 0, precached = 0, cacheReads = 0;
let pageReady = true;
const requests = [];
const page = { url: 'http://127.0.0.1:51730/', postMessage(message, ports) { if (ports?.[0]) { ports[0].postMessage({ ready: pageReady }); ports[0].close(); } } };
const context = {
  self: {
    location: { origin: 'http://127.0.0.1:51730' }, registration: { scope: 'http://127.0.0.1:51730/' },
    addEventListener: (name, handler) => handlers.set(name, handler),
    skipWaiting: async () => { skipped++; },
    clients: { claim: async () => {}, matchAll: async () => [page] },
  },
  caches: { open: async () => ({ addAll: async () => { precached++; }, match: async () => { cacheReads++; } }), keys: async () => [], delete: async () => true, match: async () => { cacheReads++; } },
  MessageChannel, URL, Promise, setTimeout, clearTimeout, fetch: async (...args) => { requests.push(args); return { ok: true }; },
};
vm.runInNewContext(source, context);
async function dispatch(name, data = {}) {
  let work;
  handlers.get(name)?.({ ...data, waitUntil: promise => { work = promise; } });
  await work;
}
await dispatch('install');
assert.equal(precached, 1);
assert.equal(skipped, 0, '下载资源不得自动替换使用中的 Service Worker');
let response;
await dispatch('message', { data: { type: 'PICTURE_OCR_UPDATE_PREPARE' }, ports: [{ postMessage: value => { response = value; } }] });
assert.equal(response?.ready, true, '准备消息必须取得页面真实确认');
pageReady = false;
await dispatch('message', { data: { type: 'PICTURE_OCR_UPDATE_APPLY' } });
assert.equal(skipped, 0, '忙碌页面必须阻止激活');
pageReady = true;
await dispatch('message', { data: { type: 'PICTURE_OCR_UPDATE_APPLY' } });
assert.equal(skipped, 1, '所有页面安全就绪后才允许激活');
await Promise.all([dispatch('message', { data: { type: 'PICTURE_OCR_UPDATE_APPLY' } }), dispatch('message', { data: { type: 'PICTURE_OCR_UPDATE_APPLY' } })]);
assert.equal(skipped, 2, '两标签页同时申请激活时共用一次准备与激活');
const leavingId = 'a'.repeat(32);
await dispatch('message', { data: { type: 'PICTURE_OCR_UPDATE_LEAVE', clientId: leavingId }, source: page });
assert.equal(requests.length, 1, '页面离开登记由 Worker 延长生命周期并提交');
assert.equal(new URL(requests[0][0], context.self.registration.scope).pathname, '/api/control/updates/leave');
assert.equal(requests[0][1].method, 'POST');
assert.equal(requests[0][1].headers['X-Evidence-Control'], '1');
assert.equal(JSON.parse(requests[0][1].body).clientId, leavingId);
await dispatch('message', { data: { type: 'PICTURE_OCR_UPDATE_LEAVE', clientId: '../invalid' }, source: page });
await dispatch('message', { data: { type: 'PICTURE_OCR_UPDATE_LEAVE', clientId: leavingId }, source: { url: 'https://untrusted.invalid/' } });
assert.equal(requests.length, 1, '无效标识和非本站页面不得触发控制请求');
let intercepted = false;
handlers.get('fetch')({ request: { url: 'http://127.0.0.1:51730/version.json?update-check=1', method: 'GET', headers: new Map() }, respondWith: () => { intercepted = true; } });
assert.equal(intercepted, false, '版本检查不得读取离线旧缓存');
handlers.get('fetch')({ request: { url: 'http://127.0.0.1:51730/api/control/updates/state', method: 'GET', headers: new Map() }, respondWith: () => { intercepted = true; } });
assert.equal(intercepted, false, '控制接口不得被缓存');
assert.equal(cacheReads, 0);
console.log('Web Service Worker 更新确认、忙碌阻止、显式激活与网络版本元数据测试通过。');
