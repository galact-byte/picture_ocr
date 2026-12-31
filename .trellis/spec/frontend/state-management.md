# 状态管理

## 分类资产导入与本机识别

1. 范围：分类行导入仅追加清单，不迁移证据。归档系统不进入可编辑工作台。
2. 接口：`IMPORT_ASSETS { categoryId, names: string[] }`；桌面 `window.assetOcr(Uint8Array)` → `assets:ocr`；Web `POST /api/control/asset-ocr` 携带 `X-Evidence-Control: 1`。
3. 契约：图片送本机宿主，桌面返回 Base64 字符串，Web 返回 `{words: string}`。解码 UTF-8 JSON 为 `{text,x,y,w,h}[]`，按坐标重排行列，确认后才分发动作。
4. 边界：Web 仅本机同源，拒绝非 PNG/JPEG；桌面仅主窗口顶层。单文件不超过 10 MB，展开不超过 2000 项；识别失败不转云端、不写库。
5. 示例：明细保留原名；数量按前缀编号；同分类同完整名称跳过，其他分类不受影响。
6. 验证：`node scripts/verify-asset-rows.mjs`；实测 500 项重开、导出重导零新增、粘贴清单图后原检查项图片数不变。
7. 反例：仅阻止浏览器默认粘贴仍会触发工作台全局监听。导入弹窗应声明 `role=dialog`、`aria-modal=true` 并阻止粘贴冒泡。

> 项目使用 React `useReducer` + Context 管理已打开项目的全局可编辑状态，使用 IndexedDB 持久化；没有 Redux、Zustand、React Query 或后端服务器状态缓存。

## 状态边界

| 类型 | 位置与示例 |
| --- | --- |
| 工作台项目状态 | `src/context/appReducer.ts` 的 `AppState`（meta、profile、categories、assets、当前选择） |
| Provider/持久化协调 | `src/context/AppContext.tsx`（加载、500ms 防抖保存、保存队列、卸载刷新） |
| 列表返回位置 | `src/App.tsx` 的 `ProjectListViewState`（页签、搜索与滚动、普通/搜索期间展开 ID），跨列表重挂载保留 |
| 瞬时页面 UI | 各组件的 `useState`，如 `src/components/ProjectList.tsx` 的选择集、对话框和保存中状态 |
| 路由状态 | `src/App.tsx` 读取和写入 `window.location.hash` |
| 本机偏好 | `LanMobileCollector.tsx` 使用 `localStorage` 保存图片来源方式 |

## 共享项目状态

- 改动项目领域数据时定义判别联合 `AppAction` 并在 `appReducer` 内以不可变方式更新；`ADD_IMAGE`、`RENAME_ITEM`、`REORDER_IMAGES` 是现有模式。不要在组件中直接修改数组、asset 或 image 对象。
- 组件通过 `useAppState()` 读取，通过 `useDispatch()` 分发动作；需要同步落盘保证的 LAN 图片写入使用 `useAppContext().addImageAndSave()`，见 `src/App.tsx`。
- 工作台的 `updateProjectMeta(meta, profile)` 必须等待项目事务完成再更新内存并关闭表单；写入失败保留弹窗和用户输入，不让下一次自动保存偷偷写入失败的设置。预设管理界面不增加解释性小字；必要操作说明放 README。
- reducer 负责纯状态转换和选择修复。例如 `LOAD_PROJECT` 调用 `pickActiveSelection`，删除资产后选择同分类的第一个剩余资产。副作用、IndexedDB 和计时器不放入 reducer。

- 项目的 `profile`（报告标题、导出文件名前缀、单位字段名称和必填标志）属于 `ProjectDocument` 快照，必须随 `LOAD_PROJECT`、自动保存、摘要、ZIP/加密包导入导出和归档链路透传；旧文档缺少该字段时使用固定兼容配置，不从当前全局预设补写旧分类或资产。
- 默认预设只影响新建项目；`ADD_CATEGORY` / `RENAME_CATEGORY` 必须通过 reducer，分类 ID 稳定，空名称原样拒绝，不提供删除分类 action。

## 侧栏资产与材料顺序

