# 数据库损坏与备份删除的核实结果

## 实验边界

全部实验仅使用 `.trellis/.runtime/dec10-data-triage/` 中的合成资料和独立浏览器配置；未打开用户真实数据库或证据原包。物理损坏实验使用原生 IndexedDB，但不是完整应用界面验收，也不证明远端事故一定由同一种损坏引起。

## 1. 桌面迁移备份删除

入口：`electron/dataLocation.cjs:118、150、294`；启动调用 `electron/main.cjs:444`；提示在 `src/components/StorageSettingsDialog.tsx:395`。

真实调用模块、隔离文件系统和注入的 Electron app 路径完成六种场景：

| 场景 | 原文件与目录内额外备份是否保留 |
| --- | --- |
| 自定义旧目录，八天前创建 | 否 |
| 自定义旧目录，一天前创建 | 是 |
| 设置 preserve | 是 |
| 备份恰为当前库 | 是 |
| 非工具约定目录名的独立文件夹 | 是 |
| 原默认目录作为过期备份 | 否；仅配置指针保留 |

删除前没有新库完整性校验，`fs.rmSync` 不经过回收站。测试结果：`.trellis/.runtime/dec10-data-triage/backup-cleanup-test-results.json`。

## 2. Web 原生数据库物理损坏

### 环境和步骤

- 本机安装的 Chrome `158.0.8127.108`，独立 headless profile，loopback HTTP 固定同一 origin。
- 复用先前 Electron 合成库实验代码，库名 `evidence-collector-db`，版本 6，包含 projects/images/padding 三个合成 store。
- 种入一个项目、一张大值图片模拟记录及 10000 条填充；正常关闭 Chrome 后重开做对照。
- 复制已关闭的隔离 profile；分别只翻转一个原生 `.ldb` 文件偏移 64 的一个字节、以及翻转所有 `.ldb` 的同一位置。不修改任何真实用户 profile。
- 重开浏览器，经原生 `indexedDB.open` 收集 upgrade 事件及 count；进程退出后比对 IndexedDB 文件清单与 SHA-256。

### 观察结果

| 场景 | upgrade 事件 | projects / images / padding | 外置值文件 |
| --- | --- | --- | --- |
| 种库后正常重开 | 无 | 1 / 1 / 10000 | 保留 |
| 破坏一个 .ldb | oldVersion=0 | 0 / 0 / 0 | 原文件被删除 |
| 破坏所有 .ldb | oldVersion=0 | 0 / 0 / 0 | 原文件被删除 |

结论：在所测 Chrome 版本和损坏位置上，单个存储文件校验破坏也可能触发整个 origin 的 IndexedDB 存储重建，不是只跳过一条业务记录。不能据此断言所有浏览器、所有损坏都会得到同样结果。

可重查的本地实验：`.trellis/.runtime/dec10-data-triage/web-corruption-probe.mjs`；结果、注入位置、前后文件清单和摘要：`.trellis/.runtime/dec10-data-triage/web-corruption-lab/report.json`。

实验进程使用 `NODE_USE_ENV_PROXY=0 NO_PROXY=127.0.0.1,localhost` 保证本机调试连接直连；没有修改系统环境。每次运行前移除隔离 profile 的旧 DevToolsActivePort 文件，防止读到前次进程端口。

## 3. 共享记录级隔离的现状

- `src/utils/db.ts:320` 的摘要补建已经逐条处理坏返回值与 request.onerror。
- `src/utils/db.ts:1500` 的内联图片迁移已经按项目、按事务处理，失败记录保留，继续后续项目。
- `AppContext` 既有规范禁止读取失败后以可自动保存的空白文档替代原记录。
- 执行 `node scripts/verify-null-record-diagnosis.mjs`，Chrome 和 Electron 两端现有用例均通过，包含异常文档、读取错误、中止、超时、坏记录原样保留及正常项目继续。
- 这些结果说明上述路径已具备部分局部隔离，不代表整个应用的所有读取路径都已覆盖，更不等于能阻止物理清库。完整列表、统计及图片读取仍应作为实施时的逐项检查和实际页面回归范围。

