# 存储保护与独立备份实施计划

## 0. 阶段、依赖与边界

当前为 in_progress；整体规划已获用户批准并执行 `task.py start`。独立备份、自动/手动开关及跳过已归档系统的产品方向已获同意，不再重复询问这些选择。

保持一个任务：这些改动共同决定启动、保存、备份、恢复是否安全，最终验收依赖同一套双端合成数据与损坏场景；目前不拆出可单独交付的平行功能。按下列依赖顺序推进，在主会话完成，不因上下文清单存在而额外派遣子代理。

所有破坏性测试只用 `.trellis/.runtime/` 内的合成库、独立浏览器配置和临时备份目录。禁止打开真实用户库、使用客户包、改写已发布 EXE、推送或发布。先检查工作区，保留其他任务的改动。

## 1. 迁移旧文件安全自动清理（AC1）

- [x] RED：扩展 `scripts/verify-data-location.cjs`，验证七天期限、读回确认前不清理、清单内未改动文件清理、额外文件与无清单历史副本保留、文件改动/非法清单/删除失败，以及手动确认、祖先目录和 junction 防护。预期失败见 `migration-cleanup-red.log`。
- [x] GREEN：迁移建立数据库文件清单并复核复制；主进程清理先检查当前迁移目标、启动读回确认、全部源文件摘要及真实路径，再逐文件删除，不递归删除旧目录。模块回归 112/112 通过，日志 `migration-cleanup-green.log`。
- [x] 正式接线 RED→GREEN：`StorageStartupGuard` 通过同事务备份快照读回文档、图片与库级元数据后，经 preload 与受信顶层页面 IPC 授权清理；读取失败仅记录原因、不清理。正式迁移测试先因缺少启动清理接线失败，日志 `migration-cleanup-main-red.log`；接线后构建及正式用例通过，日志 `migration-cleanup-build.log`、`migration-cleanup-main-green.log`。
- [x] 实页回归：`node scripts/verify-data-location-electron.mjs` 使用合成原生库，经正式设置选择迁移、重启、模拟七天到期再启动，断言仅清理清单旧文件、用户额外文件不变、新库系统与照片解码可用；同时覆盖无清单旧副本取消/确认删除、目录重连及 v3→v6 升级。截图见 `.trellis/.runtime/data-location-qa/7-settings.png`。
- 回退点：仅回退代码，不删除测试外目录；不能回退为无清单的整目录自动删除。七天通过隔离配置时间模拟，未实际等待七天。

## 2. 共享记录隔离与只读快照（依赖 1；AC2、AC3、AC7）

- [x] 先读取 `trellis-before-dev` 及对应前后端规范；修改 UI 前使用两套 UI Skill 并沿用现有视觉系统。
- [x] RED：扩展现有 null-record 运行器覆盖列表/组/统计/读图混合正常与异常对象，正常记录可读且坏记录字节不变；继续运行 summary、storage-stats、image-store 既有回归。
- [x] RED：新增备份验证入口 `scripts/verify-auto-backup.mjs`，调用真实 TypeScript 和原生 IndexedDB；先覆盖同事务文档/图片/组/settings 快照、并发保存、无图系统、内联旧图、归档前置跳过、无效归档标记及读取失败。
- [x] GREEN：仅补已复现的隔离缺口；增加不触发迁移/写回的只读备份快照边界。不能把读取失败归一化为空白文档。
- [x] 验证：`node scripts/verify-null-record-diagnosis.mjs`、`npm run verify:summary-repair`、`npm run verify:list-summary-store`、`npm run verify:image-store`、`npm run verify:storage-stats`、`node scripts/verify-auto-backup.mjs`。
- 回退点：只读入口失败时停止该系统备份，不写修复数据，不扩大到存储重构。

## 3. Electron 物理损坏门禁（依赖 1、2；AC4）