1. **范围**：`Sidebar` 只调整同一分类内资产（含材料）的相对顺序，复用 `ProjectDocument.assets` 数组顺序。
2. **接口**：分发 `{ type: 'REORDER_ASSETS', payload: { categoryId: string, assetIds: string[] } }`；`assetIds` 是该分类当前全部资产 ID 的完整排列。
3. **契约**：reducer 只替换目标分类在原数组中的槽位，其他分类位置、资产/检查项/图片对象、当前分类及当前资产保持；保存仍由 Context 负责。拖动过程只在 Sidebar 保存临时状态。
4. **校验**：未知分类、缺项、多项、重复或未知 ID 均返回原 state；顺序相同也不触发保存。Escape、pointercancel、丢失捕获、窗口失焦和无有效落点均取消拖动。
5. **交互**：名称用于打开/重命名；左侧图标作为专用手柄，悬停显示抓手和点阵。移动至少 6px 才开始拖动，被拖条目逐帧跟随指针，邻项用 160ms 位移动画提前让位，松手或取消后归位；此位移仅用于排序反馈，不用于普通悬停。命中使用拖动前的行布局并叠加实时滚动偏移，避免动画后的矩形引起落点抖动。蓝色插入线位于拖动条目下层，边缘滚动按距离与帧间时间渐进加速；静止且无需滚动时停止逐帧循环。取消、窗口缩放或卸载清除临时位移与帧任务；减少动态效果时保留指针直接跟随，禁用让位与归位动画。手柄可用上下方向键排序，指针拖动期间不同时执行键盘排序。单条分类禁用排序。
6. **验证**：`node scripts/verify-sidebar-asset-order.mjs` 检查完整排列、不可变性与过期输入；构建后 `node scripts/verify-project-list-ui.mjs --workspace` 验证 Web/Electron 真实鼠标排序、名称防误触、取消、跨分类保护、长列表滚动、窄屏材料排序，以及刷新后顺序和图片解码。局部定位可追加 `--asset-order-only`。
7. **反例**：只传被拖动的 ID 或在排序组件内调用 `saveProject` 会破坏完整性/保存队列；应提交完整排列并沿用 Context 持久化流程。

## 检查项顺序变更约定

- 检查项的创建与排序都必须通过 `appReducer`：手动 `ADD_ITEM` 创建 `required: true` 的项并插入 `items` 首位；排序分发 `{ type: 'REORDER_ITEMS', payload: { assetId, itemIds } }`。
- `REORDER_ITEMS` 的 `itemIds` 是目标资产检查项的**完整排列**，而不是只含被移动项的局部列表。reducer 必须拒绝资产不存在、长度不等、重复 ID 或未知 ID 的 payload，并原样返回 state；这可防止陈旧拖拽状态损坏或丢失已有检查项。
- 检查项排序的临时拖拽状态属于页面组件，不写进项目文档；只有放开后确认生成的新 `itemIds` 才分发领域 action。排序组件不得自行调用 IndexedDB 保存。

```ts
const itemIds = asset.items.map((item) => item.id);
// 移除源项并插入目标位置后再提交完整顺序。
dispatch({ type: 'REORDER_ITEMS', payload: { assetId: asset.id, itemIds } });
```

## 持久化流程

- `AppProvider` 先从 IndexedDB 加载项目，加载完成后才允许自动保存，防止初始默认值覆盖已存数据。
- 普通编辑经 500ms 防抖调用 `saveProject`；`saveQueueRef` 串行化保存，避免异步写入逆序。不要在组件额外复制这个防抖保存流程。
- 需要服务端/LAN 确认的图片采用 `addImageAndSave`：经 `addImageToProject` 从库中现读现改，等待 projects/summaries/images 三 store 原子事务提交，再 dispatch；不得用内存整份文档覆盖，也不得提前报告成功。上传稳定编号、两端回执、超时与恢复遵循 [局域网上传恢复契约](../backend/lan-upload.md)。

## 项目列表与摘要 store