## 4. Web 中主动删除数据库的来源

全仓检索 `indexedDB.deleteDatabase`、`clearStorageData`、`Clear-Site-Data`：当前前端明确的 deleteDatabase 在 `src/utils/pwa.ts:79-83`，删除的是每次动态生成的 `picture-ocr-pwa-check-*` 临时能力探测库，而非用户项目库。没有发现 Web 宿主执行桌面迁移备份的到期清理。

`navigator.storage.persist()` 可降低磁盘紧张时被浏览器回收的风险，但不保证数据库免于物理损坏，也不替代独立备份。

## 5. 设计约束与已确认范围

- 物理删除发生在 `indexedDB.open` 内部，页面收到 oldVersion=0 时已经太迟。空库哨兵能阻止继续假装正常工作，但不能挽回此前被引擎删除的文件。
- Web 页面不能在打开库前扫描浏览器 profile 中的 LevelDB，不能把桌面文件系统门禁复制到纯网页。
- 要为 Web 的物理损坏保留可恢复副本，需要把副本放到 IndexedDB 之外；用户选择的磁盘目录不受同一数据库的自动重建牵连，OPFS/同站点另一数据库则仍有同源清理边界。
- 仓库已有 `archiveTarget.ts` 和 `electron/archiveFiles.cjs` 的双端选目录/读写桥接、`exportImport.ts` 的标准数据包构建与校验，可复用文件能力，不另建下载服务或引入运行时依赖。
- 独立目录自动备份会增加磁盘占用、写入及权限维护；备份频率、最近成功时间、部分失败和恢复入口必须让用户可见。用户已同意独立目录、约五分钟一轮、最近两份有效副本及确认恢复，并补充已归档系统跳过，单系统异常不能阻塞其他正常系统；随后要求增加开关，由用户选择自动或手动。规划默认手动，两种模式共用立即备份、完整性校验与恢复，选择跨重启保存。此批准是产品方向，整体技术规划仍须审阅后再实施。

## 6. 现有备份能力核对

| 源码 | 可复用与限制 |
| --- | --- |
| `src/utils/db.ts` | 存在真实归档标记和更新入口；归档/恢复可能保持原 updatedAt，备份不能仅据时间戳判定变化。分别调用读取文档和补齐图片不能保证同一快照。 |
| `src/utils/archiveTarget.ts` | Web 目录句柄与 Electron bridge 能选择、写出和读回归档文件；没有完整持久调度、授权恢复、枚举和安全轮换契约。 |
| `electron/archiveFiles.cjs` | 已有主进程目录目标与安全文件名边界，应复用其约束，不把新增备份删除权限泛化到普通归档文件。 |
| `src/utils/archiveFormat.ts` | 有清单、图片 SHA-256 和读取校验；现有 fingerprint 不能单独证明项目结构、组和 settings 一致，需要备份元数据的独立摘要。 |
| `src/utils/exportImport.ts` | 普通 ZIP 是可继续兼容的恢复载体，但不是原 ProjectDocument、组和实际默认预设的完整快照。 |
| `src/utils/pendingWrites.ts` | 可观察待完成写入；计数回落到零不代表上次操作成功，不可直接据此清除未备份状态。 |
| `electron/main.cjs` | 未发现应用级单实例锁；桌面文件操作不能假定只有一个进程或窗口。 |

此表为源码核对结论，不是新增备份功能的测试结果。候选的只读 LevelDB 校验算法尚未完成实现与健康/损坏格式验证，不把已有清库复现实验写成门禁已生效。

UI 采用现有 StorageSettingsDialog、公共对话框/按钮常量与暖白/青绿色主题；两套 UI Skill 已读取。UI 检索的通用新站设计建议不替换项目设计系统，仅采用错误可恢复、状态朗读、焦点和响应式检查原则。

## 7. 实施中的新鲜验证结果

