# Windows 便携客户端与本地 Web 更新契约

## 1. 范围与触发

修改 `electron/updater.cjs`、`updateInstaller.cjs`、两个更新 PowerShell 脚本、main/preload 更新 IPC、首页更新 hook/dialog 或 Release 清单时适用。桌面端支持 Windows x64 正式 portable；本地 Web 支持源码与发行 ZIP 的 `.bat` 入口；不改变数据库、图片和数据目录协议，不增加运行时依赖。

## 2. 接口

- `window.evidenceUpdater`：`getState/check/download(): Promise<DesktopUpdateState>`，`cancel/install(): Promise<void>`，`lastResult(): Promise<{message,time,logPath} | null>`。
- `onState(listener)`、`onReadinessRequest(() => boolean)` 均返回注销函数；类型在 `src/vite-env.d.ts`。
- 对应 IPC 为 `updates:get-state/check/download/cancel/install/last-result/state/probe/probe-result`。渲染端操作不接收 URL、EXE 路径或版本参数。
- `createUpdater({version,directory,transport,supported,onState})` 位于 `electron/updater.cjs`；测试注入传输，生产使用 `createElectronTransport(net)`，不增加测试源环境变量。
- `prepareInstaller({target,downloaded,manifest,directory,parentPid?})` 返回 `commit()` 与 `cancel()`；后者写取消标记并删除本次暂存文件。
- `node scripts/generate-update-manifest.cjs vX.Y.Z` 从实际 `desktop-dist/picture_ocr-X.Y.Z.exe` 生成 `picture-ocr-update.json`。

## 3. 请求、状态与环境契约

### 来源和清单

固定 `galact-byte/picture_ocr`，查询 `https://api.github.com/repos/galact-byte/picture_ocr/releases/latest`，再按该标签构造清单/EXE 下载 URL，不使用返回的任意资产 URL。版本必须是三个安全整数数字段，无前导零；只升级，不降级。

清单字段为 `schemaVersion:1, version, platform:'win32', arch:'x64', file, size, sha256`。文件名必须等于 `picture_ocr-${version}.exe`；版本、文件名和大小与唯一正式资产一致，SHA-256 是 64 位十六进制。EXE 最大 1GiB，清单最大 64KiB，发布元数据最大 2MiB；写完下载文件后校验长度、SHA-256 和 MZ 文件头。

Electron net 使用系统代理，不发送认证令牌或会话 cookies。只允许 HTTPS、443 默认端口、无 userinfo，以及 `api.github.com/github.com/release-assets.githubusercontent.com/objects.githubusercontent.com`；每次 `followRedirect()` 前重新校验，最多五跳。检查预算 30 秒，下载预算 10 分钟。

### 状态和生命周期

状态：`idle/unsupported/checking/current/available/downloading/ready/installing/error`；必有 `currentVersion/message`，可带 `version/size/transferred`，不暴露内部路径。检查与下载共用单实例操作；重复请求复用进行中的工作。下载取消/失败删除本次 `.part`，不自动安装；关闭对话框不取消下载。

启动只检查一次；下载、安装均需用户主动操作。本地 Web 使用相同更新界面，静态托管仅检查和应用已部署的页面资源。首页只在存储设置前追加已有 `ghostButton`，不改既有 JSX 控件样式、全局 CSS 或共享常量；对话框复用 `dialogStyles`，处理键盘焦点、Escape 和订阅清理。

### 安装和退出

- 生产安装要求 `win32/x64/app.isPackaged`，目标为绝对路径 `PORTABLE_EXECUTABLE_FILE`，不能等于临时解包的 `process.execPath`。
- main 校验主窗口可信来源和顶层 frame，用一次性 nonce 即时询问首页就绪状态；卸载/导航/其他弹窗/进行中任务不可安装。不能只信任旧按钮禁用状态。
- 每轮门禁检查 `pendingWriteCount===0`、`pendingImageSaves.size===0`、无活动或正在启动的 LAN 会话、无普通关窗等待；复用既有照片写入保护，不提供强制退出更新。
- 首次 await 前设置安装锁；准备期间禁用首页操作，主进程阻止新 LAN、数据目录修改和并发重启。准备后、提交后均再次询问就绪，再调用正常 `mainWindow.close()`，不用 `app.exit()` 绕过保护。
- 关窗被取消、助手失败或写入状态变化时，撤销助手授权并恢复安装锁；重试仍可进入 ready。
- 先在目标 EXE 同目录以唯一名字复制、校验暂存文件，提前发现权限/空间问题。固定助手和 JSON 参数复制到独立运行目录；不将路径拼为 PowerShell 源码。
- Windows PowerShell 5.1 需要 `update-launcher.ps1` 通过 `Start-Process -WindowStyle Hidden` 创建独立控制台。直接从 Electron `spawn(...,{detached:true,windowsHide:true})` 拉起助手，在真实 portable 中可能于就绪前退出；独立助手通过不能代替打包链路验证。
- 子进程移除 `PORTABLE_EXECUTABLE_*` 和 `ELECTRON_RUN_AS_NODE`，避免新版继承旧解包路径/Node 模式。JSON 用 UTF-8，PS 用 `Get-Content -Encoding UTF8`；当前 PS 脚本代码使用 ASCII，兼容 5.1 的脚本编码读取。
- 助手等待父进程最多 60 秒，再核对 commit/cancel；文件锁等待最多 15 秒，不强杀进程。旧 EXE 改名为唯一 `.previous-*.exe`，新 EXE 保持原路径/文件名启动。
- 明确启动失败回退旧 EXE。启动后观察两秒不等于完整业务健康检查，不能承诺识别所有崩溃或业务故障。结果在 `%APPDATA%/picture-ocr-updates/last-result.json`，启动诊断在运行子目录 `helper.log`。