- 未迁移的老项目仍可能把图片 Base64 内联在 `ProjectDocument.assets[].items[].images[].data`（v5 起新图片字节在独立 `images` store）。**列表加载绝不得读取完整项目文档**（会把数百 MB Base64 载入内存 + 深拷贝，导致主线程卡死/OOM）。
- 列表只读轻量摘要 store `projectSummaries`（`id/groupId/meta/assetCount/createdAt/updatedAt/archive`，无图片字节），见 `db.ts` 的 `listProjects` / `listProjectGroups`。
- 所有写/删/迁移项目的函数必须在**同一事务**内同步维护 `projectSummaries`（`saveProject`、`saveProjectWithImages`、`createProjectGroupWithSystems`、`updateProjectGroupAndSystems`、`deleteProject`、`deleteProjectGroup`、`addImageToProject`、`removeImageFromProject`、`commitProjectArchive`、`restoreProjectArchive`、`migrateLegacyProjectIfNeeded`），否则列表与真实数据会漂移。新增写入路径时一并追加摘要维护。
- `DB_VERSION` 升级的 `onupgradeneeded` **只做建表/建索引**（遍历数据报错会中止 versionchange 事务并回滚版本）；存量回填放到升级完成后的 `ensureSummariesSynced()`。DB 版本一旦发布不可降级回旧代码。
- 摘要自检（`ensureSummariesSynced`）的不变量，改动时不得退化：
  - 用 `projects` 与 `projectSummaries` 的 **`getAllKeys()` 主键求差**判定缺失，不得用「摘要数 >= 项目数」之类计数近似。
  - 补建摘要的 `id` **以记录主键为权威**，不得依赖记录体里的 `raw.id`（否则 id 残缺的项目在列表里永久消失）。
  - 缺失记录**逐条 `get`**（峰值仅一条文档），单条读失败在 `onerror` 里 `preventDefault()` 吸掉，不让一条坏记录中止整个修复事务。
  - 读不出内容的记录计入 `damagedIds` 并进诊断包，**不得静默吞掉**；有摘要无文档的孤立索引反向清理。
  - 修复报告经 `getLastSummaryRepairReport()` 暴露给列表 Toast 与存储设置面板（面板可 `ensureSummariesSynced(true)` 手动重跑）。

## 项目列表分类与导航契约

1. **范围**：桌面/Web 共用 `ProjectList`，列表只从 `listProjectGroups()` 派生，不改 DB 结构与系统归属。
2. **接口**：`ProjectListViewState` 包含 `location: ProjectListLocation | null`、`positions: Record<string, {search: string; scrollY: number}>`、`expandedGroupIds: string[] | null` 和 `searchExpandedGroupIds: string[] | null`。位置只包含 `groups` / `independent`，App 持有状态；项目在原页展开，不再进入详情层级。
3. **数据契约**：真实组与仍有 groupId 的异常组均属于项目页；没有 groupId 的系统属于独立页。真实组数与异常组数分开显示，组排序取组和系统最大更新时间。`syncExpandedGroups(null, projects)` 首次全展开，`[]` 表示全部收起，成功刷新只剔除无效 ID。项目字段搜索命中显示全组，系统字段命中只显示匹配系统；搜索变更初始化搜索展开 ID，清除搜索恢复普通展开 ID。工作区路由不变；刷新页面后不承诺恢复临时浏览位置。
4. **校验与错误**：切页、搜索或收起所选组清空选择；选择另一个组替换前组选中项。删除目标仅为选中组已展开且可见系统与 `selectedIds` 的交集；独立页同样限制可见范围。加载失败保留状态并允许重试。新建/添加保存完成后关闭表单，保留一次性 `{groupId, systemId}` 定位目标；成功刷新后清空目标页搜索、展开该组并定位。保存成功但刷新失败不能误报保存失败或再次创建，重试成功后再定位。取消和保存失败不跳转。
5. **正常/边界**：一个或零个系统的组仍显示项目行；缺组记录保留系统操作并提示异常，禁用依赖组记录的操作；批量删除只能作用于一个组。组级采集始终取原始 summary 的全部系统 ID，不受搜索裁剪。
6. **验证**：`node scripts/verify-project-list-views.mjs` 检查分类、项目/系统搜索、首次与全部收起、无效 ID 修剪、选择交集和不可变性；`npm run build` 后运行 `node scripts/verify-project-list-ui.mjs` 检查隔离双端展开、返回、选择边界、新建/添加、保存/刷新失败、导入导出及采集。
7. **反例**：错误是用展开集合为空判断首次加载，或直接用搜索裁剪后的系统发起组级采集；正确是以 null 区分初始化，保留空集合，以及从未裁剪 summary 生成组级采集范围。