任务已进入 in_progress。以下为实际执行结果，不代表独立备份与恢复整项完成。

### 记录层与只读快照

- `scripts/verify-null-record-diagnosis.mjs` 在 Web/Electron 均覆盖非法摘要/组对象、拒绝坏项目被归一化为空白项目、坏图片与真实缺图的区别、统计单系统事务失败后继续正常系统。坏原始记录仍在，未因读取被删除或改写。
- `scripts/verify-auto-backup.mjs` 在两端调用真实 `db.ts` 和原生 IndexedDB；文档、图片、组和 settings 处于同一只读事务，覆盖并发保存不混代、真实默认预设及不存在状态、无图、旧内联图、归档前置跳过、无效归档标记、缺图/错属、事务中止和连接释放。库不存在不新建，旧库不升级或补表。
- summary-repair 44/44、list-summary-store 25/25、image-store 76/76、storage-stats 双端既有用例、类型检查及生产构建通过。构建仍有既有的大 chunk 提示。

### 桌面打开前门禁

新增 `electron/storageIntegrity.cjs`，只用文件只读接口，不调用 LevelDB 打开、修复或 Chromium 数据库 API。SST 数据块分段验 CRC32C，不把完整图片块或整个库加载进内存。支持范围：CURRENT 引用、MANIFEST 的已识别 VersionEdit、活动及待恢复 WAL 的物理记录与 CRC32C、MANIFEST 中有效 SST 的长度/页脚/索引和元数据块布局/块 CRC32C；索引支持无压缩与 Snappy。安全整数之外的偏移、超 64 MiB 的元数据块、未知字段和压缩格式按无法可靠检查处理并阻断。

`node scripts/verify-storage-integrity.cjs` 用当前 Electron 实际生成库验证：健康及首次启动、MANIFEST 每个在用 SST 的单字节损坏、页脚损坏、未引用旧 SST 损坏不误拦、MANIFEST/WAL 校验失败、CURRENT 路径穿越/缺失、有效 SST/WAL 缺失、仅剩 blob、未知 MANIFEST 字段、junction、注入读取权限错误与正常未写完日志尾部。检查前后文件清单和 SHA-256 相同。最近原始输出为 `.trellis/.runtime/storage-integrity-green.log`，具体夹具目录见日志末尾。

正式 `main.cjs` 在创建任何工作台前先定位再检查；异常时复用正式 dataLocation 选择现存完好目录，取消即退出；激活重建窗口也走相同入口。应用配置采用 Electron 单实例锁，第二实例只激活已有窗口，避免同一配置的另一客户端绕过检查同时打开库。

`node scripts/verify-data-location-electron.mjs --corruption` 先 RED：损坏库仍创建一个工作台；接线后 GREEN：

1. 同一原生 IndexedDB 合成库有 SST 及真实磁盘外置值文件，只翻转一个 SST 在偏移 64 的字节。
2. 正式 main/preload 连续两次启动均在 windowCount=0 阻断；整个损坏 IndexedDB 文件清单与 SHA-256 不变。
3. 经正式定位入口选择完好目录后原系统和图片解码显示；损坏目录仍不变。
4. 同一配置的第二客户端退出，不创建另一个工作台。
5. 同一损坏夹具的独立副本仅在测试入口禁用门禁，正常运行正式页面，复现项目与摘要为空以及原外置文件被删除；受保护目录仍不变。
6. 健康 v3 库通过门禁，正式页面沿既有迁移升级至 v6，原系统和内联图片显示。
7. 正式设置页等待超过旧版 3 秒启动清理窗口，过期且 preserve=false 的历史副本仍保留；删除先经既有确认弹窗，取消后原副本逐字节不变，确认后仅删除所指隔离副本，重启当前系统与图片可用。实际截图 `.trellis/.runtime/data-location-qa/7-settings.png`、`8-settings-delete.png`；报告含 CSS 视口和设备缩放，检查无渲染错误与本地资源请求失败。
8. Windows 下测试保留进程并实际销毁窗口再 emit activate，第二次检查失败时未重建窗口；第二次失败由测试入口注入，仅证明生命周期接线，不替代上面的真实物理损坏测试，也不是 macOS 原生运行验收。

