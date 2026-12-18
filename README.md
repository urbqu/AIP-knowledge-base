# Knowledge Base

本地知识库桌面应用 - 全文搜索、双向链接、知识图谱

基于 Tauri 2.x 构建的桌面应用。

## 开发

```bash
pnpm install
pnpm tauri dev
```

## 构建

```bash
pnpm tauri build
```

## 便携版（免安装 / 无自动更新）

本分支为**便携版**：已彻底移除自动更新（`tauri-plugin-updater`、更新下载与验签、update.json 发布链路），应用启动后不会联网检查或下载更新包。

打包绿色便携 zip（Windows）：

```bash
# 前置：Rust MSVC 工具链 + Visual Studio C++ 构建工具 + pnpm 9
pnpm build:portable
# 产物：dist-portable/KnowledgeBase-<版本>-windows-x64-portable.zip
```

解压即用，无需安装。exe 同级的空文件 `portable.txt` 会启用便携模式：所有笔记、附件、数据库都保存在 exe 同级的 `data/` 目录，不写系统 AppData，整体复制文件夹即可带走全部数据。删除 `portable.txt` 可恢复默认数据目录。

> 运行需系统预装 WebView2 运行时（Win11 自带，Win10 可到微软官网免费安装）。

安全审查结论见 [SECURITY-AUDIT.md](SECURITY-AUDIT.md)。

## 许可证（License）

本项目采用 **AGPL-3.0** 开源协议。
