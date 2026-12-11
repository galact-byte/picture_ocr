import { getPendingWriteCount } from './pendingWrites';
import { backupBlocksUpdate } from './backupService';

const PREPARE = 'PICTURE_OCR_UPDATE_PREPARE';
const UNLOCK = 'PICTURE_OCR_UPDATE_UNLOCK';
const APPLY = 'PICTURE_OCR_UPDATE_APPLY';

function compareVersions(left: string, right: string): number {
  const parse = (version: string) => {
    if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) throw new Error('Web 版本元数据无效。');
    const parts = version.split('.').map(Number);
    if (parts.some(part => !Number.isSafeInteger(part))) throw new Error('Web 版本号超出范围。');
    return parts;
  };
  const a = parse(left), b = parse(right);
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  return 0;
}

async function jsonRequest(path: string, body?: object, timeout = 8000): Promise<unknown> {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET', cache: 'no-store', signal: AbortSignal.timeout(timeout),
    headers: { 'X-Evidence-Control': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const value: unknown = await response.json();
  if (!response.ok) throw new Error(value && typeof value === 'object' && 'message' in value && typeof value.message === 'string' ? value.message : `更新请求失败（HTTP ${response.status}）。`);
  return value;
}

function isUpdateState(value: unknown): value is DesktopUpdateState {
  return !!value && typeof value === 'object' && 'currentVersion' in value && typeof value.currentVersion === 'string'
    && 'message' in value && typeof value.message === 'string' && 'status' in value
    && typeof value.status === 'string' && ['idle', 'unsupported', 'checking', 'current', 'available', 'downloading', 'ready', 'installing', 'error'].includes(value.status);
}

function waitForWorker(registration: ServiceWorkerRegistration): Promise<ServiceWorker> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 30000;
    const timer = setInterval(() => {
      if (registration.waiting) { clearInterval(timer); resolve(registration.waiting); }
      else if (Date.now() >= deadline) { clearInterval(timer); reject(new Error('新版本离线资源未准备完成，未刷新页面。')); }
    }, 100);
  });
}