输出为 `.trellis/.runtime/storage-main-gate-green.log`，结构化报告为 `.trellis/.runtime/data-location-qa/corruption-report.json`；原无参数目录回归也通过。真实损坏分支仅原生选择对话框被测试代码受控替代；没有以 DOM 注入伪造数据或伪造阻断状态。

测试入口此前在复制/重命名同一子树两次时出现 Windows EPERM。现直接在原目录种库，正常 quit 并等待子进程 close 后只重命名整个目录，更贴近实际用户操作；没有通过增加文件操作重试次数压过报错。

夹具曾用目录首个 SST，复跑时碰到压实留下的旧表，门禁正确放行却导致断言失败。直接核对 CURRENT/MANIFEST：目录 11 号表不在有效集合，实际在用 14、16 号表。已修正为按 MANIFEST 选择在用 SST 和待恢复 WAL，逐个翻转在用表，并补未引用旧表损坏应健康放行；修正后的两次新建真实库均通过。不得通过扩大到所有历史 SST 的检查范围或增加重试次数掩盖此类夹具问题。

限制：门禁不验证所有 LevelDB 语义、图片文件内容或数据库业务完整性，也挡不住检查后发生的磁盘故障。已被浏览器重建并丢失历史的健康空库不能仅凭 CRC 识别。后续独立备份及恢复验证见下一节；不得将门禁结果写成所有物理损坏均受保护。

## 8. 独立副本、恢复与生命周期最终验收

证据索引为任务 `implement.md` 的 AC1–AC9 表及 `.trellis/.runtime/storage-protection-final/results.tsv`。本节为后续实测结果，不改变前文原始事故无法归因的结论。

- 备份格式/仓库双端 162 项、共享调度/恢复运行时双端 96 项、原生文件层 18 项通过。快照同事务读取，归档在读图前跳过；外部文件读回验证后才登记/轮换，坏系统不影响其他可独立备份系统，公共目标错误停止本轮。
- `verify-archive-ui.mjs --backup` 实测 Web 目录选择、原生输入框完整路径逐字读回、授权、写盘与重载复用；实际生产页面在双端 375/768/1440px 检查。Web 物理损坏造成原生重建后，经历史空库保护页选择独立磁盘副本、确认恢复并重启读回照片。该页面不具备清库前拦截权限。
- `verify-data-location-electron.mjs --backup-recovery --packaged` 在隔离 Windows 打包客户端完成正式门禁→选择全新目录并确认→恢复页读取磁盘 ZIP→恢复→正式重启并显示照片；原损坏库清单和所有文件哈希保持不变。
- 桌面真实关闭覆盖取消后保留工作台、确认后被 `beforeunload` 拒绝时恢复未备份提醒、提交中退出等待磁盘读回与账本登记、手动模式源保存后关窗不生成副本。日志 `backup-ui-desktop.log`。
- `verify-backup-files.cjs` 实际强制终止隔离写入子进程，重新打开后不将未完成文件接管到有效账本，原账本与有效副本不变。磁盘不足为部分写入后的 ENOSPC 注入，不是填满真实磁盘。
- 双端独立页面实际持有同库 Web Lock，另一页面提交等待且账本不变；销毁持锁页面后等待任务接管，读回旧副本判定未变更，不新增代际。调度频率用受控时钟，未实测 OS 睡眠/唤醒。
- 关联回归、生产构建、隔离目录打包及 portable 更新链路通过；无真实用户资料和既有发布程序参与。未推送、发布；提交和归档仍走 Trellis 确认流程。

恢复窗口仍取决于上一次成功副本：异步间隔可能丢失最近变更，同盘副本不抵御整盘损坏。未覆盖所有浏览器版本、所有存储引擎损坏形式或检查后的硬件故障。
