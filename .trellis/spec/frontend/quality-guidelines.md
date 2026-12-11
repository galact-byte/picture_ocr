# 前端质量规范

> 当前项目未配置 ESLint、Prettier 或测试框架。质量基线由严格 TypeScript 构建、Node 内置 `assert` 验证脚本、构建产物检查与关键浏览器手工验证组成。

## 必做验证

修改 `src/` 后至少运行与变更相关的命令；发版前完整基线以 `README.md` 为准：

```bash
npm run verify:evidence-package
npm run verify:lan-server
npm run verify:lan-mobile-picker
node scripts/verify-inspection-item-interactions.mjs
node scripts/verify-inspection-item-pointer-drag.mjs
npm run verify:data-location
npm run verify:storage-estimate
npm run build
npm run verify:web-lan-server
npm run verify:pwa-build
git diff --check
```

- `npm run build` 执行 `tsc -b`、Vite 构建与 Service Worker 生成，因此也是类型检查与生产构建验证。
- `scripts/verify-evidence-package.mjs` 使用 Node `assert` 验证加密格式、往返解密与错误密码拒绝。
- `scripts/verify-lan-server.cjs` 验证 Electron 局域网服务安全边界；`scripts/verify-lan-mobile-picker.mjs` 用源码断言守护移动端图片来源、会话同步、可访问对话框和项目列表响应式契约。
- 移动端采集或项目列表相关改动运行 `npm run verify:lan-mobile-picker`（`scripts/verify-lan-mobile-picker.mjs`）；检查项新增、状态或排序改动运行 `node scripts/verify-inspection-item-interactions.mjs`，涉及 Pointer 拖拽、实时预览或边缘自动滚动时再运行 `node scripts/verify-inspection-item-pointer-drag.mjs`（生产预览 Chrome 回归）；构建或 PWA 改动后运行 `npm run verify:pwa-build`（`scripts/verify-pwa-build.mjs`）；Web LAN 启动器改动后运行 `npm run verify:web-lan-server`（`scripts/verify-web-lan-server.ps1`）。不要把这些脚本当作通用单元测试框架。

## LAN 上传恢复回归

修改上传、确认、手机恢复或图片事务终态时，另遵守 [局域网上传恢复契约](../backend/lan-upload.md)。先构建，再运行 `node scripts/verify-lan-upload-ui.mjs`；使用真实 PowerShell 服务及正式 Electron main/preload，隔离数据库，核对真实图片引用与字节条数。截图与报告位于 `.trellis/.runtime/lan-upload-qa/`。网络预算仅在测试页面/临时脚本缩短，不能改变生产时限来让测试通过。

修改后台/锁屏恢复、采集名称或相机入口时，另运行 `node scripts/verify-lan-upload-ui.mjs --lifecycle` 和 `node scripts/verify-lan-group-snapshot.mjs`。生命周期模式保留正式后台节流设置，用 CDP 冻结/解冻模拟暂停；Headless 解冻后可能仍为 hidden，手机恢复时显式用 focus emulation 模拟可见并断言 visibilityState。不能把页面内部 await 计时器当成测试监督器，冻结/节流场景从外部 CDP 查询条件。无浏览器能力或非安全上下文点击拍照应同步触发 capture input；权限拒绝人工回退、预览取消释放 tracks、相册取消不上传均需验证。原生系统相机与 OS 锁屏仍属真机验证边界。

## 桌面更新回归

修改首页更新入口、`useDesktopUpdater` 或更新弹窗时遵守 [Windows 便携客户端更新契约](../backend/desktop-updates.md)。先构建，再运行 `npm run verify:updates-ui`；正式生产 UI 配合受控桥验证五档宽度、Web 隐藏入口、原控件样式/顺序、键盘焦点、订阅和安装锁恢复。真实安装还必须跑 `npm run verify:updates-portable`；浏览器状态夹具与单独助手通过都不能替代打包生命周期证据。安装忙碌状态包括其他弹窗、进行中任务与未完成写入，首页卸载立即撤销就绪；不得为新入口改动既有全局样式或共享按钮类。跨宽度测量页头时等待字体、渲染帧和 `header.getAnimations({ subtree: true })` 的真实完成态；既有搜索框 `transition-all` 会过渡 `flex-basis`，固定等待 100ms 可能读到中间换行高度，不得据此改布局或放宽尺寸断言。

## 项目列表回归