/** 所有 Web 页面都登记；工作台或失联页面不会因心跳超时而被默认为可安装。 */
export function initializeWebUpdater(): void {
  if (window.evidenceUpdater || !['http:', 'https:'].includes(location.protocol)) return;
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const clientId = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  const localAddress = ['127.0.0.1', 'localhost'].includes(location.hostname);
  const listeners = new Set<(state: DesktopUpdateState) => void>();
  const readiness = new Set<() => boolean>();
  let state: DesktopUpdateState = { status: 'idle', currentVersion: __APP_VERSION__, message: '可检查已部署的 Web 版本。' };
  let local = false, frozen = false, ack: string | null = null, polling = false, installing = false;
  let downloadGeneration = 0;
  const emit = (next: DesktopUpdateState) => {
    state = { ...next, host: local ? 'local-web' : 'hosted-web' };
    listeners.forEach(listener => listener(state));
    return state;
  };
  const canInstall = () => readiness.size > 0 && !backupBlocksUpdate() && getPendingWriteCount() === 0 && [...readiness].every(listener => listener());
  const freeze = (value: boolean) => {
    frozen = value;
    const root = document.getElementById('root');
    if (root) root.inert = value;
  };
  const operation = async (action: string, timeout?: number) => jsonRequest(`/api/control/updates/${action}`, { clientId }, timeout);
  const pulse = async () => {
    if (!local || polling) return;
    polling = true;
    try {
      const result = await jsonRequest('/api/control/updates/pulse', { clientId, ack: ack && canInstall() ? ack : null });
      if (!result || typeof result !== 'object' || !('state' in result) || !isUpdateState(result.state) || !('prepare' in result)) throw new Error('本地更新状态无效。');
      const next = result.state;
      if (frozen && !result.prepare && next.status !== 'installing' && !installing) {
        if (next.currentVersion !== __APP_VERSION__) await reloadUpdatedPage();
        else { ack = null; freeze(false); }
      }
      emit(next);
      if (typeof result.prepare === 'string') {
        if (canInstall()) { freeze(true); ack = result.prepare; }
        else { ack = null; freeze(false); }
      }
    } catch {
      // 重启间隙保留安装锁；不将失联误报为成功，也不丢弃页面登记。
    } finally { polling = false; }
  };
  const ready = (async () => {
    if (localAddress) {
      try {
        const value = await jsonRequest('/api/control/updates/state');
        if (isUpdateState(value)) { local = true; emit(value); await pulse(); }
      } catch { /* 静态托管或开发服务没有本机更新控制端。 */ }
    }
    return state;
  })();

  async function reloadUpdatedPage(): Promise<void> {
    if (getPendingWriteCount() > 0) throw new Error('照片仍在保存，未刷新页面。');
    const registration = await navigator.serviceWorker?.getRegistration('./');
    if (registration) {
      await registration.update();
      if (registration.installing || registration.waiting) {
        const worker = registration.waiting ?? await waitForWorker(registration);
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => { navigator.serviceWorker.removeEventListener('controllerchange', changed); reject(new Error('离线资源激活超时，未刷新页面。')); }, 10000);
          const changed = () => { clearTimeout(timer); navigator.serviceWorker.removeEventListener('controllerchange', changed); resolve(); };
          navigator.serviceWorker.addEventListener('controllerchange', changed);
          worker.postMessage({ type: APPLY });
        });
      }
    }
    location.reload();
  }

  navigator.serviceWorker?.addEventListener('message', event => {
    if (event.data?.type === PREPARE) {
      const accepted = canInstall();
      if (accepted) freeze(true);
      event.ports[0]?.postMessage({ ready: accepted });
    } else if (event.data?.type === UNLOCK && !installing) freeze(false);
    else if (event.data?.type === APPLY && frozen && getPendingWriteCount() === 0) location.reload();
  });

  const bridge: DesktopUpdaterBridge = {
    getState: () => ready.then(() => state),
    onState: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    onReadinessRequest: listener => { readiness.add(listener); return () => readiness.delete(listener); },
    lastResult: async () => {
      await ready;
      if (!local) return null;
      const value = await jsonRequest('/api/control/updates/result');
      if (value && typeof value === 'object' && 'message' in value && typeof value.message === 'string' && 'time' in value && typeof value.time === 'string' && 'logPath' in value && typeof value.logPath === 'string') return { message: value.message, time: value.time, logPath: value.logPath };
      return null;
    },
    check: async () => {
      await ready;
      if (local) { const value = await operation('check'); if (isUpdateState(value)) return emit(value); throw new Error('本地更新响应无效。'); }
      emit({ status: 'checking', currentVersion: __APP_VERSION__, message: '正在检查此地址已部署的 Web 版本…' });
      try {
        const url = new URL('./version.json', location.href); url.searchParams.set('update-check', Date.now().toString());
        const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
        const value: unknown = await response.json();
        if (!response.ok || !value || typeof value !== 'object' || !('version' in value) || typeof value.version !== 'string') throw new Error('无法读取已部署 Web 版本。');
        const newer = compareVersions(value.version, __APP_VERSION__) > 0;
        return emit({ status: newer ? 'available' : 'current', currentVersion: __APP_VERSION__, version: newer ? value.version : undefined, message: newer ? '此地址已部署新版本，可准备离线资源后刷新安装。' : '此地址尚未部署更高版本。' });
      } catch (error) { return emit({ status: 'error', currentVersion: __APP_VERSION__, message: error instanceof Error ? error.message : 'Web 更新检查失败。' }); }
    },
    download: async () => {
      await ready;
      if (local) { const value = await operation('download'); if (isUpdateState(value)) return emit(value); throw new Error('本地下载响应无效。'); }
      if (state.status !== 'available') throw new Error('请先检查可用更新。');
      const generation = ++downloadGeneration;
      emit({ ...state, status: 'downloading', message: '正在准备已部署的新版本离线资源…' });
      const registration = await navigator.serviceWorker?.getRegistration('./');
      if (!registration) return emit({ ...state, status: 'error', message: '当前环境没有可用的离线更新服务。请在支持 Service Worker 的 HTTPS 或本机地址使用。' });
      try { await registration.update(); await waitForWorker(registration); if (generation === downloadGeneration) emit({ ...state, status: 'ready', message: '新版本资源已准备；所有页面安全就绪后即可刷新。' }); }
      catch (error) { if (generation === downloadGeneration) emit({ ...state, status: 'error', message: error instanceof Error ? error.message : '准备更新失败。' }); }
      return state;
    },
    cancel: async () => { await ready; if (local) await operation('cancel'); else { downloadGeneration++; emit({ ...state, status: 'available', message: '已停止本次更新操作，离线资源不影响当前页面。' }); } },
    install: async () => {
      await ready;
      if (state.status !== 'ready' || !canInstall()) throw new Error('请等待保存完成，结束其他操作并返回首页。');
      const target = state.version;
      installing = true;
      try {
        if (local) {
          await operation('install', 30000);
          freeze(true); emit({ ...state, status: 'installing', message: '正在重启本地服务，保持原访问地址和项目数据…' });
          const deadline = Date.now() + 90000;
          while (Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 500));
            try {
              const value = await jsonRequest('/api/control/updates/state', undefined, 2000);
              if (isUpdateState(value) && value.currentVersion === target) { await reloadUpdatedPage(); return; }
              if (isUpdateState(value) && value.currentVersion === __APP_VERSION__ && value.status !== 'installing') {
                const result = await jsonRequest('/api/control/updates/result');
                if (result && typeof result === 'object' && 'success' in result && result.success === false && 'message' in result) {
                  throw new Error(`更新未安装，已返回旧版：${String(result.message)}`);
                }
              }
              if (isUpdateState(value) && value.status === 'error') throw new Error(value.message);
            } catch (error) { if (error instanceof Error && !['TypeError', 'TimeoutError', 'AbortError'].includes(error.name)) throw error; }
          }
          throw new Error('未确认新版本地服务已就绪，未刷新页面。请查看更新日志。');
        }
        const registration = await navigator.serviceWorker?.getRegistration('./');
        if (!registration?.active || !registration.waiting) throw new Error('待安装的 Web 资源已变化，请重新检查。');
        const accepted = await new Promise<boolean>((resolve, reject) => {
          const channel = new MessageChannel();
          const timer = setTimeout(() => { channel.port1.close(); reject(new Error('其他页面未响应，未安装更新。')); }, 5000);
          channel.port1.onmessage = event => { clearTimeout(timer); channel.port1.close(); resolve(event.data?.ready === true); };
          registration.active!.postMessage({ type: PREPARE }, [channel.port2]);
        });
        if (!accepted || !canInstall()) throw new Error('其他页面尚未安全就绪。请保存并返回首页后重试。');
        emit({ ...state, status: 'installing', message: '正在激活 Web 更新并刷新原地址…' });
        await reloadUpdatedPage();
      } catch (error) {
        freeze(false); ack = null;
        if (!local) (await navigator.serviceWorker?.getRegistration('./'))?.active?.postMessage({ type: UNLOCK });
        emit({ ...state, status: local && state.status !== 'ready' ? 'error' : 'ready', message: error instanceof Error ? error.message : '安装未完成，当前页面保持可用。' });
        throw error;
      } finally { installing = false; }
    },
  };
  window.evidenceUpdater = bridge;
  void ready.then(() => { if (state.status === 'idle') return bridge.check(); }).catch(() => {});
  setInterval(() => void pulse(), 1000);
  window.addEventListener('pagehide', () => {
    if (!local) return;
    const controller = navigator.serviceWorker?.controller;
    if (controller) controller.postMessage({ type: 'PICTURE_OCR_UPDATE_LEAVE', clientId });
    else void fetch('/api/control/updates/leave', { method: 'POST', keepalive: true, headers: { 'X-Evidence-Control': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId }) }).catch(() => {});
  });
  window.addEventListener('pageshow', () => void pulse());
}
