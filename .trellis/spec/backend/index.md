# 后端与本地宿主规范

本项目同时交付 Web ZIP 和 Electron。两者都有局域网临时采集服务，但项目数据仍由浏览器/渲染进程的 IndexedDB 持久化，没有云数据库或 ORM。

## 适用范围

- Web ZIP：`start-server.ps1`，Windows PowerShell 5.1 + 内嵌 .NET 异步网络帮助类；默认电脑来源固定 `http://127.0.0.1:51730/`。
- Electron：`electron/lanServer.cjs` 处理 HTTP，`electron/main.cjs` / preload 将保存任务交给渲染进程。
- [局域网上传恢复契约](./lan-upload.md)：修改上传、会话、控制轮询、保存回执和相关故障处理前必读。
- [Windows 便携客户端更新契约](./desktop-updates.md)：更新 IPC、固定发布源、清单、写入门禁、PowerShell 助手和真实打包验证；修改客户端更新或 Release 资产时必读。
- [数据目录与独立备份文件契约](./database-guidelines.md)：数据目录重连、迁移旧副本保留、库外副本格式/账本、备份 IPC 与原生文件轮换；修改相应模块前必读。
- 存储与 UI 继续遵守 [前端规范](../frontend/index.md)。

本目录旧的 directory/database/error/logging/quality 文档描述的是早期纯浏览器阶段；其中“没有本地服务”的表述不适用于现有 LAN 宿主。当前宿主范围以本索引及 `lan-upload.md` 为准，不因此引入云服务、数据库框架或运行时依赖。