- [x] RED：以既有实验的真实 Chromium 健康库和单个 SST 字节翻转重建夹具；新增聚焦的 `scripts/verify-storage-integrity.cjs`。断言只读检查前后文件名、大小及 SHA-256 不变。
- [x] GREEN：实现最小只读完整性检查和正式 main 启动接线；核实实际文件格式，再明确支持的校验/结构范围。失败、取消和未支持情况不打开正常工作台。
- [x] 扩展现有 `scripts/verify-data-location-electron.mjs --corruption`：正式 main/preload 中打开前拦截，进程退出后确认旧库和 blob 未被 Chromium 删除。无门禁的同夹具仍须可重现原始清库风险作为对照。
- [x] 覆盖正常新建、健康库、正常日志尾部、目录重连、v3→v6 升级、重复启动、第二实例退出。窗口重建使用 Windows 下保留进程后 emit activate 的接线测试，第二次门禁失败时无新窗口；不等同于 macOS 原生运行验证。
- [x] 验证：`node scripts/verify-storage-integrity.cjs`；`npm run build`；`node scripts/verify-data-location-electron.mjs --corruption`；原无参数目录回归。
- 回退点：若不能可靠区分实际格式，停止宣称该门禁有效，回到设计调整，不用捕获打开后的空库充数。

## 4. 独立备份格式、落盘与轮换（依赖 2；AC7–AC9）

- [x] RED：扩展备份验证覆盖完整文档、组、真实默认预设及不存在状态、库级空组元数据；修改结构但不改图片也必须被摘要校验发现。
- [x] RED：临时文件、同名文件、磁盘满、权限失效、目录断开、读回被篡改、超限文件、轮换删除失败、junction、祖孙目录与路径穿越；所有场景保留上一份有效副本及用户其他文件。磁盘满使用部分写入后的 ENOSPC 注入；进程中断另以真实子进程强制终止验证，未填满真实磁盘。
- [x] GREEN：复用既有 ZIP/图片校验和目录能力，新增必要的备份编排/目标边界；不重写归档格式、不为归档增加任意删除 IPC，不增加依赖或后台下载服务。
- [x] GREEN：持久化库身份和配置；Web 查询权限而非后台请求权限；桌面在主进程固定配置位置保存目标，约束发送者和文件权限。
- [x] GREEN：每个系统及库级元数据分别保留最近两份已读回验证的副本；归档、删系统、暂停或换目录不删除历史副本。坏系统独立失败，公共目标故障停止本轮。
- [x] 验证：`node scripts/verify-auto-backup.mjs`（双端 162 项）；`node scripts/verify-backup-files.cjs`（18 项）；归档格式/文件/流程回归通过。`node scripts/verify-archive-ui.mjs --backup` 验证真实 Web 目录选择与磁盘副本；文件层故障注入不冒充物理磁盘故障实验。

文件与接线证据：

- 格式、只读快照与仓库用例：`node scripts/verify-auto-backup.mjs`，Web/Electron 合计 162 项通过；覆盖未知文件拒绝、写后读回、同名拒绝、同源并发、旧副本损坏/替换及轮换失败。库与代际身份在格式层、仓库层和桌面文件层统一限制为 1–64 个安全字符。
- 桌面文件层：`node scripts/verify-backup-files.cjs`，13 项通过；固定位置配置、目录重叠、junction/符号链接、受限目标标识、实际写入并读回才登记、账本 CAS、轮换授权与删除前哈希复核。主进程独立拒绝移除同一系统或库级元数据的最后两份登记，不只依赖渲染进程约束。
- 正式接线：`main.cjs → preload.cjs → backupRepository.ts`；`node scripts/verify-data-location-electron.mjs --backup` 已在正式工作台、原生文件系统和隔离 appData 下验证系统及库级元数据各三代轮换为两代，重启后重新读取固定配置并校验照片。另一实际页面即使加载相同 preload，也被正式 IPC 拒绝。该测试不是备份设置界面验收，也没有运行恢复。
- 当前证据：`.trellis/.runtime/backup-files-green.log`、`backup-bridge-repository-green.log`、`backup-main-green.log`。相关隔离目录回归为 88/88（含当前/默认、待迁移两端与旧自定义目录保护），归档格式、文件和流程回归通过。
- Web 用户目录句柄持久化与后台权限查询、共享模式/库身份配置、批量编排、调度和设置/恢复界面均已接入。共享运行器的 OPFS 仅验证文件协议；真实外部目录、双端设置界面及多视口证据另见本轮集成验证，二者不混用。

## 5. 调度、权限和生命周期（依赖 3、4；AC7、AC9）

