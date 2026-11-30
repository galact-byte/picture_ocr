# 执行计划：Web 与桌面客户端自动更新

## 当前交付与双端补充计划

目标版本为 `v0.13.2`，以仍有效的 `v0.13.1` 为基线。下方既有勾选项与日志只记录已完成的桌面阶段，不表示双端功能已实现或已通过回归。

1. [x] 复核用户实际 .bat 入口、源码与发行 ZIP 两种模式、现有 Web 控制接口和共享更新 UI；恢复原任务并补齐双端 PRD、设计与执行计划，不创建平行实现。
2. [x] 按用户授权删除 `v0.14.0` Release 及远端、本地标签；发布 run 已完成，无运行中的构建需要取消。远端 Release 404 与空标签引用已实际回读，源码提交保留。
3. [x] RED：先为 Web 资产/版本校验、源码指纹防回退、控制接口权限、多页面就绪、下载/取消及 ZIP 安全/替换回滚编写可重复测试，确认因目标行为缺失而失败。
4. [x] 实现本地 Web 异步更新宿主与受限助手，不新增运行时依赖；复用正式 loopback 请求保护、活动采集和写入门禁；在 Windows PowerShell 5.1 上实际验证失败分支。
5. [x] 接入共享更新桥，保留已确认界面；实现普通静态托管页面的资源/Service Worker 更新语义，不以新标签下载或改用 EXE 代替本地 Web 更新。
6. [x] 生成 Web 构建版本与 ZIP 清单，补全发行包文件及 CI 上传；同步根包、锁文件与面向用户的说明到 `0.13.2`。
7. [x] 可见浏览器验证 Web/桌面、两种首页及多档宽度；检查下载/取消/失败重试/安装锁/键盘焦点与控制台错误，提供实际页面截图，不改既有布局。
8. [x] 在隔离源码目录与免 Node.js 的发行目录真实运行 .bat，完成下载→校验→安装→同源同端口恢复，逐值/逐字节比对原项目与图片，并再次启动确保没有重建回旧版；同时保留真实 portable 更新回归。
9. [x] 完成双端、目录、保存保护、LAN、数据包、拖拽、类型检查、生产构建及实际 EXE/ZIP/清单检查；更新规范、CHANGES 与发布说明，核对暂存区后提交。`v0.13.2` 通过标签触发 CI，本地验证不代表线上资产已生成。

### 双端实测结果

- `verify-web-updates-browser.mjs` 及 `--zip` 经原 BAT、Windows 5.1 宿主与真实浏览器完成替换、同端口重启及二次启动。其他标签页待写入、活动采集、错误摘要均被拦截；新宿主首次启动失败时旧版恢复后重试成功。项目逐值相等，图片字节相等且可解码。最新结果位于 `.trellis/.runtime/web-update-browser/latest{,-zip}.json`。
- `verify:updates-portable` 使用真实便携 EXE 验证原位重启、写入拦截、自选目录及图片。两端传输均为隔离数据，非 GitHub 线上升级。`verify:updates` 20/20、`verify:data-location` 70/70，类型检查、生产构建、启动器 40 个用例、PWA、双端 LAN 与首页 UI 回归通过。
- 本地 `v0.13.2` EXE 和 Web ZIP 均已生成；逐一核对对应清单中的版本、大小与 SHA-256，Web ZIP 全包 CRC 通过。发布工作流从 CI 的最终字节重新生成清单。

## 既有桌面阶段顺序与验证

1. [x] 核对现有 portable、发布源、写入保护、首页按钮与数据目录生命周期；按用户授权更新 PRD，完成技术设计。正式代码开始前重新读取本任务和 JSONL 中规范。用户已明确要求「继续弄，弄好后给截图」，无需新增按钮审批。
2. [x] RED：先给更新清单/版本校验、下载校验/取消、重复操作、安装就绪/未完成写入门禁编写行为测试。运行并确认因目标能力缺失而失败，不以语法错误充当 RED。
3. [x] GREEN：实现主进程更新器和有类型 preload 桥；实现 PowerShell 助手，独立执行验证成功替换、文件被占用、父进程未退、启动失败及特殊字符路径。生产来源固定，不增加第三方服务或依赖。
4. [x] 新增首页入口和应用内弹窗。复用 `ghostButton` 与既有弹窗样式，不改既有类、顺序或共享 CSS。编写浏览器交互验证，覆盖无桥 Web、最新版本、发现新版、进度、失败重试、重复点击、就绪、忙碌阻止安装、关闭与重新打开、订阅清理、键盘关闭和焦点恢复。
5. [x] 连接 release manifest 生成与上传，校验清单来自实际 EXE、与同步版本一致、缺文件或版本不符时失败。保留 Web ZIP 和现有发布说明流程。
6. [x] 在可见真实 Chrome 中检查 1024/1280/1440 宽度的两种首页视图，保存入口与更新弹窗截图；对比生产基线原控件样式、相对顺序与外框高度，不以 DOM 注入原型当正式实现截图。
7. [x] 跑目录、写入、LAN 宿主及原相关功能回归，类型检查与生产构建；修复后重跑。最后构建真实 portable，在隔离配置中执行下载→安装→重启→原项目与图片读回，记录真实覆盖和未覆盖范围。
8. [x] 按 Trellis 完成实现阶段全范围自检（无独立检查子代理证据）；补充更新/发布契约到规范，更新 `docs/releasing.md`、用户说明与 `CHANGES.md`。向用户交付截图和验证结果，区分本地测试与线上验证。
9. [x] 桌面阶段曾同步版本至 `0.14.0` 并完成回归、打包、提交和发布；该 Release 和标签现已按用户要求撤回。源码提交保留，版本和发布说明将在双端补齐后改为 `0.13.2`，不重复使用已撤回标签。