## 创建类型、旧库引导与资产示例

- `ProjectGroupDialogValues.creationType` 仅是 UI 提交意图：`independent | group`，默认跟随打开时的列表，异步预设返回不得重置用户选择或输入。单系统多名称须校验，不静默按数量猜类型；独立编辑仅按显式标点/换行拆名，原组成员编辑不再造组。
- 进入列表先完成轻量摘要显示，再延后调用可取消的 `getLegacyPresetCandidate(signal)`；主动新建复用同一在途检查，不并行扫描完整库。后台失败明确反馈，新建能重试；取消/卸载拒绝旧代际结果。候选弹窗避让其他模态，取消不写完成标记，确认设置事务完成后才关闭。
- 来源提示须说明“最近修改的等保模板”，不能声称全库模板文本相同；合法性使用公共 `isAssessmentCategories`，不按标题/profile 文本或完整检查项 JSON 相等认定。
- 创建弹窗的 radio 同名组选中项才是正常 Tab 停靠点。初始 focus 和正反 Tab 闭环使用同一个可聚焦集合；组选中时 Shift+Tab 不能跑到背景的“更多”，保存 Tab 须回当前选中类型。字段错误通过 label/htmlFor、aria-invalid/aria-describedby 和 alert 关联。
- Sidebar 仅为当前项目的八个等保分类提供 placeholder：机房/交换机/防火墙/服务器/数据库/应用系统/管理制度/资产，均带 `xx`。改名按稳定分类 ID/type 识别；通用/未知分类沿用原回退。切全局默认不改变当前项目示例；示例不进 input.value、reducer 或资产数据，不增加候选控件和说明小字。
- 端到端入口为 `node scripts/verify-project-list-ui.mjs --system-groups`，包含连续同库场景、取消/失焦/空 Enter 不创建、实际名称创建及 375/768/1440px。事务签名与保护见 [数据库规范](../backend/database-guidelines.md#显式创建类型与独立系统转组)。

## 批量数据包导出契约

### 1. 范围

项目组展开列表与独立系统列表的“导出选中”；沿用当前可见选择交集和原有换组、切页、搜索、收起清选择规则。

### 2. 接口

- `exportBatchDataPackage(targets: readonly BatchExportTarget[], onProgress: (message: string) => void, signal?: AbortSignal): Promise<void>`，定义于 `src/utils/exportImport.ts`。
- `BatchExportTarget = { id: string; name: string; archived: boolean }` 是点击时的选择快照。UI 用同步 ref 防重入，卸载时 abort。
- `loadProject(id, { migrateLegacy: false })` 仅用于已经在列表中的系统，跳过旧单项目迁移，保持导出路径只读；其他调用默认迁移行为不变。

### 3. 产物与数据契约

- 只下载一次总 ZIP，根目录每个文件是独立系统 ZIP；子包仍由 `createDataPackageBlob` 生成 `manifest.json + images/`，包含 meta、profile、分类、模板、资产与图片。恢复时先解压总包，再走原覆盖或合并导入。
- 顺序读取、补图和打包，不并行持有全部 hydrated 文档；外层 JSZip 仍在内存保留子包与最终 Blob，不能承诺恒定内存或大型真实库的容量上限。
- 文件名含净化后的前缀、项目名、系统名与日期；各名称段分别限制长度并避免切断 Unicode 代理对，净化后按大小写不敏感规则追加序号防覆盖。
- 导出不写回文档、摘要或图片；`hydrateAssets` 遇到缺图会保留引用，因此必须显式检查每张引用已补齐非空 data，不能仅以补齐函数返回成功为依据。

### 4. 失败与生命周期

- 空选择禁用入口且工具层拒绝；摘要已归档或现读文档已归档、文档消失、读取失败、缺图、打包失败均整次停止，不下载部分包；错误标明受影响系统。
- 导出期间禁用当前列表的选择和源操作；处理范围固定为点击时快照。finally 释放忙碌态，选择保留以便重试；卸载取消在最终下载前检查 signal。
- 成功提示只能说明“已生成并发起下载”，不得把浏览器下载触发说成已落盘。进度用可访问状态消息；不承诺其他窗口与手机更新的跨系统事务快照。

### 5. 正常与边界例

同组 15 个带图片系统全选得到 1 个总 ZIP 和 15 个可单独导入的 ZIP；搜索子集仅导出匹配的选中系统。混选归档系统或其中一张图缺失时没有下载，原勾选仍保留；长名称与同名系统不会覆盖子包。

### 6. 验证

`npm run build` 后运行 `node scripts/verify-project-list-ui.mjs`：隔离 Web/Electron 检查 15 系统、总包与子包图片字节、profile/模板、真实覆盖/合并导入、名称边界、失败重试、防重入、顺序读取、零写事务及真实卸载取消；375/768/1440px 检查两处入口，CDP Space/Enter 触发原生控件，读取实际下载文件确认总包和子包可打开。另跑列表派生、image-store、加密包和归档格式回归。

### 7. 反例

错误：对每个系统调用一次单系统下载，或缺图后仍下载已成功系统的部分备份；整体截断文件名使长项目名挤掉系统名。正确：全部系统完成且图片完整后一次下载，分别限制名称段长度，失败保留选择。

## 数据包合并导入

- 图片 ID 相同不等于图片字节存在。生产合并入口调用 `importDataPackage` / `importEncryptedDataPackage` 时须传入目标 `projectId`。`mergeImages` 用内联 `data` 或 `resolveImageData(projectId, existingImage)` 查询独立图片表；只有现有引用无字节且包内有字节时才补图。
- 补图只更新字节，保留本地备注、文件名、时间及检查项设置；已有图片不覆盖，重复导入不增加引用。读取图片表失败须使导入失败，不能按缺图处理，也不能保存部分合并结果。
- `npm run verify:merge-import` 在 Web/Electron 覆盖普通 ZIP、加密包、内联图片、同 ID 空引用补图、保留已有图片、重复导入、重连后解码及读取失败时目标库不变。真实恢复包须从列表合并入口验证数量、原检查项归属、结构和已有字节不变，并在独立进程重启后确认补图实际显示。

## 存储操作超时与报错采集

- `db.ts` 普通路径用 `withTimeout` 包裹 `openDB` 与事务；`addImageToProject` 是必须区分真实提交的例外：120 秒时请求 abort，以实际 oncomplete/onabort 结算，trackWrite 持续到真实终态，迟到 complete 仍是成功。不得用包装 Promise 超时推断图片没有保存。
- **整份项目文档的读写（`loadProject`/`saveProject`/自检）用 `DB_DOC_TIMEOUT_MS`（较宽）**：文档内联 Base64，百 MB 级序列化在普通事务超时内完不成；超时只 reject Promise（底层事务仍在跑），会制造假失败。
- **“静默失败会丢数据”的路径必须用 `reportCriticalError`（记录 + 弹 Toast），不得只 `console.error`**：项目自动保存失败、退出时 flush 失败均属此类；手机局域网上传落库失败至少 `recordError`。
- **项目读取失败时绝不允许用空白文档顶替并进入可保存状态**（`AppContext` 保持 `loadedRef=false`）：否则 debounce 保存会把空文档写回去，直接清空真实项目。
- 全局报错采集统一走 `src/utils/errorLog.ts`：`main.tsx` 开场 `installGlobalErrorHandlers()`，`App` 用 `setErrorNotifier` 接入 Toast（仅未捕获错误弹窗）。`recordError` 只写 localStorage 环形缓冲（不弹窗，避免与组件 catch 重复）。设计新存储失败分支时，优先在 db 层 `recordError` 以保证进诊断包。

## 异常文档与只读诊断契约

### 1. 范围与触发

适用于 `db.ts` 图片迁移、图片对账及 `errorLog.ts` 诊断导出；避免把不可读取解释为成功或恢复。

### 2. 接口

- `getDamagedProjectDiagnostics(projectIds: string[]): Promise<DamagedProjectDiagnostics[]>`
- `listDiagnosticProjectGroups()`：仅从摘要与分组 store 读取，不调用修复或迁移。
- `reconcileProjectImages(projectId)`：成功返回差集；不存在、文档无效或读取失败时 reject。

### 3. 数据契约

诊断 `damagedProjects[]` 仅含 projectId、images、migration；images 使用 `by_project.count(id)`，不读取图片字节。`images.status=ok` 才有数字 count（可为 0），其他状态 count=null。migration 只输出相关 ID 的 completed/damaged 布尔值，不附整个 localStorage。诊断打开不指定版本，onupgradeneeded 中止建库；事务 readonly，超时/abort 释放连接，迟到连接关闭。

### 4. 校验与错误矩阵

- 无数据库：images missing；缺 store/索引：unsupported；打开/统计/超时失败：error。
- 迁移状态无值：missing；JSON 或数组元素非法：invalid；localStorage 读取抛错：error。
- null、非对象或不可遍历的 assets/items/images：不迁移、不对账成功。
- 已知 damaged（状态或最近自检）必须从完成判定中排除，进度读取和实际迁移使用同一过滤逻辑，避免界面仍显示全部完成并禁用处理按钮；诊断保留原始矛盾状态。force 可重试 damaged。get 返回 undefined 视为未命中，与 null 分开。

### 5. 正常与异常例

正常关联记录返回 `{status:'ok',count:1}`；无关联返回 `{status:'ok',count:0}`；读取失败返回 `{status:'error',count:null,error:...}`，后续 ID 继续。失败不删除图、不覆盖文档、不生成伪摘要。

### 6. 必须验证

运行 `node scripts/verify-null-record-diagnosis.mjs`：隔离 Chrome/Electron 原生 IDB 正常路径，加受控 null/error/timeout 模拟；检查零字节读取、零用户数据写入、版本不变、失败保留原记录、旧 completed 重检与有效项目继续。模拟不是远程损坏复现。

### 7. 错误与正确

错误：`if (!raw) resolve({missing:[],orphans:[]})`，把无法判断伪装为一致。正确：先校验文档，无法检查则 reject；关联 count 只证明索引记录数量，不等于可恢复图片数量。

## 局域网采集名称与范围

- `buildGroupSnapshot` 按 groupId 读取 `loadProjectGroup`，真实组的 `projectName` 为权威，启动标题不得盖住最新名称；独立系统按当前系统元数据回退，缺组只展示、不造组。显式 systemIds 和原上传目标保持不变。
- 工作台 `onProjectSaved` 与列表 `onProjectMetadataSaved` 均在实际保存后调用 App 的 `scheduleRebuild`；列表回调只刷新采集快照，不重挂载列表。不可依赖退出工作台时的 400ms 重建碰巧覆盖稍后的改名。
- 未启动时跟随当前工作台，已启动时保持采集范围；构建代际及活动组身份拒绝过期结果。`handleStatusChange` 只有 running 真正变化才作废构建；对话框初始化重复报告 false 不能取消首次快照。
- 验证：`node scripts/verify-lan-group-snapshot.mjs` 覆盖权威组名/空名/独立/缺组与读取失败；`verify-lan-upload-ui.mjs --lifecycle` 覆盖工作台和列表改名后同一手机会话更新；`verify-project-list-ui.mjs` 覆盖组级/系统级启动和搜索不裁剪采集范围。

## 已归档系统与存储提醒

库内事务、标记格式与编排顺序见 [数据库规范·归档与恢复事务](../backend/database-guidelines.md)。前端这侧的约束：

- **标记透传**：`archive` 字段随文档与摘要流转，工作台 `AppContext.buildDocument` 不携带它；不要依赖内存态维护标记，数据层在写事务内以库为准兜底。
- **整体只读**：已归档系统不进工作台。入口各自拦截——`AppProvider.onArchivedOpen` 让 App 回列表并提示（覆盖 `#/project/<id>` 直开）；`MobileCollector` 拒绝采集；`MobileProjectList` 与 `lanGroupSnapshot.buildGroupSnapshot` 过滤已归档；列表禁用打开/导入/导出/压缩/手机采集，组级采集跳过已归档系统。新增打开或写入入口时同样要拦。
- **归档目标**：`archiveTarget.ts` —— Web 用 `showDirectoryPicker` 目录句柄，桌面经 preload `window.evidenceArchive`（主进程 `archive:*` IPC，渲染进程只持一次性 `targetId`，文件名净化，partial → sync → rename）。不支持目录选择的浏览器不提供归档，绝不退化为下载到 C 盘再删本地。
- **提醒**：`storageReminder.evaluateReminder` 是纯函数（占用/磁盘剩余/久未修改三类，稍后提醒期间仅紧急线仍显示），输入缺失不误报；阈值存 localStorage。Web 磁盘剩余来自 `start-server.ps1` 的 `GET /api/control/disk-free`（loopback + 控制标识头），开发服务器/旧脚本返回非 JSON 时按未知处理。
- **占用统计**：`storageStats.computeStorageStats` 只读摘要 + 游标累加，按 `updatedAt`、归档状态与 `countProjectImages` 条数校验 localStorage 缓存，任一变化即重算（归档/恢复不改 `updatedAt`，靠归档状态与条数失效）；已删除系统的缓存在下次统计时清理。
- **持久存储**：`main.tsx` 启动时 `requestPersistence()`，存储设置用 `getPersistenceState()` 只查询不重复申请。
- **验证**：`verify:storage-reminder`、`verify:storage-stats`、`verify-lan-group-snapshot.mjs`（已归档排除），界面双端 `npm run build` 后 `verify:archive-ui`。

## 独立目录备份与恢复状态

- `backupConfig.ts` 保存独立库身份与 manual/auto 配置，默认手动；Web 目录句柄放独立控制库，桌面偏好经主进程固定目录及 revision CAS 保存。选择目录不等于启用自动，权限取消或保存失败不得显示已启用。
- `backupService.ts` 共用手动/自动执行器；源事务真正提交后由 `pendingWrites.ts` 的成功写入订阅广播 dirty，不为每次编辑重新读取全库图片。副本文件提交不能再广播为源保存；自动队列每项之间复核模式与 revision，关闭后仅安全完成当前项，手动任务继续。
- 正在提交的副本经 `trackWrite`，`useBackupLifecycle` 另外保护整个备份作业和自动模式的未备份变更。确认关闭/重启后立即同步放行状态；关闭被取消须经正式 preload 通知恢复调度和提醒，不能遗留已放行标记。
- `restoreBackup()` 对系统采用 projects/summaries/images/projectGroups/settings 同事务的只增不覆盖恢复：已有系统默认跳过，组或图片身份冲突中止；任一写入失败全部回滚。库级副本可独立恢复空组、实际默认预设及引导记录；已有设置保留。恢复完成后只读复核历史标记，读取失败不伪称数据库回滚。
- `StorageStartupGuard` 检测的是浏览器引擎恢复之后的历史空库，不是 Web 物理清库前保护。桌面损坏启动进入专用恢复窗口，由正式 dataLocation 切到新目录后才打开 IndexedDB；不能先创建普通工作台或复制损坏库。

## 工作台响应式 UI 状态

`WorkspaceLayout` 独立持有媒体查询、导航开关与焦点/inert 生命周期；只包装原工具栏回调，不迁移 AppContent 的 LAN/保存职责。单 Sidebar 实例跨断点保留草稿和 `sidebar-width`，新增或重命名的未确认输入不得因切宽度被 blur 自动提交。具体布局、内层确认独立焦点和回归命令见 [组件规范](./component-guidelines.md#工作台窄屏布局与模态生命周期)。

## 局部与派生状态

- 仅由一个视图使用的输入、弹窗、loading、错误消息、Set 选择状态保留在该组件中；如 `ProjectList.tsx`。
- 可由已有 state 推导的列表/当前项不重复存储，使用 `useMemo` 或 reducer helper，如 `LanMobileCollector.tsx` 的 `visibleAssets` 与 `appReducer.ts` 的 `getAssetsForCategory`。

## 避免

- 不要引入新的全局状态库或服务器状态库来包装现有 Context/IndexedDB 流程。
- 不要在 reducer 中执行 IndexedDB、fetch、随机异步操作或修改输入对象。
- 不要在数据尚未加载时写入，也不要绕过队列导致旧保存覆盖新保存。