- [x] RED：双端默认手动，配置与模式跨重启/窗口续用；手动模式的保存、启动、计时、恢复前台及关窗均不写备份，“立即备份”可用。开启自动所需选目录/授权取消或持久化失败时保持关闭。
- [x] RED：执行中关闭自动开关，当前单个副本安全收尾、后续自动队列停止、其他窗口旧计时器不能续跑；既有手动任务不被开关取消，历史副本不删除。重新启用不会丢弃待备份变更。
- [x] RED：受控时钟验证自动模式五分钟调度，两种模式手动触发去重、未变更不打包、归档/恢复不改 updatedAt 仍正确纳入或跳过、备份中再次保存不清除新变更。
- [x] RED：同源独立页面间模式竞争、真实 Web Lock 持锁页面销毁后接管、设置弹窗反复开关、后台备份读回中真实退出和更新准备通过。计时采用受控时钟，不宣称真实操作系统睡眠/唤醒验收；桌面第二进程通过正式单实例门禁退出，不以并发打开同一库测试。
- [x] GREEN：持久化 manual/auto 模式，新增默认关闭的“自动备份”开关及两种模式共用的“立即备份”；实现单执行器、变更核对、Web 锁及桌面主进程文件互斥，模式广播与实际 generation 一致。
- [x] GREEN：接入既有保存保护和可控关闭/重启/更新入口，区分“源数据未保存”和“备份尚未完成”；手动模式不强制补备份或为未备份反复弹窗，两种模式均保护正在提交的文件，不绕过原数据写入门禁。
- [x] 验证：`node scripts/verify-auto-backup.mjs --runtime`（双端 96 项）；`verify-archive-ui.mjs --backup --desktop-only` 的真实关窗、取消恢复与提交收尾通过；pending-writes、updates、updates-ui、web-updates 及隔离 portable 回归通过。

## 6. 恢复入口与真实故障闭环（依赖 3–5；AC4、AC5、AC8、AC9）

- [x] RED：完整、损坏、缺图、未知版本、身份冲突、组冲突和设置冲突；恢复任一 put 失败必须回滚该系统，不影响原有系统。
- [x] GREEN：恢复校验预览、用户确认及不覆盖默认；空库恢复保留原 ID、组归属、预设和图片字节，已有库冲突交给明确的现有合并流程。
- [x] GREEN：桌面被门禁挡住时仍可经正式 dataLocation 接口确认恢复到新目录；Web 检测到有历史却重建空库时可独立选择备份恢复，不先显示空工作台。
- [x] 复用现有运行器 `verify-archive-ui.mjs --backup` 与 `verify-data-location-electron.mjs --backup-recovery`，不新增测试框架。实际运行：含照片系统/组/默认模板 → 备份 → 关闭 → 破坏隔离库 → 重开保护入口 → 选择磁盘副本 → 确认恢复 → 打开系统/图片 → 重启再核对。实际命令取代早期规划中未实现的 `verify-auto-backup.mjs --ui`。
- [x] Web 与 Electron 分别实跑上述链路；桌面检查原损坏目录清单与所有文件 SHA-256 不变；Web 验证引擎清库后的磁盘副本恢复，不宣称页面阻止了原生清库。
- [x] 含正常系统、坏系统、已归档系统的同库用例：正常系统备份和恢复可用，坏系统报错且旧副本保留，已归档系统无图片读取、新写入或历史备份删除。
- [x] 验证：生产构建；双端备份界面；桌面 `--backup-recovery` 及 `--packaged`；格式/运行时、merge-import、archive-model 与 archive-ui 关联回归。

## 7. 最终回归、视觉检查与交付（依赖 1–6；AC6，最终复核 AC1–AC9）

- [x] 双端运行页面与 375/768/1440px 截图已检查；键盘、长路径、默认手动、开关切换、立即备份、首次授权/取消、失败重试、关闭和恢复通过，未见非预期控制台错误及失败请求。截图保存在 `.trellis/.runtime/storage-protection-qa/`；单系统部分失败由原生 IDB 运行时验证，与实际 UI 流程分别记证据。
- [x] 保留既有 `desktop-dist`，使用 `npx electron-builder --win --dir --config.directories.output=.trellis/.runtime/storage-protection-package` 隔离打包；`verify-data-location-electron.mjs --backup-recovery --packaged` 验证健康启动、损坏门禁及恢复闭环。未修改已发布程序。
- [x] 聚焦验证和受影响集成通过，逐项结果见 `storage-protection-final/results.tsv`；含 storage-estimate、storage-reminder、evidence-package、LAN 双宿主/移动选择器与 PWA。隔离 portable 更新回归通过，日志 `updates-portable.log`，不代表真实 GitHub 下载。
- [x] 最后 `npm run build`（含严格类型检查）、18 个新增/修改 CJS/MJS 的 `node --check`、任务 JSON 校验、`git diff --check` 及构建后 PWA 检查通过；保留既有 >500 kB chunk 提示。
- [x] 数据库/存储规范已同步迁移清单安全清理；前端状态与质量规范覆盖只读门禁、备份/恢复、权限及生命周期约束。
- [x] 按实际 diff 和结果更新根目录 `CHANGES.md`，完成 Trellis 质量自查与 AC1–AC9 映射；无独立子代理审阅。不含客户路径、材料或运行时产物。
- [ ] `.gitignore` 已核对，本地 AI 配置、运行时及产物均有忽略规则；待用户一次性确认提交计划后，仅暂存本任务代码、测试、规范、任务目录与 CHANGES，再核对实际暂存 diff。排除无关 `.trellis/tasks/10-09-assessment-command-copy/`。推送、标签和发布不在本任务授权内。