## 命令与证据

双端补充需增加 Web 更新行为、真实助手与真实 .bat 升级运行器，并回归现有 `npm run verify:web-lan-server`、`node scripts/verify-web-lan-connections.mjs` 和 `npm run verify:pwa-build`。测试命令以实际落地为准，不能以源码断言替代真实替换、服务恢复与数据读回。

既有命令：

```text
npx tsc -b
npm run build
npm run verify:pending-writes
npm run verify:data-location
node scripts/verify-data-location-electron.mjs
npm run verify:lan-server
npm run verify:lan-image-sink
npm run verify:archive-model
npm run verify:archive-format
npm run verify:archive-files
npm run verify:archive-flow
npm run verify:app-icons
npm run verify:pwa-build
npm run desktop:pack
git diff --check
```

新增命令依实际落地写入 `package.json`，建议 `verify:updates`（纯逻辑及真实 Windows 助手）、`verify:updates-ui`（正式构建浏览器交互）、`verify:updates-portable`（真实便携更新与数据保留）。耗时较长的验证写日志并追踪退出码；命令超时或只看到启动日志不算通过，先定位卡点，不能单纯延长超时掩盖失败。

## 实现阶段验证结果

- RED：`.trellis/.runtime/update-red.log` 和 `manifest-red.log` 记录缺少目标能力的失败；取消关窗后的门禁回归先在 `update-portable-close-red.log` 复现，再修复重跑。
- GREEN：`update-final-unit.log` 为 20/20、零跳过，包含真实 Windows PowerShell 5.1 助手；`update-final-build.log` 为类型检查与生产构建通过，保留既有大 chunk 警告。
- `update-portable-final.log`：隔离真实 portable `0.13.1 → 0.13.2`，正式 main/preload 下载、校验、写入门禁、取消关窗恢复、替换与原位重启通过；原数据指针、项目、图片与旧 EXE 备份逐值/逐字节核对。该次运行目录为 `.trellis/.runtime/update-portable/run-tgfpjE/`，使用隔离传输，不代表正式 Release 下载验证。
- `update-ui-final.log`：正式构建可见 Chrome、两种首页视图、375/768/1024/1280/1440px、Web 无入口、按钮基线、状态/取消/重试/防重入/锁恢复及真实 Escape/Tab 通过。入口、下载与就绪截图在 `.trellis/.runtime/update-ui/`，已实际查看。
- `update-location-final.log`：真实 Electron 目录重连五组通过。`update-location-baseline.log` 在未改动 HEAD 同样复现打开系统自动保存推进 `updatedAt`；验证脚本改为内容逐值一致、时间不倒退，未改生产存储行为。
- `update-backend-final.log`、`update-model-final.log`、`update-pwa-final.log`：目录、写入、LAN 宿主/恢复/时限、图片、归档、数据包、列表派生、图标和 PWA 检查通过。
- `update-list-ui-final.log`：双端列表、批量备份与导入、375/768/1440px、真实键盘下载及图片核对通过。`update-lan-ui-final.log` 和 `update-lan-lifecycle-final.log`：双端真实服务上传及冻结/恢复、失败/迟到确认、相机回退模拟通过。
- `update-native-net.log`：正式 Electron net 对 GitHub 实际返回 HTTP 403，更新器如实报错。正式资产线上升级、真实手机 OS 锁屏/回收及企业安全软件环境未验证。
- 发布、用户与维护规范已同步；不修改版本号、不提交、不推送、不发布，也不归档任务。

## 主会话收尾复核

