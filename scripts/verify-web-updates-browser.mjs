import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'vite';
import { build as bundle } from 'esbuild';
import { connectBrowser } from './browser-test-client.mjs';
import { snapshot } from './lan-test-helpers.mjs';

const repository = process.cwd();
const parent = path.resolve('.trellis/.runtime/web-update-browser');
await fs.mkdir(parent, { recursive: true });
const root = path.join(parent, 'current');
await fs.mkdir(root, { recursive: true });
console.log('隔离 Web 更新验证目录：' + root);
const packaged = process.argv.includes('--zip');
const installation = path.join(root, `${packaged ? '发行' : '源码'} 中文 空格 ' & $ [目录]`);
const transport = path.join(root, 'transport');
await fs.mkdir(installation, { recursive: true });
await fs.mkdir(transport, { recursive: true });
const report = [], clients = [], children = [];
const programs = ['start-server.ps1', 'scripts/WebUpdate.cs', '启动证据采集工具.bat'];
const psQuote = value => "'" + value.replaceAll("'", "''") + "'";
async function run(executable, args, cwd = repository) {
  const child = spawn(executable, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout.on('data', bytes => { output += bytes; });
  child.stderr.on('data', bytes => { output += bytes; });
  const result = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  assert.equal(result, 0, `${executable} 执行失败：${output}`);
  return output;
}
const powershell = command => run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')]);
async function freePort() {
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}
async function wait(test, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { const value = await test(); if (value) return value; } catch (error) { last = error; }
    await delay(150);
  }
  throw new Error(`${label} 超时${last ? '：' + last.message : ''}`);
}
const port = await freePort();
const origin = `http://127.0.0.1:${port}`;
const headers = { 'X-Evidence-Control': '1', 'Content-Type': 'application/json' };
async function request(action, body, extraHeaders = {}) {
  return fetch(`${origin}/api/control/updates/${action}`, { method: body ? 'POST' : 'GET', headers: { ...headers, ...extraHeaders }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) });
}
const state = async () => (await request('state')).json();
async function stopHost() {
  const output = await run('netstat.exe', ['-ano', '-p', 'TCP']);
  const pids = new Set(output.split(/\r?\n/).filter(line => line.includes(`127.0.0.1:${port} `) && line.includes('LISTENING')).map(line => line.trim().split(/\s+/).at(-1)));
  for (const pid of pids) await run('taskkill.exe', ['/PID', pid, '/T', '/F']);
}
async function launchBat() {
  // 正式 BAT 不改写；夹具宿主使用独立端口，由下方隔离浏览器接管打开页面。
  const log = await fs.open(path.join(root, 'launcher.log'), 'a');
  const env = { ...process.env };
  if (packaged) {
    const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH');
    const system = path.join(process.env.SystemRoot, 'System32');
    env[key] = [system, path.join(system, 'WindowsPowerShell/v1.0')].join(';');
  }
  const child = spawn('cmd.exe', ['/d', '/c', '启动证据采集工具.bat'], { cwd: installation, env, stdio: ['ignore', log.fd, log.fd] });
  children.push(child);
  child.once('exit', () => void log.close());
  await wait(async () => (await state()).currentVersion, '真实 BAT 启动');
  return child;
}
async function screenshot(client, name) {
  await client.send('Page.bringToFront');
  const image = await client.send('Page.captureScreenshot', { format: 'png' });
  await fs.writeFile(path.join(root, name), Buffer.from(image.data, 'base64'));
}
async function page(client, expression) { return client.evaluate(expression); }
async function click(client, text) {
  await wait(() => page(client, `[...document.querySelectorAll('button')].some(b=>b.textContent.trim()===${JSON.stringify(text)}&&!b.disabled)`), `按钮就绪：${text}`);
  await page(client, `(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!b||b.disabled)throw Error('按钮不可用：'+${JSON.stringify(text)});b.click()})()`);
}
async function newTab(browserPort, url) {
  const target = await fetch(`http://127.0.0.1:${browserPort}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' }).then(response => response.json());
  const client = await connectBrowser(browserPort, candidate => candidate.id === target.id);
  clients.push(client);
  await client.send('Page.enable');
  await client.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  return client;
}
let browser;
try {
  const old = path.join(root, 'old');
  await fs.mkdir(old, { recursive: true });
  await fs.writeFile(path.join(old, 'package.json'), JSON.stringify({ version: '0.13.1' }));
  await build({ plugins: [{ name: 'verify-update-pending-write', enforce: 'pre', transform(source, id) { if (id.endsWith('/src/utils/pendingWrites.ts')) return source + '\nwindow.holdTestWrite = () => trackWrite(new Promise(resolve => {window.finishTestWrite = resolve}));'; } } ], define: { __APP_VERSION__: JSON.stringify('0.13.1') }, build: { outDir: path.join(old, 'dist'), emptyOutDir: true } });
  await run(process.execPath, [path.join(repository, 'scripts/generate-service-worker.mjs')], old);
  await fs.cp(path.join(old, 'dist'), path.join(installation, 'dist'), { recursive: true });
  await fs.mkdir(path.join(installation, 'scripts'), { recursive: true });
  for (const name of programs) await fs.copyFile(path.join(repository, name), path.join(installation, name));
  const hostPath = path.join(installation, 'scripts/WebUpdate.cs');
  await fs.writeFile(path.join(root, 'launcher.log'), '');
  const serverSource = await fs.readFile(path.join(installation, 'start-server.ps1'), 'utf8');
  assert.equal(serverSource.split('$script:DefaultPort = 51730').length, 2);
  const testServer = serverSource.replace('$script:DefaultPort = 51730', `$NoBrowser = $true\n$script:DefaultPort = ${port}`)
    .replace(/function Get-PrivateLanAddresses \{[\s\S]*?\nfunction Get-FreePort/, "function Get-PrivateLanAddresses { @([pscustomobject]@{name='isolated';address='127.0.0.2'}) }\nfunction Get-FreePort");
  await fs.writeFile(path.join(installation, 'start-server.ps1'), testServer);
  // 构造真实源码模式，但不运行真实 npm；升级后再次 BAT 启动必须命中内容指纹。
  if (!packaged) {
  await fs.mkdir(path.join(installation, 'src'), { recursive: true });
  await fs.writeFile(path.join(installation, 'src/input.ts'), 'export const originalSource = true;');
  await fs.writeFile(path.join(installation, 'package.json'), JSON.stringify({ version: '0.13.1' }));
  // 使用正式启动器自己的指纹计算，而不是在测试里复制一套实现。
  const bat = await fs.readFile(path.join(installation, programs.at(-1)), 'utf8');
  const command = bat.match(/powershell\.exe -NoProfile -Command \^\r?\n([\s\S]*?)\r?\nset "SERVER_EXIT_CODE/)[1].split(/\r?\n/).map(line => line.trim().replace(/ \^$/, '').slice(1,-1)).join(' ');
  await powershell(`Set-Location -LiteralPath ${psQuote(installation)}; [Environment]::CurrentDirectory=${psQuote(installation)}; ${command.replace('exit 10', 'exit 0')}`);
  const marker = path.join(installation, 'node_modules/.cache/picture-ocr-web-build');
  try { await fs.copyFile(marker + '.pending', marker + '.sha256'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  } else {
    await assert.rejects(fs.stat(path.join(installation, 'src')), { code: 'ENOENT' });
  }
  const archiveRoot = path.join(root, 'archive/picture-ocr-v0.13.2');
  await fs.mkdir(archiveRoot, { recursive: true });
  await fs.cp('dist', path.join(archiveRoot, 'dist'), { recursive: true });
  await fs.mkdir(path.join(archiveRoot, 'scripts'), { recursive: true });
  for (const name of programs) await fs.copyFile(name, path.join(archiveRoot, name));
  // 只在发行夹具中拒绝新版的第一次启动，旧宿主必须从备份恢复。
  const failOnce = path.join(installation, 'fail-new-host.once');
  const archivedServer = packaged ? testServer.replace('$NoBrowser = $true', `if (Test-Path -LiteralPath ${psQuote(failOnce)}) { exit 1 }; $NoBrowser = $true`) : testServer;
  await fs.writeFile(path.join(archiveRoot, 'start-server.ps1'), archivedServer);
  const zip = path.join(transport, 'update.zip');
  // 与发布工作流一致，使用 ZIP 标准的正斜杠路径；Windows .NET Framework 会生成反斜杠条目。
  await run('python', ['-c', "import pathlib,sys,zipfile; root=pathlib.Path(sys.argv[1]); archive=zipfile.ZipFile(sys.argv[2],'w',compression=zipfile.ZIP_DEFLATED); [archive.write(p,p.relative_to(root).as_posix()) for p in root.rglob('*') if p.is_file() and ('dist' in p.relative_to(root).parts or p.name in ('start-server.ps1','WebUpdate.cs','启动证据采集工具.bat'))]; archive.close()", path.dirname(archiveRoot), zip]);
  const bytes = await fs.readFile(zip);
  const manifest = { schemaVersion: 1, version: '0.13.2', file: 'picture-ocr-v0.13.2.zip', size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  await fs.writeFile(path.join(transport, 'manifest.json'), JSON.stringify(manifest));
  const release = { tag_name: 'v0.13.2', draft: false, prerelease: false, assets: [{ name: manifest.file, size: bytes.length }, { name: 'picture-ocr-web-update.json', size: JSON.stringify(manifest).length }] };
  const metadata = path.join(transport, 'release.json');
  await fs.writeFile(metadata, JSON.stringify(release));
  // 只在隔离副本替换传输函数；生产脚本没有测试 URL、开关或环境变量。
  const seam = 'Uri uri=new Uri(url);';
  const worker = await fs.readFile(hostPath, 'utf8');
  assert.equal(worker.split(seam).length, 2);
  const fixture = `if (url.StartsWith("https://")) {
    string name=url.EndsWith("/latest")?"release.json":url.EndsWith(".json")?"manifest.json":"update.zip";
    using(var input=File.OpenRead(Path.Combine(@"${transport.replaceAll('"','""')}",name))){byte[] buffer=new byte[8192];int n;while((n=input.Read(buffer,0,buffer.Length))>0){token.ThrowIfCancellationRequested();output.Write(buffer,0,n);if(progress!=null){progress(output.Position);Thread.Sleep(15);}}} return;
  }`;
  await fs.writeFile(hostPath, worker.replace(seam, () => fixture + seam).replace('return new {status,', 'return new {traceClients=pages, status,'));
  await launchBat();
  assert.equal((await state()).currentVersion, '0.13.1');
  assert.equal((await request('state', undefined, { 'X-Evidence-Control': '0' })).status, 403);
  assert.equal((await request('state', undefined, { Origin: 'https://untrusted.invalid' })).status, 403);
  const badHostStatus = await new Promise((resolve, reject) => {
    const req = httpRequest(`${origin}/api/control/updates/state`, { headers: { ...headers, Host: 'untrusted.invalid' } }, response => { response.resume(); resolve(response.statusCode); });
    req.once('error', reject); req.end();
  });
  assert.equal(badHostStatus, 403);
  const unknown = await request('pulse', { clientId: 'invalid' });
  assert.equal(unknown.status, 409);
  report.push(`正式 BAT ${packaged ? '发行模式（PATH 不含 Node/npm）' : '源码模式'}启动；跨域、非本机 Host 和无效控制请求被拒绝。`);

  const clientId = 'a'.repeat(32);
  await request('pulse', {clientId});
  for (const [change, expected] of [[{tag_name:'v0.13.1'},'current'], [{tag_name:'v0.12.0'},'current'], [{draft:true},'error'], [{prerelease:true},'error'], [{assets:[]},'error']]) {
    await fs.writeFile(metadata, JSON.stringify({...release,...change}));
    await request('check', {clientId});
    await wait(()=>state().then(s=>s.status===expected),'发布元数据判定');
  }
  await fs.unlink(metadata);
  await request('check', {clientId});
  await wait(()=>state().then(s=>s.status==='error'),'源不可用');
  await fs.writeFile(metadata, JSON.stringify(release));
  await request('cancel', {clientId});
  await request('leave', {clientId});
  const browserPort = await freePort();
  browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--no-first-run', '--no-proxy-server', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--window-size=1360,940', `--remote-debugging-port=${browserPort}`, `--user-data-dir=${path.join(root, 'profile')}`, origin], { stdio: 'ignore' });
  const first = await connectBrowser(browserPort, target => target.url.startsWith(origin));
  clients.push(first);
  await first.send('Page.enable');
  await first.send('Page.bringToFront');
  await first.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await first.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await wait(() => page(first, `!!document.querySelector('header') && window.evidenceUpdater?.getState().then(s=>s.host==='local-web')`), '本地 Web 更新桥');
  await wait(() => page(first, `!!navigator.serviceWorker.controller`), '旧版本离线资源激活');
  const api = await bundle({ stdin: { contents: "export {createProjectDocument,saveProjectWithImages,loadProject,resolveImageData} from './src/utils/db';", resolveDir: repository }, bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'updateTestApi' });
  const apiSource = api.outputFiles[0].text;
  await page(first, apiSource);
  const seed = await page(first, `(async()=>{const api=updateTestApi;const doc=api.createProjectDocument({systemName:'Web 更新保留验证系统'});doc.id='web-update-qa-system';doc.assets=[{id:'asset',name:'原有资产',categoryId:doc.categories[0].id,items:[{id:'item',label:'原有图片',required:true,fromTemplateId:null,images:[{id:'image',fileName:'original.png',caption:'更新前图片',uploadedAt:'2026-11-30',data:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='}]}]}];await api.saveProjectWithImages(doc);const project=await api.loadProject(doc.id);return{project,image:await api.resolveImageData(doc.id,project.assets[0].items[0].images[0])}})()`);
  await page(first, `window.__webUpdateTestDocument='initial'`);
  await first.send('Page.reload', { ignoreCache: true });
  await wait(() => page(first, `!window.__webUpdateTestDocument && !!document.querySelector('header') && window.evidenceUpdater?.getState().then(s=>s.host==='local-web')`), '已存项目重新读取');
  await wait(async () => Object.keys((await state()).traceClients).length === 1, '刷新后旧文档登记释放');
  const second = await newTab(browserPort, origin + '/?second=1');
  await wait(() => page(second, `!!document.querySelector('header') && window.evidenceUpdater?.getState().then(s=>s.host==='local-web')`), '第二标签页登记');
  await wait(() => page(first, `window.evidenceUpdater.getState().then(s=>s.status==='available')`), '真实控制端检查资产');
  await click(first, '发现更新');
  await click(first, '下载更新');
  await wait(() => state().then(s => s.status === 'downloading'), '开始下载');
  await click(first, '取消下载');
  await wait(() => state().then(s => s.status === 'idle'), '真实后台下载取消');
  await click(first, '重新检查');
  await wait(() => state().then(s => s.status === 'available'), '取消后重新检查');
  await fs.writeFile(path.join(transport, 'manifest.json'), JSON.stringify({ ...manifest, sha256: '0'.repeat(64) }));
  await page(first, `window.evidenceUpdater.check()`);
  await wait(() => state().then(s => s.status === 'available'), '坏摘要清单载入');
  await page(first, `window.evidenceUpdater.download()`);
  await wait(() => state().then(s => s.status === 'error' && s.message.includes('SHA-256')), '真实下载摘要不符拒绝');
  assert.equal((await state()).currentVersion, '0.13.1');
  await fs.writeFile(path.join(transport, 'manifest.json'), JSON.stringify(manifest));
  await page(first, `window.evidenceUpdater.check()`);
  await wait(() => state().then(s => s.status === 'available'), '正确清单重试');
  await page(first, `window.evidenceUpdater.download()`);
  await wait(() => state().then(s => s.status === 'ready'), '真实 ZIP 下载校验');
  await wait(() => page(first, `!![...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='重启并安装'&&!b.disabled)`), '就绪按钮');
  await screenshot(first, 'local-web-ready.png');
  report.push('真实作业检查/流式下载、取消与重试；错误 SHA-256 拒绝且旧版未变；正确 ZIP 就绪；正式页面显示沿用的入口与弹窗。');

  const lanControl = (action, data) => fetch(`${origin}/api/control/${action}`, { method: 'POST', headers, body: JSON.stringify(data) });
  assert.equal((await lanControl('start', { selectedAddress: '127.0.0.2', snapshot })).status, 200);
  assert.match(await page(first, `window.evidenceUpdater.install().then(()=>'',e=>e.message)`), /采集/);
  assert.equal((await lanControl('stop', {})).status, 200);
  await page(second, `void window.holdTestWrite()`);
  assert.match(await page(first, `window.evidenceUpdater.install().then(()=>'',e=>e.message)`), /其他页面|安全/);
  await page(second, `window.finishTestWrite()`);
  await click(second, '新建项目');
  await wait(() => page(second, `!!document.querySelector('[role=dialog]')`), '第二页面进入忙碌状态');
  const blocked = await page(first, `window.evidenceUpdater.install().then(()=>({ok:true}),e=>({error:e.message}))`);
  assert.match(blocked.error, /其他页面|安全/);
  assert.equal((await state()).currentVersion, '0.13.1');
  await wait(() => page(first, `!document.getElementById('root').inert`), '安装失败解锁');
  await click(second, '取消');
  await wait(() => page(second, `!document.querySelector('[role=dialog]')`), '关闭忙碌页面弹窗');
  // 失联页面没有心跳时也不能自动从门禁删除。
  const staleId = 'e'.repeat(32);
  assert.equal((await request('pulse', { clientId: staleId })).status, 200);
  const stale = await page(first, `window.evidenceUpdater.install().then(()=>({ok:true}),e=>({error:e.message}))`);
  assert.match(stale.error, /其他页面|失联/);
  assert.equal((await state()).currentVersion, '0.13.1');
  await request('leave', { clientId: staleId });
  report.push('多标签页：另一页新建弹窗阻止安装，失败后解锁；失联登记不因超时被默认为安全。');
  if (packaged) {
    await fs.writeFile(failOnce, '');
    const failure = await page(first, `window.evidenceUpdater.install().then(()=>null,e=>e.message)`);
    assert.match(failure, /新服务未在原端口就绪/);
    assert.equal((await state()).currentVersion, '0.13.1');
    assert.equal((await request('result').then(r=>r.json())).success, false);
    assert.equal(await page(first, `document.getElementById('root').inert`), false);
    await fs.unlink(failOnce);
    await page(first, `window.evidenceUpdater.check()`);
    await wait(() => state().then(s=>s.status==='available'), '回退后重新检查');
    await page(first, `window.evidenceUpdater.download()`);
    await wait(() => page(first, `window.evidenceUpdater.getState().then(s=>s.status==='ready')`), '回退后重新下载');
    report.push('发行 ZIP：新服务启动失败后旧宿主在原端口就绪，页面解除安装锁并可重试。');
  }
  await page(first, `window.updateInstallResult=null;void window.evidenceUpdater.install().catch(e=>{window.updateInstallResult=e.message})`);
  await wait(async () => (await state()).currentVersion === '0.13.2', '独立助手替换与原端口重启', 60000);
  await wait(() => page(first, `window.evidenceUpdater?.getState().then(s=>s.currentVersion==='0.13.2')`), '第一页更新后刷新', 45000);
  await wait(() => page(second, `window.evidenceUpdater?.getState().then(s=>s.currentVersion==='0.13.2')`), '第二页更新后刷新', 45000);
  assert.equal(await page(first, 'location.origin'), origin);
  assert.equal(await page(second, 'location.origin'), origin);
  await page(first, apiSource);
  const restored = await page(first, `(async()=>{const p=await updateTestApi.loadProject('web-update-qa-system');return{project:p,image:await updateTestApi.resolveImageData(p.id,p.assets[0].items[0].images[0])}})()`);
  assert.deepEqual(restored, seed);
  await page(first, `(async()=>{const img=new Image();img.src=${JSON.stringify(seed.image)};await img.decode();if(!img.naturalWidth)throw Error('原图片无法显示')})()`);
  if (!packaged) assert.equal(await fs.readFile(path.join(installation, 'src/input.ts'), 'utf8'), 'export const originalSource = true;');
  const result = await wait(async () => { const value = JSON.parse(await fs.readFile(path.join(installation, '.picture-ocr-web-update-result.json'), 'utf8')); return value.success && value; }, '助手成功结果');
  assert.equal(JSON.parse(await fs.readFile(path.join(result.logPath, 'previous/dist/version.json'), 'utf8')).version, '0.13.1');
  await screenshot(first, 'local-web-updated.png');
  report.push('正式 BAT→控制端→真实 ZIP 校验→独立助手→同源同端口重启→两标签页刷新：原项目逐值、原图片逐字节一致且可解码，原源码未改，旧程序备份存在。');
  await stopHost();
  await launchBat();
  assert.equal((await state()).currentVersion, '0.13.2');
  assert.equal(JSON.parse(await fs.readFile(path.join(installation, 'dist/version.json'), 'utf8')).version, '0.13.2');
  assert.equal((await fs.readFile(path.join(root, 'launcher.log'), 'utf8')).includes('Rebuilding'), false);
  report.push('再次运行原 BAT 仍为新版本，没有重新构建为旧版。');
  await fs.writeFile(path.join(parent, packaged ? 'latest-zip.json' : 'latest.json'), JSON.stringify({ root, origin, result, report, boundary: '仅隔离副本替换网络传输；不是 GitHub 线上资产下载证据。' }, null, 2));
  console.log(report.join('\n'));
} catch (error) {
  await fs.writeFile(path.join(root, 'failure.json'), JSON.stringify({ error: error.stack, state: await state().catch(e => ({ error: e.message })) }, null, 2));
  throw error;
} finally {
  for (const client of clients) client.close();
  browser?.kill();
  await stopHost().catch(error => console.error('清理隔离宿主失败：' + error.message));
  for (const child of children) if (child.exitCode === null) child.kill();
}