## 本轮集成验证

- `npm run build`（含 `tsc -b`）通过；保留既有大 chunk 提示。
- `node scripts/verify-auto-backup.mjs --runtime`：Web/Electron 共 96 项通过，包含手动/自动模式、五分钟时钟、停止自动后安全收尾当前项、手动不受影响、公共故障停止、单系统隔离、变更不依赖 updatedAt、恢复事务回滚、空组与历史保护。时钟和写入失败受控注入；目录适配使用隔离 OPFS，不是 Web 外部目录 UI 证据。
- `node scripts/verify-auto-backup.mjs`：双端格式/快照/仓库 162 项通过；`node scripts/verify-backup-files.cjs`：18 项通过；`npm run verify:data-location`：112/112（迁移清理调整后的回归）；`npm run verify:pending-writes`：37/37；`npm run verify:pwa-build` 通过。
- `node scripts/verify-data-location-electron.mjs --backup-recovery`：正式 main/preload 的偏好固定位置持久化、异页 IPC 拒绝、关闭取消通知、真实 SST 损坏阻断、选择空新目录、真实恢复页面选择磁盘副本、现有确认框、恢复完成后正式重启和照片显示均通过；核对原损坏目录清单及每个文件 SHA-256 不变。仅原生选择/确认服务受控，恢复页面和业务没有被替换。
- 截图已实际查看：`.trellis/.runtime/data-location-qa/19-backup-recovery-ready.png`、`19-backup-recovery-restored.png`；仅代表本轮桌面恢复页面，不替代第 7 节的双端多视口验收。
- 一次与完整原生测试同时运行的格式用例发生 Web 120 秒超时，当次未取得卡点，不能确定原因；补了逐用例进度日志后，独立复跑及再次与原生测试并行均通过，未增加超时或重试次数。日志见 `backup-format-green.log`、`backup-format-concurrent.log`；如再次出现可按检查点定位。
- 关联回归命令与逐项退出码记录于 `.trellis/.runtime/storage-protection-final/results.tsv`，对应日志保存在同目录；格式/仓库、运行时、文件边界、目录、保存退出、图片、摘要、统计、数据包、归档、LAN、PWA 与隔离便携更新回归通过。测试用受控网络验证更新传输，不代表线上发布验证。
- 隔离 electron-builder 目录打包通过；`node scripts/verify-data-location-electron.mjs --backup-recovery --packaged` 通过。证据为 `storage-protection-final/package.log` 与 `packaged-recovery.log`，未替换既有发布产物或真实用户数据。
- 2026-12-10 22:22，`npm run build && node scripts/verify-archive-ui.mjs --backup` 退出码 0。双端实际设置页完成默认手动、目录配置、真实磁盘 ZIP 写入、归档跳过、Space/Tab/Escape、自动开关跨重载保持及未变更不新增 ZIP；保存了 375/768/1440px 实页截图。日志见 `storage-protection-final/backup-ui.log`。
- Web 使用真实 Chrome 原生目录选择与权限确认。运行器对文件夹 Edit 控件（ID 1152）发送 `WM_SETTEXT` 写入整条路径，以 `WM_GETTEXT` 逐字读回，只有一致才点击选择按钮；日志 `storage-protection-qa/native-flow.log` 留存完整 `ADDRESS`。此前逐字键入在 `.trellis/.ru` 截断，属于输入未完成，不能继续归因于焦点丢失。写入后已实际选择外部测试目录、允许访问、生成磁盘副本，重载继续使用原授权。
- Web 实际闭环通过：关闭 Chrome → 翻转隔离库 SST 单字节 → 重启进入历史异常恢复入口且不展示空工作台 → 选择磁盘副本并经真实预览/确认恢复 → 刷新及再次关闭重启。原 ID、项目组、实际默认预设、照片字节与注释均读回一致，独立 ZIP 哈希未变。桌面打包态闭环证据仍见 `packaged-recovery.log`。此结果不代表 Web 可以阻止浏览器原生清库。
- 桌面真实生命周期补测通过：自动模式未备份时取消关闭保留工作台；确认退出后 `beforeunload` 再次拒绝关闭，取消通知恢复提醒；提交中取消保留手动任务，确认退出等待磁盘读回与账本登记；手动模式源保存后正常退出不新建或改写副本。日志 `backup-ui-desktop.log`。
- 文件层实际中断写入子进程后重新打开，未完成文件不进入账本，旧有效副本与原账本不变；ENOSPC 使用受控部分写入注入。日志 `backup-files.log`，18 项通过。
- 双端真实 Web Lock 新增验证通过：另一独立页面持锁时提交等待且账本不变；销毁持锁页面后浏览器释放锁，等待任务核对原副本并以未变更结束，不新增代际。日志 `backup-runtime.log`，双端合计 96 项。
- 迁移清理调整后最终复跑：`node scripts/verify-data-location.cjs` 112/112、`npm run build`（含类型检查）、五个相关 CJS/MJS 语法检查、`git diff --check` 与 `node scripts/verify-data-location-electron.mjs` 均退出 0。正式客户端重新完成迁移、七天到期清理、额外文件保留及新库照片解码；日志为 `.trellis/.runtime/migration-cleanup-final.log`、`migration-cleanup-final-build.log`、`migration-cleanup-final-electron.log`。七天仍采用配置时间模拟。
- 验收记录与 AC 映射已更新。任务保持 `in_progress`，提交仍须按 Trellis 3.4 一次性计划确认；未提交、推送或发布。