- 本轮由主会话读取实际源码和差异，沿固定源→清单→下载→安装门禁→助手→原位重启核对边界；无独立检查子代理证据。
- 重新运行 `npm run verify:updates`，20/20、零跳过；`npm run build`（含严格类型检查）通过。日志为 `.trellis/.runtime/update-maincheck-unit.log`、`update-maincheck-build.log`，仅保留既有大 chunk 警告。
- 浏览器首次复核捕获断点中间态：固定 100ms 等待会在原搜索框 `transition-all` 的 `flex-basis` 过渡结束前测量，导致 1024px 页头基线误报。独立诊断保留 `.trellis/.runtime/update-main-diagnose.log`；仅修改验证脚本，等待字体、渲染帧和真实动画完成，不改生产布局、不放宽断言。
- 修正后 `npm run verify:updates-ui` 全部通过，`.trellis/.runtime/update-maincheck-ui.log`；入口、下载与就绪截图已重生成并实际查看。覆盖两种视图、五档宽度、原控件样式/尺寸/顺序、1024px 起页头高度一致及完整状态/键盘/订阅回归。
- `npm run verify:updates-portable` 再次通过，`.trellis/.runtime/update-maincheck-portable.log`。最新运行目录 `.trellis/.runtime/update-portable/run-xVHxDn/`；真实打包版本经正式 IPC 完成 `0.13.1 → 0.13.2`，验证写入阻止、取消关窗后恢复、替换与重启、原数据指针/项目/图片和旧 EXE 字节；更新源仍为隔离传输，不代表线上升级。
- 再次运行 pending-writes（35/35）、data-location（70/70）、LAN server/image-sink/mobile-picker、PWA 和真实 Electron 目录重连五组均通过；日志 `.trellis/.runtime/update-maincheck-regression.log`。
- `git diff --check` 通过；受保护的全局 CSS、共享弹窗/工具按钮样式与 `electron/dataLocation.cjs` 无差异。任务保留进行中，未提交、推送、归档或发布，正式 Release 线上升级仍未验证。

## 首页入口图标

- 按用户截图反馈，在「检查更新／发现更新」文字前追加静态循环箭头 SVG；复用存储设置的 16px 尺寸、灰蓝色、2px 圆头圆角描边及现有按钮间距，不修改其他控件或共享样式。图标为装饰元素，隐藏于辅助技术且不可单独聚焦。
- 浏览器用例先因缺少图标失败（`update-icon-red.log`），实现后构建和完整更新 UI 回归通过（`update-icon-build.log`、`update-icon-ui.log`）。两种视图、五档宽度下图标风格一致，既有控件样式、尺寸、顺序与桌面页头高度断言保持通过；运行截图已更新。

- 「模板预设」入口追加相同规格的文档 SVG，保留其原有按钮样式、回调和标签。为保持独立系统页工具栏单行，仅将本任务新增的更新按钮左右内边距从 12px 调整为 10px；搜索框、其他原有控件与共享样式不变。构建及两轮完整更新 UI 回归通过，补测模板弹窗打开和 Escape 关闭；日志为 `preset-icon-build.log`、`preset-icon-ui.log`，截图位于 `.trellis/.runtime/update-ui/`。

## v0.14.0 发布前验证

- 以远端最新稳定版 `v0.13.1` 为基础核对提交和工作区，按独立更新模块选择 `0.14.0`；根包及锁文件版本一致，人工 `RELEASE-NOTES.md` 已覆盖升级操作与用户可见变化。
- `.trellis/.runtime/release-v0.14.0/results.json` 记录 34/34 条实际命令退出码为零，包含更新器 20/20（零跳过）、目录及保存保护、图片/归档/数据包、LAN 故障与恢复、正式双端浏览器、类型检查、生产构建、真实便携升级和正式桌面打包。另补充检查项 Pointer 拖拽回归通过，见 `35-pointer.log`。
- 正式 `picture_ocr-0.14.0.exe` 已生成；实际字节数与 SHA-256 和本地生成的 `picture-ocr-update.json` 一致。检查实际 `app.asar`，包内版本和更新器/两个 PowerShell 脚本/安装器均正确；工作流 YAML、清单上传及人工说明读取检查通过。
- 正式桌面打包在高压缩阶段耗时较长，观察到 7za 的 CPU 持续增长，随后原进程正常退出；未重试打包或降低压缩要求。构建保留已有 chunk 体积警告。
- 新截图已实际查看，既有 CSS/共享弹窗/列表样式及数据目录模块无差异。暂存区排除隔离测试目录、数据包、EXE、截图和无关任务；常见凭证及私钥签名扫描通过。没有独立子代理审查证据；本地验证不等同于正式线上资产升级。

## 受保护区域与回退点

- 不改 `src/index.css`、`projectListUi.ts`、已有 Header 控件类与响应式容器；前端新增 JSX、Props 和必要接线之外若必须改原布局，先停下来报告。
- 不改 `dataLocation.cjs`、数据库和图片迁移算法；更新门禁放在新增控制器与主进程接线，不扩展数据目录修复。
- 不运行正式数据配置；不删除已有 EXE、用户文件、其他任务文件或本轮开始前的工作。所有真实替换测试仅在隔离目录中进行。
- 不新增网络测试源环境变量给发布程序；测试通过依赖注入或独立测试宿主控制源。
- 替换前失败应保持当前窗口和原 EXE可用；替换后失败须保留旧 EXE和结果日志，验证实际回滚，不只校验字符串。
- 本轮工作区还存在未跟踪的 `.trellis/tasks/10-09-assessment-command-copy/preview.png`，不属于本任务，不修改、不计入交付。
