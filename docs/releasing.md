# 构建与发布维护说明

本文面向项目维护者。以下 npm 命令在仓库根目录执行；发布工作流位于 `.github/workflows/release.yml`。

## 本地构建

```bash
npm run build
npm run preview
```

构建产物输出到 `dist/`。Vite 使用 `base: './'`，构建后的静态文件可以部署到子路径或本地静态服务器。

Windows 桌面版使用 Electron，当前发布目标为 x64 便携版 exe：

```bash
npm run desktop:pack
```

只验证 Electron 目录构建时使用：

```bash
npm run desktop:build
```

## 版本号约定

以仍有效的最近一次正式发布版本为基础递增，已撤回版本不作为新版本基线。当前 0.x 阶段按实际用户影响划分：

- 修复、小功能、此类功能追加和局部交互改善递增末位（patch），例如 `0.13.1 → 0.13.2`。
- 较大的功能更新或主要工作流程变化才评估次版本（minor）；新增独立模块、实现代码量或出现新功能本身不构成升次版本的理由。
- 不兼容变更或进入 1.0 等版本阶段调整需单独确认，并说明兼容性和升级影响。

## 发布流程

1. 按本次实际变化重写项目根目录的 `RELEASE-NOTES.md`。正文直接列出改动，不重复 Release 的版本标题，不使用装饰图标或固定分组模板；篇幅与改动量相称，仅在需要用户操作或有兼容性变化时补充说明。使用面向用户的说明，不沿用上一版本文案，不以提交标题代替；文件必须非空。
2. 同步 `package.json`、`package-lock.json` 和 `RELEASE-NOTES.md` 的版本，完成与改动相称的验证。功能追加默认覆盖 Web（含源码 .bat 和发行 ZIP 启动）与桌面端，除非用户明确限定范围；两端实际启动、失败分支和数据保留均须验收，不以其中一端通过代替另一端。
3. 提交并推送 main，再创建、推送一致的 `vX.Y.Z` 标签。不要覆盖已发布标签。

推送匹配 `v*` 的标签后（v0.9.0 及更早版本以 `picture-ocr-v*` 标签发布在原仓库 galact-byte/Web），GitHub Actions 自动安装依赖、构建 Web 和 Windows 桌面版，并创建或更新 GitHub Release：

- Web ZIP 包含 `dist/`、启动脚本、`README.md`、`RELEASE-NOTES.md` 和 `VERSION.txt`。
- Windows 附件为桌面便携版 exe，并附 `picture-ocr-update.json` 更新清单。
- Release 正文直接读取本次 `RELEASE-NOTES.md`，与 ZIP 内发布说明保持一致。

用户授权发布后执行完整流程；推送 main 和标签后汇报，不等待或轮询 Actions 构建结果，由用户查看。

## Web 与桌面更新资产及验证

更新源固定为 `galact-byte/picture_ocr` 的正式稳定 Release，不使用镜像。启动只检查一次；下载和重启安装均需用户主动操作。本地 Web 和桌面客户端共享更新入口。没有更新器的旧版须手动升级一次。

工作流在构建 EXE 后执行 `node scripts/generate-update-manifest.cjs vX.Y.Z`，从实际文件生成版本、文件名、字节数和 SHA-256。标签必须与 `package.json` 版本一致；清单与 EXE 一起上传到 workflow artifact 和 Release，不能只上传新版 EXE。Web ZIP 包含 `start-server.ps1`、`scripts/WebUpdate.cs`、启动器与 `dist`；工作流从最终 ZIP 生成 `picture-ocr-web-update.json`。两份清单随对应资产发布。

```bash
npm run verify:updates
npm run build
npm run verify:web-updates
node scripts/verify-web-updates-browser.mjs
node scripts/verify-web-updates-browser.mjs --zip
npm run verify:updates-ui
npm run verify:updates-portable
node scripts/verify-data-location-electron.mjs
```

- `verify:updates` 检查版本、固定源、下载/取消/损坏文件及安装门禁，并在 Windows 上真实执行 PowerShell 替换、锁等待、超时与回退。非 Windows 的助手测试会跳过，不构成 Windows 验证证据。
- `verify:updates-ui` 自动启动隔离可见 Chrome 并操作实际构建页面，也可用 `node scripts/verify-updates-browser.mjs --existing=9720` 连接已有隔离浏览器；更新桥为测试夹具，布局与键盘检查不能代替真实桌面安装。
- `verify:updates-portable` 在 `.trellis/.runtime/update-portable/` 打包并运行两个不同版本的隔离便携 EXE，复用本机 Electron，使用不压缩的测试夹具减少打包时间。经正式 main/preload 完成写入拦截、取消关窗恢复、下载校验、原位替换、重启及自选目录/项目/图片核对；测试传输不访问线上资产，生产入口没有测试 URL 或路径配置。

安装只替换 `PORTABLE_EXECUTABLE_FILE`，不修改数据目录。助手经独立隐藏控制台启动，兼容 Windows PowerShell 5.1，并等待旧进程正常退出；不得改为 Electron 直接 detached 启动 PowerShell。旧 EXE 保留为 `.previous-*.exe`，明确替换/启动失败时恢复旧版；不能据此保证识别所有后续业务故障。结果位于 `%APPDATA%/picture-ocr-updates/last-result.json`，启动诊断位于其对应运行子目录的 `helper.log`。

SHA-256 只用于完整性校验，不是代码签名。未实际发布并从正式资产升级前，不宣称线上跨版本更新已验证。

## 手动运行工作流

在 GitHub 仓库进入 **Actions → Build Picture OCR Release → Run workflow**，填写 release tag。

当前手动模式从默认分支读取源码、工作流和发布说明；它不等同于重新构建旧标签源码。需要重发既有版本时，先核对构建内容与目标标签、版本说明是否一致。