## 完成证据

| 验收 | 实际证据 | 验证范围 |
| --- | --- | --- |
| AC1 | `verify:data-location`（112/112）、`migration-cleanup-main-green.log`，正式设置页迁移/重启/清理及取消/确认删除 | 七天缓冲、新库读回前置、清单内未改动文件清理；额外文件/无清单副本保留，当前目录、祖先与 junction 保护 |
| AC2 | `verify-null-record-diagnosis.mjs`、`verify:image-store`，日志 `null-record.log`、`image-store.log` | 双端原生 IDB；坏项目/图片显式异常、正常记录继续，原记录不被读取路径改写 |
| AC3 | summary-repair、list-summary、storage-stats、merge-import、归档与数据包回归 | 异常/中止/超时隔离，批量导出整次成败契约不改 |
| AC4 | `verify-storage-integrity.cjs`、`--backup-recovery --packaged` | 已覆盖 SST/MANIFEST/WAL/CURRENT 检查；正式打开前阻断，原库及 blob 清单与哈希不变；健康及 v3→v6 可用 |
| AC5 | `verify-archive-ui.mjs --backup`，`backup-ui.log` | Web 真实目录授权、SST 损坏后历史保护、磁盘 ZIP 恢复并再次启动读图；页面不具备删除前门禁权限 |
| AC6 | `results.tsv`、`package.log`、生产构建，`storage-protection-qa/*-{375,768,1440}.png` | 双端实际页面、响应式、键盘和控制台/请求检查；隔离 Windows 目录打包 |
| AC7 | `backup-runtime.log`（96 项）、`backup-ui.log`、`backup-ui-desktop.log` | 默认手动、配置/开关持久化与跨页面、五分钟受控时钟、关闭自动后当前项收尾、归档跳过、真实关窗 |
| AC8 | `backup-format.log`（162 项）、`packaged-recovery.log`、Web 恢复截图 | 磁盘读回、两代轮换、组/默认预设/空组、只增不覆盖、双端真实故障恢复/重启/解码 |
| AC9 | `backup-files.log`（18 项）、运行时与桌面关窗日志 | 单系统失败隔离、公共故障停止、读回校验、受控 ENOSPC、真实写入进程终止、持锁页面销毁和取消关闭 |

边界：未验证真实 OS 睡眠/唤醒、所有浏览器/Chromium 版本、所有 LevelDB 损坏形式或实际磁盘耗尽。只读门禁不检查全部业务语义和 blob 字节，不保证检查后的磁盘健康。异步副本有时间窗口，同盘备份不能抵御整盘损坏。全部破坏性实验仅使用隔离合成数据。
