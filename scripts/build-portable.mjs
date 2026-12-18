#!/usr/bin/env node
/**
 * 便携版（绿色免安装）打包脚本
 *
 * 产物：dist-portable/KnowledgeBase-<版本>-windows-x64-portable.zip
 *
 * 原理：
 * - 应用本身已内置便携模式（src-tauri/src/services/data_dir.rs::detect_portable_data_dir）：
 *   只要 exe 同级存在空的 portable.txt 哨兵文件，数据目录就绑死在 exe 同级的 data/，
 *   完全不写 C 盘 AppData，拔掉 U 盘即可带走全部笔记与附件。
 * - Tauri v2 没有官方 "portable" bundle target，便携版 = 构建后的可运行文件树 + portable.txt + zip。
 *
 * 前置条件（Windows）：
 * 1. Rust 工具链（rustup，MSVC toolchain）
 * 2. Visual Studio C++ 构建工具
 * 3. pnpm 9（corepack enable 或 npm i -g pnpm）
 * 4. 目标机器需预装 WebView2 运行时（Win11 自带，Win10 多数已装）
 *
 * 用法：node scripts/build-portable.mjs
 *       node scripts/build-portable.mjs --skip-build   （只重新打包已构建好的 target/release）
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TAURI_DIR = path.join(ROOT, "src-tauri");
const RELEASE_DIR = path.join(TAURI_DIR, "target", "release");
const DIST_DIR = path.join(ROOT, "dist-portable");
const SKIP_BUILD = process.argv.includes("--skip-build");

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const VERSION = pkg.version;
const BUNDLE_NAME = `KnowledgeBase-${VERSION}-windows-x64-portable`;
const STAGE_DIR = path.join(DIST_DIR, BUNDLE_NAME);

function run(cmd, args, opts = {}) {
  console.log(`\n> ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: "inherit",
    shell: process.platform === "win32",
    ...opts,
  });
  if (r.status !== 0) {
    throw new Error(`命令执行失败（退出码 ${r.status}）：${cmd} ${args.join(" ")}`);
  }
}

function copyIfExists(src, dest) {
  if (!fs.existsSync(src)) return false;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true, force: true });
  return true;
}

console.log(`=== 构建知识库便携版 v${VERSION} ===`);

// 1. 完整构建（跳过 NSIS 安装包封装，只产出裸可运行文件树）
if (!SKIP_BUILD) {
  run("pnpm", ["install", "--frozen-lockfile"]);
  run("pnpm", ["build:mcp"]); // 生成 src-tauri/binaries/kb-mcp-<triple>.exe
  // --bundles none：只编译主程序并复制 externalBin / resources 到 target/release，不打 NSIS
  run("pnpm", ["tauri", "build", "--bundles", "none"]);
}

// 2. 准备暂存目录
fs.rmSync(DIST_DIR, { recursive: true, force: true });
fs.mkdirSync(STAGE_DIR, { recursive: true });

// 3. 收集可运行文件树
const exeName = "KnowledgeBase.exe";
if (!copyIfExists(path.join(RELEASE_DIR, exeName), path.join(STAGE_DIR, exeName))) {
  throw new Error(`找不到主程序 ${path.join(RELEASE_DIR, exeName)}，请先完成构建`);
}

// kb-mcp sidecar（Tauri 构建后去掉 triple 后缀放在 exe 同级）
let copiedSidecar = copyIfExists(
  path.join(RELEASE_DIR, "kb-mcp.exe"),
  path.join(STAGE_DIR, "kb-mcp.exe"),
);
if (!copiedSidecar) {
  // 兼容带 triple 后缀的命名
  const found = fs
    .readdirSync(RELEASE_DIR)
    .find((f) => /^kb-mcp-.*\.exe$/.test(f));
  if (found) {
    copyIfExists(path.join(RELEASE_DIR, found), path.join(STAGE_DIR, "kb-mcp.exe"));
    copiedSidecar = true;
  }
}
if (!copiedSidecar) {
  console.warn("[警告] 未找到 kb-mcp.exe，MCP 外部服务器功能可能不可用");
}

// 资源目录：tauri.conf.json 里声明的是 resources/pdfium/* 与 resources/ocr/*，
// 构建后原样落在 release/resources/ 下（含 pdfium、ocr 两个子目录）。
// 保留 pdfium/ocr 两个顶层路径作为兜底，兼容资源被平铺的 Tauri 版本。
for (const res of ["resources", "pdfium", "ocr"]) {
  copyIfExists(path.join(RELEASE_DIR, res), path.join(STAGE_DIR, res));
}

// 4. 写入便携模式哨兵（空文件 —— 触发 data/ 绑死在 exe 同级）
fs.writeFileSync(path.join(STAGE_DIR, "portable.txt"), "", "utf8");

// 5. 便携版说明
fs.writeFileSync(
  path.join(STAGE_DIR, "使用说明.txt"),
  [
    "知识库 便携版（免安装）",
    "======================",
    "",
    "1. 将本文件夹整体解压到任意位置（U 盘 / 移动硬盘 / 本地目录均可）。",
    "2. 双击 KnowledgeBase.exe 启动，无需安装。",
    "3. 所有笔记、附件、数据库均保存在本文件夹下的 data/ 目录，不写系统 C 盘。",
    "4. 拷贝/备份时，整体复制本文件夹即可带走全部数据。",
    "5. 本版本已移除自动更新，不会联网检查或下载更新包。",
    "",
    "注意：运行需要系统已安装 WebView2 运行时（Win11 自带，Win10 可到微软官网免费安装）。",
    "若删除本目录下的 portable.txt，则恢复为默认在系统 AppData 存储数据。",
  ].join("\r\n"),
  "utf8",
);

// 6. 打 zip（Windows 用 PowerShell Compress-Archive，跨平台回退到 tar）
const zipPath = path.join(DIST_DIR, `${BUNDLE_NAME}.zip`);
if (process.platform === "win32") {
  run("powershell", [
    "-NoProfile",
    "-Command",
    `Compress-Archive -LiteralPath '${STAGE_DIR}' -DestinationPath '${zipPath}' -Force`,
  ]);
} else {
  run("tar", ["-a", "-c", "-f", zipPath, "-C", DIST_DIR, BUNDLE_NAME]);
}

console.log(`\n=== 便携版打包完成 ===\n${zipPath}`);
