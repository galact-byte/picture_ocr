// 归档/存储提醒界面回归：先 npm run build，再在隔离 Chrome（dist + 模拟本机控制接口）与正式 Electron 入口各跑一轮。
// 截图写到 .trellis/.runtime/archive-ui-qa/ 供人工比对样式。
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const backupUi = process.argv.includes('--backup');
const output = path.resolve(backupUi ? '.trellis/.runtime/storage-protection-qa' : '.trellis/.runtime/archive-ui-qa');
mkdirSync(output, { recursive: true });
if (!existsSync('dist/index.html')) throw new Error('请先 npm run build');

const bundle = (await build({ entryPoints: [backupUi ? 'scripts/backup-runtime-cases.mjs' : 'scripts/archive-ui-cases.mjs'], bundle: true, write: false, format: 'iife', globalName: 'cases', platform: 'browser', loader: { '.png': 'dataurl' } })).outputFiles[0].text + '\nwindow.cases = cases;';
const GB = 1024 * 1024 * 1024;
let diskHeaders = [];
const server = createServer((req, res) => {
  if (req.url === '/api/control/disk-free') {
    diskHeaders.push(req.headers['x-evidence-control']);
    res.setHeader('Content-Type', 'application/json');
    // 低于默认紧急线 3GB → Web 端提醒为紧急。
    res.end(JSON.stringify({ drive: 'C:', freeBytes: 1 * GB, totalBytes: 100 * GB }));
    return;
  }
  const relative = decodeURIComponent((req.url || '/').split('?')[0]);
  const file = path.resolve('dist', `.${relative === '/' ? '/index.html' : relative}`);
  if (!file.startsWith(path.resolve('dist') + path.sep) || !existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.setHeader('Content-Type', ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png' })[path.extname(file)] || 'application/octet-stream');
  res.end(readFileSync(file));
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

async function connect(port, handleBeforeUnload = true) {
  for (let n = 0; n < 150; n++) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
      const target = targets.find((t) => t.type === 'page' && (t.url.startsWith('file:') || t.url.startsWith('http:')));
      if (target) {
        const socket = new WebSocket(target.webSocketDebuggerUrl);
        const pending = new Map();
        let id = 0;
        const dialogs = [];
        const browserErrors = [];
        let lastCommand = 'connect';
        socket.addEventListener('message', (event) => {
          const message = JSON.parse(event.data);
          if (message.method === 'Runtime.exceptionThrown') browserErrors.push({ type: 'exception', detail: message.params.exceptionDetails });
          if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') browserErrors.push({ type: 'console', command: lastCommand, detail: message.params.args });
          if (message.method === 'Network.loadingFailed' && !message.params.canceled) browserErrors.push({ type: 'request', detail: message.params });
          if (message.method === 'Network.responseReceived' && message.params.response.status >= 400) browserErrors.push({ type: 'http', url: message.params.response.url, status: message.params.response.status });
          if (message.method === 'Page.javascriptDialogOpening') {
            dialogs.push(message.params.type);
            if (message.params.type === 'beforeunload' && handleBeforeUnload) void send('Page.handleJavaScriptDialog', { accept: true });
          }
          const entry = pending.get(message.id);
          if (!entry) return;
          pending.delete(message.id);
          if (message.error) entry.reject(new Error(message.error.message)); else entry.resolve(message.result);
        });
        await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
        const send = (method, params = {}) => new Promise((resolve, reject) => {
          lastCommand = `${method} ${params.expression?.slice(0, 100) ?? ''}`;
          const requestId = ++id;
          const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`浏览器命令超时：${method} ${params.expression?.slice(0, 80) ?? ''}`)); }, 60000);
          pending.set(requestId, { resolve: (v) => { clearTimeout(timer); resolve(v); }, reject: (e) => { clearTimeout(timer); reject(e); } });
          socket.send(JSON.stringify({ id: requestId, method, params }));
        });
        const evaluate = async (expression) => {
          const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
          if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
          return result.result.value;
        };
        await send('Runtime.enable');
        await send('Network.enable');
        return { send, evaluate, dialogs, browserErrors, close: () => socket.close() };
      }
    } catch { /* 尚未启动 */ }
    await delay(100);
  }
  throw new Error('无法连接隔离浏览器');
}