- `node scripts/verify-project-list-views.mjs` 通过 esbuild 执行真实 TypeScript 派生逻辑，不复制实现。
- 先 `npm run build`，再 `node scripts/verify-project-list-ui.mjs`。生产构建运行于隔离 Chrome profile 和 Electron 正式 main/preload + 临时 userData；脚本输出报告及 375/768/1440px 截图到 `.trellis/.runtime/project-list-qa/`，不纳入版本控制。不使用用户真实库。
- Web 无桥隐藏采集；有桥使用受控 HTTP control 接口验证真实 Web bridge 的范围、轮询及保存确认。Electron 使用正式 LAN 服务上传到临时数据目录。受控服务与故障注入不等同真实手机/Wi-Fi 验收。
- 自动化键盘 Enter 通过 CDP 发送时带 `text: '\\r'`，保证浏览器收到激活键；不能用 `.click()` 冒充键盘可用证据。读取源码断言先归一化 CRLF。
- 多项目原地展开回归覆盖首次全展开、全收起后成功刷新/工作区重挂载、搜索展开与清除恢复、单组选择交集、收起清选择、保存成功但刷新失败后的重试定位；组级采集在子系统搜索裁剪后仍须包含完整组。
- 三档截图分别保留独立页与项目展开页；键盘测试用 CDP Enter/Space 激活真实项目按钮，确认 aria-expanded、组内显隐及收起焦点恢复。
- 隔离 Electron 常规测试入口对测试窗口调用 `setBackgroundThrottling(false)`，避免终端遮挡测试窗口时页面计时器被节流；`LAN_TEST_BACKGROUND=1` 的生命周期测试必须跳过该设置，生产 main/preload 不改。CDP 命令设超时，连接关闭后立即 reject，失败截图也不能无限等待。可用 `--web-only` / `--desktop-only` 定位环境问题，完整验收仍跑无参数双端版本。
- 模拟外部删除原组时让工作区打开另一系统，避免原系统卸载 flushSave 与夹具删除竞态；本测试验证列表落点，不声称解决跨窗口自动保存覆盖。
- `--system-groups` 复用同一隔离运行器，覆盖显式类型、保留原 ID 原子转组与八分类灰色示例，并串行跑全等保引导到转换产物采集/备份/恢复的联合链路。原生 radio 除方向键切换还要验证选中第二项后的正反 Tab 边界。
- 验证异步顺序读取时使用显式受控挂起/释放点，先等待首个读取到达再断言后续读取为零；不要用固定 60/300ms 猜测 IDB 已开始或仍在等待，Windows 负载变化会让此类计数断言偶发误报。预设共享扫描用新文档执行前安装的 settings 读取事务完成门闩，释放前检查抢先新建没有第二次默认读取，释放后只扫描一次；不把未限定来源的全局 open 次数当成后台检查次数。
- `--workspace` 检查工作台的 320/375/768/1024/1440px、640px 有限高度、导航触控与真实键盘/鼠标拖宽、重命名和内层确认跨断点、同一 Sidebar 草稿/宽度保留、实际图片与 DOCX；320/375px 额外断言无空格长英文资产名的确认消息和重命名编辑态不溢出。断点组合不能只分别测试“草稿保持”和“模态闭环”。截图和报告位于 `.trellis/.runtime/workspace-qa/`，运行器结束释放临时资源。
- 侧栏资产/材料排序先运行 `node scripts/verify-sidebar-asset-order.mjs`，再构建并运行 `node scripts/verify-project-list-ui.mjs --workspace`（可追加 `--asset-order-only` 定位）。使用 CDP 真实拖动；按住移动必须设置 `button: 'left', buttons: 1`，否则 Chromium 不保持指针捕获，不能用这种无效输入判定功能失败。刷新验证等待 `Page.loadEventFired` 后再注入用例，避免旧文档执行上下文在导航时被销毁。检查项之外的资产顺序、实际落库与图片读取须单独断言。动画回归额外覆盖跟随与提前让位、静止落点不抖、拖回原位和原顺序落点归位、缩放取消、减少动态效果；边缘滚动须到达拖动前的滚动上限并停止，防止位移扩大溢出范围后持续滚动。
- 项目列表前台交互运行器统一启用 CDP Focus Emulation。Electron 窗口被遮挡时，即使 setBackgroundThrottling(false)，隐藏页面仍可能不执行 requestAnimationFrame，导致摘要后引导未启动。不能据此修改生产引导时机；先检查 visibilityState、实际帧回调和生产文档读取计数。LAN 生命周期独立运行器仍保留真实后台/冻结/恢复路径。

## 存储位置与导出保存（缓解 C 盘膨胀）