### 本地 Web 宿主

- `start-server.ps1` 加载 `scripts/WebUpdate.cs`，只开放回环同源控制接口；`src/utils/webUpdater.ts` 不接收或传入下载地址、文件路径。发行 ZIP 不需要 Node.js。
- `scripts/generate-web-update-manifest.cjs` 为最终 ZIP 生成 `picture-ocr-web-update.json`。宿主检查正式来源、版本、大小与 SHA-256，按白名单解包，替换前用同一文件句柄再次校验。只替换 `dist`、启动器、宿主与更新组件，保留源码构建指纹和旧程序备份。
- 所有登记的页面必须明确就绪，不能把失联超时当作允许安装。待保存写入、其他页面进行中操作及活动手机采集均阻止替换。服务必须在原端口就绪；启动失败回退后仍可重试。
- 构建后依次执行 `npm run verify:web-updates`、`node scripts/verify-web-launcher.mjs`、`npm run verify:web-lan-server`、`npm run verify:pwa-build`。再用 `node scripts/verify-web-updates-browser.mjs` 及 `--zip` 分别检验源码与发行启动链路；隔离网络成功不是 GitHub 线上下载证据。

## 4. 校验与错误矩阵

| 条件 | 必须行为 |
| --- | --- |
| 同版、旧版、草稿、预发布 | 不下载、不降级 |
| 403/404/429/网络错误/超时 | `error` 并允许重试，不伪装最新版 |
| 非法清单、缺资产、大小或摘要不符 | 停止；旧程序不变；下载半成品删除 |
| 未知域名、HTTP、额外端口、凭证、跳数过多 | 跟随前拒绝，不执行外部文件 |
| 重复检查/下载/安装 | 单实例，不生成并行安装助手 |
| 写入未完成、非首页、活动 LAN、其他任务 | 不退出、不提交替换 |
| 无写权限或空间不足 | 准备失败，当前客户端继续运行 |
| 父进程未退/取消关窗 | 不替换；仍运行时恢复安装门禁 |
| EXE 被独占锁定 | 有限等待；超时保持原 EXE |
| 新 EXE 明确启动失败 | 回退旧版并记录结果；回退失败单独提示 |

## 5. 正常、边界与错误案例

- 正常：检查新版 → 用户下载 → 字节/摘要校验 → 稍后或确认安装 → 三轮即时门禁 → 正常退出 → 原位替换重启 → 原库和图片可见。
- 边界：助手就绪后发生写入，或 `beforeunload` 取消关窗；本次不得替换，门禁恢复后可再装。
- 错误：正式 GitHub 不可达时保留当前程序，不切换镜像，不把受控网络夹具称为线上下载成功。

## 6. 必须验证

- `npm run verify:updates`：版本/清单/固定源、下载校验与取消、重复请求、门禁；Electron 传输逐跳白名单/五跳限制/HTTP 错误/取消；Windows 上真实执行 PowerShell 特殊字符路径、文件锁、父进程未退、未授权退出、校验失败和启动回退。跳过 Windows 用例不构成通过证据。
- `npm run build` 后 `npm run verify:updates-ui`：实际生产页面、可见 Chrome，静态 Web 部署检查、两种首页视图与 375/768/1024/1280/1440px、原按钮样式/尺寸/顺序、桌面宽度 Header 高度、进度/取消/失败/重复操作、安装锁恢复、真实 Escape/Tab、焦点和资源错误；桥夹具只替换服务，不能注入原型 UI。截图交付前实际查看。
- `npm run verify:updates-portable`：隔离打包两个不同版本真实 EXE，经正式 main/preload 更新，核对写入拦截、取消关窗恢复、原路径启动、旧版字节、自选目录指针、项目/图片逐值一致及实际图片显示。测试传输不等于正式 Release。
- main/首页接线变更后跑 `node scripts/verify-data-location-electron.mjs`、目录和 pending-writes 检查、`node scripts/verify-project-list-ui.mjs`、LAN 双端正常及 `--lifecycle` 回归、相关归档/图片/PWA 检查和 `git diff --check`。
- 发布前核对工作流同时上传 EXE、Web ZIP 及两份各自的更新清单，标签和 package 版本一致，保留人工发布说明。无更新器旧版需要手动升级一次。

## 7. 反例与正确做法

错误：只跑助手脚本，通过后宣称 portable 更新成功；或者安装时直接 `app.exit()`。

正确：真实打包客户端通过正式桥触发助手，验证就绪标记、旧进程正常退出、实际替换和新版读库；写入或取消关窗时保持旧程序并恢复门禁。

错误：为测试在发布程序中加入 `UPDATE_URL` 或允许渲染端提交 EXE 路径。

正确：生产源固定；单元测试和隔离打包宿主注入传输，生产入口不提供测试配置。SHA-256 是完整性校验，不是代码签名。