// 实际 Web 目录选择器使用 Windows 原生窗口，不以 OPFS 或模拟句柄替代。
async function nativeDirectory(pid, directory, cancel = false) {
  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName System.Windows.Forms
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class PickerWindows {
  public delegate bool Callback(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(Callback c, IntPtr p);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder b, int n);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint x, uint y, uint data, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out Rect r);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern IntPtr GetDlgItem(IntPtr h, int id);
  [DllImport("user32.dll")] public static extern bool EnumChildWindows(IntPtr h, Callback c, IntPtr p);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, string l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder t, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, StringBuilder l);
}
'@
$window = $null
for ($i = 0; $i -lt 60; $i++) {
  $script:pickerHandle = [IntPtr]::Zero
  $processIds = @(${pid}) + @(Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq ${pid} -and $_.Name -eq 'chrome.exe' } | ForEach-Object { [int]$_.ProcessId })
  [PickerWindows]::EnumWindows({ param($handle, $unused)
    [uint32]$owner = 0
    [void][PickerWindows]::GetWindowThreadProcessId($handle, [ref]$owner)
    if ($owner -in $processIds) {
      $className = New-Object System.Text.StringBuilder 256
      [void][PickerWindows]::GetClassName($handle, $className, 256)
      if ($className.ToString() -eq '#32770' -and [PickerWindows]::IsWindowVisible($handle)) { $script:pickerHandle = $handle; return $false }
    }
    return $true
  }, [IntPtr]::Zero) | Out-Null
  if ($script:pickerHandle -ne [IntPtr]::Zero) { $window = $script:pickerHandle; break }
  Start-Sleep -Milliseconds 100
}
if (!$window) { throw 'Native folder picker not found in isolated process tree' }
$title = New-Object System.Text.StringBuilder 256
[void][PickerWindows]::GetWindowText($script:pickerHandle, $title, 256)
Write-Output ('PICKER: ' + $title)
if ([PickerWindows]::GetForegroundWindow() -ne $script:pickerHandle) {
  [void][PickerWindows]::SetForegroundWindow($script:pickerHandle)
  if ([PickerWindows]::GetForegroundWindow() -ne $script:pickerHandle) { throw 'Isolated picker cannot receive foreground focus' }
}
Start-Sleep -Milliseconds 200
${cancel ? "[void][PickerWindows]::PostMessage([PickerWindows]::GetDlgItem($script:pickerHandle, 2), 0xF5, [IntPtr]::Zero, [IntPtr]::Zero); Start-Sleep -Milliseconds 500" : `
$folderInput = [PickerWindows]::GetDlgItem($script:pickerHandle, 1152)
if ($folderInput -eq [IntPtr]::Zero) { throw 'Native folder input not found' }
$expectedPath = '${directory.replaceAll('/', '\\').replaceAll("'", "''")}'
[void][PickerWindows]::SendMessage($folderInput, 0xC, [IntPtr]::Zero, $expectedPath)
$actualPath = New-Object System.Text.StringBuilder 32768
[void][PickerWindows]::SendMessage($folderInput, 0xD, [IntPtr]32768, $actualPath)
Write-Output ('ADDRESS: ' + $actualPath)
if ($actualPath.ToString() -cne $expectedPath) { throw 'Native picker address differs from requested directory' }
$button = [PickerWindows]::GetDlgItem($script:pickerHandle, 1)
if ($button -eq [IntPtr]::Zero) { throw 'Select folder button not found' }
$caption = New-Object System.Text.StringBuilder 256
[void][PickerWindows]::SendMessage($button, 0xD, [IntPtr]256, $caption)
Write-Output ('BUTTON: ' + $caption)
[void][PickerWindows]::PostMessage($button, 0xF5, [IntPtr]::Zero, [IntPtr]::Zero)
Start-Sleep -Milliseconds 700
Write-Output 'FOLDER SELECTED'
$main = Get-Process -Id ${pid}
$browser = [System.Windows.Automation.AutomationElement]::FromHandle($main.MainWindowHandle)
$browser.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | ForEach-Object { $_.Current.Name } | Set-Content -Encoding UTF8 '${path.join(output, 'native-permission-text.txt').replaceAll("'", "''")}'
$buttons = $browser.FindAll([System.Windows.Automation.TreeScope]::Descendants, (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)))
$buttons | ForEach-Object { $_.Current.Name } | Set-Content -Encoding UTF8 '${path.join(output, 'permission-buttons.txt').replaceAll("'", "''")}'
$allow = @($buttons | Where-Object { $_.Current.IsEnabled -and !$_.Current.IsOffscreen -and $_.Current.Name -match '^(允许|Allow|每次访问时允许|Allow on every visit|保存更改|Save changes)$' })[0]
if (!$allow) { throw 'Native permission approval button not found' }
$rect = $allow.Current.BoundingRectangle
Write-Output ('PERMISSION: ' + $allow.Current.Name + ' at ' + $rect)
[void][PickerWindows]::SetForegroundWindow($main.MainWindowHandle)
[void][PickerWindows]::SetCursorPos([int]($rect.Left + $rect.Width / 2), [int]($rect.Top + $rect.Height / 2))
[PickerWindows]::mouse_event(0x2, 0, 0, 0, [UIntPtr]::Zero)
[PickerWindows]::mouse_event(0x4, 0, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 300
`}
`;
  const scriptPath = path.join(output, 'native-picker.ps1');
  writeFileSync(scriptPath, '\ufeff' + script, 'utf8');
  await new Promise((resolve, reject) => execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], { timeout: 40000, windowsHide: true }, (error, stdout, stderr) => { writeFileSync(path.join(output, cancel ? 'native-cancel-flow.log' : 'native-flow.log'), stdout + stderr); error ? reject(new Error(`原生目录框失败 code=${error.code} signal=${error.signal}\n${stdout}\n${stderr}`)) : resolve(); }));
}

async function runBackupCloseUi(client, profile, directory, exited, pass, shot) {
  let sequence = 0;
  const state = () => JSON.parse(readFileSync(path.join(profile, 'close-state.json'), 'utf8'));
  const until = async (check, label) => {
    for (let n = 0; n < 150; n++) {
      if (check()) return;
      await delay(50);
    }
    throw new Error(`生命周期等待超时：${label}；${JSON.stringify(state())}`);
  };
  const command = async action => {
    const id = ++sequence;
    const file = path.join(profile, 'close-command.json');
    writeFileSync(file + '.tmp', JSON.stringify({ id, action }));
    renameSync(file + '.tmp', file);
    await until(() => existsSync(path.join(profile, `close-ack-${id}`)), action);
  };
  const reminder = () => client.evaluate('cases.uiUntil(() => [...document.querySelectorAll("[role=dialog]")].some(el => /存在未备份变更|等待副本安全收尾/.test(el.textContent)), "真实关窗提醒")');
  const cancel = async () => {
    await client.evaluate('cases.uiClick("取消")');
    await client.evaluate('cases.uiUntil(() => ![...document.querySelectorAll("[role=dialog]")].some(el => /仍要退出|安全收尾后退出/.test(el.textContent)), "取消退出")');
  };
  await client.evaluate('document.querySelector("[aria-label=自动备份]").click()');
  await client.evaluate('cases.uiMode("auto")');
  await client.evaluate('cases.uiChangeForClose()');
  await until(() => state().exitState?.dirty, '主进程收到自动模式未备份状态');
  await command('close'); await reminder(); await shot('close-dirty'); await cancel();
  assert.equal(await client.evaluate('!!document.querySelector("#project-list-title")'), true);
  pass('真实 BrowserWindow.close 在自动未备份时提醒，取消保留工作台');

  // 在渲染进程真实 beforeunload 拒绝一次关闭，观察正式 preload 的取消通知恢复调度。
  await client.evaluate('window.__cancelClose = e => { e.preventDefault(); e.returnValue = ""; }; window.addEventListener("beforeunload", window.__cancelClose)');
  const prevented = state().prevented;
  await command('close'); await reminder(); await client.evaluate('cases.uiClick("仍要退出")');
  await until(() => state().prevented > prevented && state().exitState?.dirty, '取消关闭后重新报告未备份状态');
  await command('close'); await reminder(); await cancel();
  pass('确认退出后真实 beforeunload 拒绝关闭，取消通知恢复未备份提醒，第二次关闭仍受保护');

  await client.evaluate('document.querySelector("[aria-label=自动备份]").click()');
  await client.evaluate('cases.uiMode("manual")');
  await command('hold-read');
  await client.evaluate('cases.uiClick("立即备份")');
  await until(() => state().readHeld && state().exitState?.busy, '实际磁盘 ZIP 写出，暂停一次读回');
  await command('close'); await reminder(); await shot('close-submitting'); await cancel();
  assert.equal(state().readHeld, true);
  const preventedBeforeCommit = state().prevented;
  await command('close'); await reminder(); await client.evaluate('cases.uiClick("安全收尾后退出")');
  await delay(250);
  assert.equal(state().prevented, preventedBeforeCommit, '不能在读回校验前尝试真正退出');
  assert.equal(state().readHeld, true);
  await command('release-read');
  await until(() => state().prevented > preventedBeforeCommit && !state().exitState?.busy, '副本完成校验后才退出，再被 beforeunload 取消');
  await client.evaluate('cases.uiUntil(() => document.querySelector("[aria-label=\\"独立目录备份\\"]").textContent.includes("已验证 1 份新副本"), "提交成功")');
  const catalogFiles = readdirSync(directory, { recursive: true });
  const indexPath = catalogFiles.find(name => name.endsWith(`${path.sep}index.json`));
  assert.ok(indexPath, '实际磁盘账本应存在');
  const catalog = JSON.parse(readFileSync(path.join(directory, indexPath), 'utf8'));
  const project = catalog.entries.filter(entry => entry.projectId === 'backup-ui-project');
  assert.equal(project.length, 2, '安全收尾后登记第二代系统副本');
  for (const entry of catalog.entries) {
    const zip = readFileSync(path.join(path.dirname(path.join(directory, indexPath)), entry.fileName));
    assert.equal(zip.length, entry.bytes);
    assert.equal(await client.evaluate(`cases.uiValidateCloseBackup(${JSON.stringify(zip.toString('base64'))})`), entry.checksum, '实际磁盘副本通过完整校验且与账本一致');
  }
  pass('手动副本提交中取消关闭不丢任务；确认退出等待真实磁盘读回及账本登记，原有效副本保留');
  await client.evaluate('window.removeEventListener("beforeunload", window.__cancelClose)');
  await client.evaluate('cases.uiChangeForClose()');
  await until(() => !state().exitState?.busy && !state().exitState?.dirty, '手动模式不阻止关闭');
  const hashes = () => readdirSync(directory, { recursive: true }).filter(name => name.endsWith('.zip')).map(name => [name, createHash('sha256').update(readFileSync(path.join(directory, name))).digest('hex')]);
  const before = hashes();
  await command('close');
  await Promise.race([exited, delay(10000).then(() => { throw new Error('手动模式真实退出超时'); })]);
  assert.deepEqual(hashes(), before, '手动模式真实关窗不能自动补备份');
  pass('手动模式源保存后真实关闭进程，不提示补备份、不生成或改写副本');
  writeFileSync(path.join(output, 'desktop-close-report.json'), JSON.stringify({ state: state(), generations: project.length, entries: catalog.entries.length, unchangedOnManualClose: true }, null, 2));
}

async function runBackupUi(client, platform, child, directory, pass, shot) {
  const pickDirectory = async () => {
    await client.send('Page.bringToFront');
    await client.evaluate('[...document.querySelectorAll("button")].find(el => el.textContent.trim() === "选择备份目录").scrollIntoView({ block: "center", behavior: "instant" })');
    await delay(200);
    await client.evaluate('(() => { const el = [...document.querySelectorAll("button")].find(el => el.textContent.trim() === "选择备份目录"); const r = el.getBoundingClientRect(); if (!el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))) throw Error("目录按钮被遮挡"); })()');
    const result = await client.send('Runtime.evaluate', { expression: 'cases.uiClick("选择备份目录")', userGesture: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  };
  await client.evaluate('cases.uiUntil(() => document.querySelector("#project-list-title"), "初始工作台")');
  await client.evaluate('cases.uiSeed()');
  await client.send('Page.reload', { ignoreCache: true });
  await delay(800);
  await client.evaluate('cases.uiSettings()');
  await client.evaluate('cases.uiMode("manual")');
  pass('实际备份设置默认手动');
  if (platform === 'web') {
    await client.send('Page.bringToFront');
    await client.evaluate('(() => { const original = window.showDirectoryPicker.bind(window); window.showDirectoryPicker = async (...args) => { window.pickerDiagnostic = { started: Date.now(), activation: navigator.userActivation.isActive }; try { const handle = await original(...args); window.pickerDiagnostic.result = handle.name; return handle; } catch (e) { window.pickerDiagnostic.error = e.name + ": " + e.message; window.pickerDiagnostic.ended = Date.now(); throw e; } }; })()');
  }
  const selection = platform === 'web' ? nativeDirectory(child.pid, directory) : null;
  void selection?.catch(() => {});
  await pickDirectory();
  if (selection) await selection;
  await client.evaluate('cases.uiUntil(() => /证据采集备份-/.test(document.querySelector("[aria-label=\\"独立目录备份\\"]").textContent), "原生磁盘目录保存")');
  pass('实际目录授权与句柄配置保存');
  if (platform === 'web') {
    const canceledSelection = nativeDirectory(child.pid, directory, true);
    void canceledSelection.catch(() => {});
    await pickDirectory();
    await canceledSelection;
    await client.evaluate('cases.uiUntil(() => ![...document.querySelectorAll("button")].find(el => el.textContent.trim() === "选择备份目录").disabled, "目录取消安全收尾")');
    await client.evaluate('cases.uiMode("manual")');
    pass('取消真实目录框不打开自动模式');
  }
  pass(await client.evaluate('cases.uiBackup()'));
  const files = readdirSync(directory, { recursive: true }).filter(name => name.endsWith('.zip'));
  if (files.length !== 2 || files.some(name => name.includes('archived'))) throw new Error(`实际备份落盘文件：${files}`);
  pass('磁盘实际存在系统及库级两份 ZIP，归档跳过');
  for (const width of [1440, 768, 375]) {
    await client.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await client.evaluate('document.querySelector("[aria-label=\\"独立目录备份\\"]").scrollIntoView({ block: "start" })');
    await delay(200); await shot(`backup-${width}`);
    if (!await client.evaluate('document.documentElement.scrollWidth <= innerWidth')) throw new Error(`横向溢出：${width}`);
  }
  await client.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await client.evaluate('document.querySelector("[aria-label=\\"自动备份\\"]").focus()');
  await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await client.evaluate('cases.uiMode("auto")');
  await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await client.evaluate('document.activeElement.textContent.trim()'), '选择备份目录');
  pass('真实 Space 切换开关、Tab 到达目录按钮');
  await client.evaluate('cases.uiUntil(() => document.querySelector("[aria-label=\\"独立目录备份\\"]").textContent.includes("已核对当前未归档系统与库级元数据") && !document.querySelector("[aria-label=\\"自动备份\\"]").disabled, "模式切换后的变更核对")');
  await client.send('Page.reload', { ignoreCache: true }); await delay(800);
  await client.evaluate('cases.uiSettings()'); await client.evaluate('cases.uiMode("auto")');
  pass('自动开关跨页面重载保持');
  pass(await client.evaluate('cases.uiBackup()'));
  assert.deepEqual(readdirSync(directory, { recursive: true }).filter(name => name.endsWith('.zip')).sort(), [...files].sort());
  pass('重载后复用已授权目录，未变更内容不新增 ZIP');
  await client.evaluate('document.querySelector("[aria-label=\\"自动备份\\"]").click()');
  await client.evaluate('cases.uiMode("manual")');
  await shot('backup-manual');
  await client.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await client.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await client.evaluate('cases.uiUntil(() => !document.querySelector("[aria-label=\\"独立目录备份\\"]"), "Escape 关闭设置")');
  await client.evaluate('cases.uiSettings()');
  await client.evaluate('cases.uiMode("manual")');
  pass('Escape 关闭后重开设置，手动模式与目录仍保持');
  return files.map(name => path.join(directory, name));
}

let failed = false;
const platforms = process.argv.includes('--web-only') ? ['web'] : process.argv.includes('--desktop-only') ? ['desktop'] : ['web', 'desktop'];
try {
  for (const platform of platforms) {
    const profile = mkdtempSync(path.join(backupUi ? output : tmpdir(), 'picture-ocr-archive-ui-'));
    // 外部目录授权不使用 Chrome 限制的 Local AppData；归档用例保留原有同盘提示夹具。
    const archiveDir = mkdtempSync(path.join(backupUi ? output : tmpdir(), 'picture-ocr-archive-out-'));
    const reservation = createServer();
    await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
    const port = reservation.address().port;
    await new Promise((resolve) => reservation.close(resolve));
    const env = { ...process.env, ARCHIVE_UI_PROFILE: profile, ARCHIVE_UI_DIR: archiveDir, BACKUP_UI: backupUi ? '1' : '0' };
    delete env.ELECTRON_RUN_AS_NODE;
    const launch = () => platform === 'web'
      ? spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', [...(backupUi ? [] : ['--headless=new']), '--no-first-run', '--disable-gpu', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, ...(backupUi ? ['--enable-logging', `--log-file=${path.join(profile, 'chrome-debug.log')}`] : []), `http://127.0.0.1:${server.address().port}/`], { stdio: 'ignore' })
      : spawn(require('electron'), ['scripts/archive-ui-electron.cjs', `--remote-debugging-port=${port}`], { env, stdio: 'ignore' });
    let child = launch();
    let exited = new Promise((resolve) => child.once('exit', resolve));
    const killer = setTimeout(() => child.kill(), 180000);
    let client;
    const observedErrors = [];
    const collectBrowserErrors = () => { if (client) observedErrors.push(...client.browserErrors.splice(0)); };
    const pass = (name) => console.log(`${platform} PASS ${name}`);
    const shot = async (name) => {
      const image = await client.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path.join(output, `${platform}-${name}.png`), Buffer.from(image.data, 'base64'));
    };
    // 等到应用文档真正提交并加载完：导航途中执行的表达式会落进随后被替换的上下文，负载高时表现为 cases 未定义。
    const waitForDocument = async (label) => {
      for (let n = 0; n < 300; n++) {
        const ready = await client.evaluate('!window.__archiveUiOldDocument && /^(http|file):/.test(location.href) && document.readyState === "complete" && typeof cases !== "undefined"').catch(() => false);
        if (ready) return;
        await delay(100);
      }
      throw new Error(`等待页面加载超时：${label}`);
    };
    const reload = async () => {
      await client.evaluate('window.__archiveUiOldDocument = true');
      await client.send('Page.reload', { ignoreCache: true });
      await waitForDocument('重新加载');
      await client.evaluate('cases.until(() => document.querySelector("[aria-busy=\\"false\\"]"), "列表加载")');
      if (platform === 'web') await client.evaluate('cases.installWebPicker()');
    };
    try {
      // CDP 过早启用 Runtime 会抢先创建 Electron sandbox 的执行上下文；等正式页面完成加载再观察。
      if (platform === 'desktop') {
        for (let n = 0; n < 300 && !existsSync(path.join(profile, 'ui-loaded')); n++) await delay(100);
        assert.ok(existsSync(path.join(profile, 'ui-loaded')), '正式 Electron 页面应完成加载');
      }
      client = await connect(port, platform === 'web');
      await client.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      await client.send('Page.enable');
      await client.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      // 先登记新文档注入，首个文档若在此后才提交也能拿到 cases；已提交的当前文档再补一次。
      await client.send('Page.addScriptToEvaluateOnNewDocument', { source: bundle });
      await client.evaluate(`if (typeof cases === "undefined") {\n${bundle}\n}`).catch(() => undefined);
      await waitForDocument('首次打开');
      if (backupUi) {
        const backups = await runBackupUi(client, platform, child, archiveDir, pass, shot);
        if (platform === 'desktop') await runBackupCloseUi(client, profile, archiveDir, exited, pass, shot);
        if (platform === 'web') {
          const hashes = () => backups.map(file => [path.basename(file), createHash('sha256').update(readFileSync(file)).digest('hex')]);
          const savedHashes = hashes();
          await client.evaluate('cases.uiPreparePhysicalCorruption()');
          await client.send('Browser.close').catch(() => undefined);
          await exited; collectBrowserErrors(); client.close();
          const indexed = path.join(profile, 'Default', 'IndexedDB');
          const dbDir = path.join(indexed, readdirSync(indexed).find(name => name.endsWith('.indexeddb.leveldb')));
          const { manifestState, checkIndexedDBIntegrity } = require('../electron/storageIntegrity.cjs');
          const live = manifestState(path.join(dbDir, readFileSync(path.join(dbDir, 'CURRENT'), 'utf8').trim()));
          const number = [...live.tables.values()][0]?.number;
          assert.ok(number, '必须选取 MANIFEST 当前引用的 SST');
          const stem = String(number).padStart(6, '0');
          const table = path.join(dbDir, existsSync(path.join(dbDir, stem + '.ldb')) ? stem + '.ldb' : stem + '.sst');
          const data = readFileSync(table); data[64] ^= 0x40; writeFileSync(table, data);
          assert.equal(checkIndexedDBIntegrity(path.join(profile, 'Default')).status, 'blocked');
          pass('正常退出后翻转在用 SST 单字节，独立目录 ZIP 哈希不变');
          assert.deepEqual(hashes(), savedHashes);
          child = launch(); exited = new Promise(resolve => child.once('exit', resolve));
          client = await connect(port);
          await client.send('Page.enable');
          await client.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
          await client.send('Page.addScriptToEvaluateOnNewDocument', { source: bundle });
          await client.evaluate(`if (typeof cases === "undefined") {\n${bundle}\n}`).catch(() => undefined);
          await waitForDocument('物理损坏后重启');
          await client.evaluate('cases.uiUntil(() => document.body.innerText.includes("存储保护与备份恢复"), "损坏后保护入口")');
          assert.equal(await client.evaluate('!!document.querySelector("#project-list-title")'), false, '不得先展示空工作台');
          pass('真实 Chrome 重启后由历史检查进入恢复入口，不展示空工作台');
          await shot('corruption-protected');
          const document = await client.send('DOM.getDocument');
          const input = await client.send('DOM.querySelector', { nodeId: document.root.nodeId, selector: 'input[aria-label="备份 ZIP 文件"]' });
          await client.send('DOM.setFileInputFiles', { nodeId: input.nodeId, files: backups });
          await client.evaluate('cases.uiRestorePreview()');
          for (const width of [1440, 768, 375]) {
            await client.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
            await shot(`restore-confirm-${width}`);
            assert.ok(await client.evaluate('document.documentElement.scrollWidth <= innerWidth'), `恢复页面横向溢出：${width}`);
          }
          pass(await client.evaluate('cases.uiRestoreConfirm()'));
          await shot('restored');
          await client.evaluate('cases.uiClick("完成并刷新")');
          await client.evaluate('cases.uiUntil(() => document.querySelector("#project-list-title"), "恢复后正常工作台")');
          pass(await client.evaluate('cases.uiVerifyRestored()'));
          await client.send('Browser.close').catch(() => undefined); await exited; collectBrowserErrors(); client.close();
          child = launch(); exited = new Promise(resolve => child.once('exit', resolve));
          client = await connect(port); await client.send('Page.enable');
          await client.send('Page.addScriptToEvaluateOnNewDocument', { source: bundle });
          await client.evaluate(`if (typeof cases === "undefined") {\n${bundle}\n}`).catch(() => undefined);
          await waitForDocument('恢复后再次重启');
          await client.evaluate('cases.uiUntil(() => document.querySelector("#project-list-title"), "重新打开工作台")');
          pass(await client.evaluate('cases.uiVerifyRestored()'));
          assert.deepEqual(hashes(), savedHashes, '恢复和重启不得修改独立备份');
          await shot('reopened');
          pass('磁盘副本→真实恢复预览/确认→刷新→关闭 Chrome 重启，原 ID/组/预设/照片字节一致');
        }
        continue;
      }
      await client.evaluate('cases.until(() => document.querySelector("#project-list-title"), "初始页面")');
      await client.evaluate('cases.seed()');
      await reload();
      await client.evaluate('cases.until(() => document.querySelector("[data-storage-reminder]"), "存储提醒条")');
      await shot('reminder');
      pass(await client.evaluate(`cases.reminder('${platform}')`));
      if (platform === 'desktop') {
        await reload();
        pass(await client.evaluate('cases.afterSnoozeReload()'));
        await reload();
      } else {
        if (!diskHeaders.length || diskHeaders.some((h) => h !== '1')) throw new Error(`磁盘剩余请求未带控制标识：${diskHeaders}`);
        pass('Web 磁盘剩余请求带控制标识');
      }
      pass(await client.evaluate('cases.openFromBanner()'));
      await shot('dialog-1440');
      await client.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 800, deviceScaleFactor: 1, mobile: false });
      await delay(200);
      await shot('dialog-375');
      await client.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
      pass(await client.evaluate(`cases.runArchive('${platform}')`));
      await shot('done');
      if (platform === 'desktop') {
        const files = readdirSync(archiveDir).filter((name) => name.endsWith('.zip'));
        if (files.length !== 2 || !files.every((name) => /^归档_归档测试单位_.+_\d{8}-\d{4}\.zip$/.test(name))) throw new Error(`桌面归档目录文件：${files}`);
        pass(`桌面归档文件落盘：${files.join('、')}`);
      }
      pass(await client.evaluate('cases.listAfterArchive()'));
      await shot('list-archived');
      pass(await client.evaluate('cases.bypassByUrl()'));
      let fileArg = 'null';
      if (platform === 'desktop') {
        const info = await client.evaluate('(async () => { const r = indexedDB.open("evidence-collector-db"); await new Promise(res => r.onsuccess = res); const c = r.result; const g = c.transaction("projects").objectStore("projects").get("old1"); await new Promise(res => g.onsuccess = res); c.close(); return g.result.archive.fileName; })()');
        fileArg = JSON.stringify(readFileSync(path.join(archiveDir, info)).toString('base64'));
      }
      pass(await client.evaluate(`cases.restore(${fileArg})`));
      pass(await client.evaluate(`cases.settings('${platform}')`));
      await client.evaluate('document.querySelector("[data-archive-section]")?.scrollIntoView({ block: "start" })');
      await delay(400);
      await shot('settings-archive');
      pass(await client.evaluate('cases.settingsOpenArchive()'));
      pass(await client.evaluate('cases.closeArchive()'));
      if (platform === 'web') pass(await client.evaluate('cases.unsupportedWeb()'));
    } catch (error) {
      failed = true;
      console.error(`${platform} FAIL ${error.stack}`);
      if (backupUi && existsSync(path.join(profile, 'chrome-debug.log'))) writeFileSync(path.join(output, `${platform}-chrome-debug.log`), readFileSync(path.join(profile, 'chrome-debug.log')));
      if (client) {
        console.error(await client.evaluate('({ step: window.archiveUiStep, picker: window.pickerDiagnostic, text: document.body.innerText.slice(-1500) })').catch(() => '无法读取页面'));
        await shot('failure').catch(() => undefined);
      }
    } finally {
      clearTimeout(killer);
      collectBrowserErrors();
      writeFileSync(path.join(output, `${platform}-browser-errors.json`), JSON.stringify(observedErrors, null, 2));
      // 静态预览没有本机宿主，正式页面会探测这两个可选接口并正常回退。
      const unexpectedErrors = observedErrors.filter(error => !(platform === 'web' && error.type === 'http' && error.status === 404
        && ['/api/control/updates/state', '/api/control/status'].includes(new URL(error.url).pathname)));
      if (unexpectedErrors.length) { failed = true; console.error(`${platform} FAIL 浏览器错误或失败请求：${JSON.stringify(unexpectedErrors)}`); }
      else pass(`控制台无错误、无异常失败请求（静态宿主探测 404：${observedErrors.length}）`);
      client?.close();
      if (backupUi && platform === 'web') {
        await new Promise(resolve => execFile('powershell.exe', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'chrome.exe' -and $_.CommandLine -like '*${profile.replaceAll("'", "''")}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], () => resolve()));
      }
      child.kill();
      await exited;
      rmSync(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      rmSync(archiveDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  }
} finally {
  server.closeAllConnections();
  server.close();
}
if (failed) process.exitCode = 1;