- 桌面版数据目录可迁移：主进程 `electron/dataLocation.cjs` 管理“指针/数据本体分离”（`%APPDATA%\<应用名>\data-location.json` 只存路径），在 `app.whenReady()` 之前 `init()` 应用指针；目录复制在“下次启动、store 未打开前”进行（运行中只写 migration 标记并重启），避免复制占用中的 IndexedDB。迁移旧副本保留七天缓冲期，复制校验及新库正式读回核验通过后，仅自动清理迁移清单内 SHA-256 未变化的旧程序数据库文件，不递归删除整个旧目录；额外文件、独立备份、已改动文件及无清单历史副本保留。手动整份删除经现有确认弹窗后执行，并复核物理路径以保护当前库。路径恢复与防覆盖遵守 [桌面数据目录契约](../backend/database-guidelines.md#桌面数据目录重连与迁移契约)。新增数据目录 IPC 走 `window.evidenceData`（preload 桥接），主进程侧沿用 `isExpectedRenderer` 校验。
- 修改数据目录启动/迁移逻辑后，先运行 `npm run build`，再运行 `npm run verify:data-location` 和 `node scripts/verify-data-location-electron.mjs`；后者在合成隔离库上实际重命名目录，经正式 main/preload 验证取消/无效目录不会打开窗口、重连后列表显示及图片解码显示、持久指针与空库重连。原生目录选择器由受控选择替代，截图及报告保存在 `.trellis/.runtime/data-location-qa/`。
- 独立备份真实目录回归运行 `node scripts/verify-archive-ui.mjs --backup`。Windows 原生目录框先核对隔离进程与窗口，再向文件夹 Edit 控件（ID 1152）发送 `WM_SETTEXT` 写入完整路径，以 `WM_GETTEXT` 逐字读回一致后才点击选择；不一致立即失败，不推进授权。逐字 SendKeys 曾将长路径截在 `.trellis/.ru`，不能把输入不完整归因于焦点丢失。成功证据须包含原生权限确认、目标磁盘实际 ZIP 与重载后授权复用，不能以 OPFS、模拟句柄或仅修改控件文本替代。
- 导出落盘走普通浏览器下载（`<a download>`），保存位置交给浏览器/企业策略决定。（曾试验 `showSaveFilePicker` 导出选目录开关，因与浏览器/强制策略的“下载前询问位置”重叠、对用户无增益而移除。）Web 用量展示用 `src/utils/storageEstimate.ts`。
- “存储设置”入口（`src/components/StorageSettingsDialog.tsx`）环境自适应：有 `window.evidenceData` → 桌面迁移 UI；否则 → Web 用量展示。两端共有持久存储状态、数据所在磁盘剩余、按占用排序的系统清单、提醒阈值与归档入口（规则见 [状态管理·已归档系统与存储提醒](./state-management.md)）。

## 图片显示回归

修改 `useImageSrc` 或缩略图、预览、手机页调用方后，先构建，再运行 `node scripts/verify-project-list-ui.mjs --images`。复用隔离 Web/Electron 入口，受控挂起读取后检查 loading，再分别验证记录缺失、读取 reject、图片解码失败、健康图片与快速切图；工作台两处显示和手机页都必须进入预期分支。不能用数据库名或图片主键不符的夹具，也不能把连续无等待点击造成的 React 更新合并判作导航失败。

## 代码与错误处理

- 遵守 `tsconfig.json` 严格选项；删除未使用的 import、参数和局部变量。项目没有 lint 命令，不能以“未运行 lint”替代 `npm run build`。
- 异步浏览器/存储/导出操作必须处理失败并以中文说明用户可理解的结果。`src/App.tsx` 的 Word 导出和 LAN 同步，以及 `src/context/AppContext.tsx` 的 IndexedDB 加载/保存都是参考。
- 处理图片、导入包和 LAN 请求时同时执行格式、大小、身份或状态校验，不能只信任扩展名或 TypeScript 类型。可参照 `src/components/LanMobileCollector.tsx` 与 `electron/lanServer.cjs`。
- 改动共享常量、协议字符串、hash 路由或 UI 文案前，先全文搜索引用；项目的 `scripts/verify-lan-mobile-picker.mjs` 对若干关键文本和源码形态有显式断言。

## 可访问性和响应式

- 对话框、状态消息、按钮标签和表单错误遵循 `component-guidelines.md`；新增交互必须验证键盘操作、禁用状态和窄屏布局。
- 移动端和 LAN 采集流程应实机或浏览器手工验证：权限拒绝、网络中断、会话结束、图片类型/大小拒绝与成功保存确认。README 同时列出了 Web Crypto、PWA、Electron/Web ZIP 的发布前人工步骤。

## 评审清单

- 类型是否来自既有领域模型，状态是否通过 reducer/Context 更新？
- effect、计时器、订阅和媒体流是否有 cleanup，异步失败是否反馈？
- 输入与外部数据是否在运行时校验，是否保持 IndexedDB 写入顺序？
- 新增对话框和图标按钮是否有语义与 ARIA，布局是否适配小屏？
- 是否运行了相关验证与 `git diff --check`，并且没有提交 `dist/`、临时验证目录或 `tsconfig.tsbuildinfo`？
