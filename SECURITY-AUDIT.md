# 代码安全审查报告

> 审查对象：`knowledge-base`（Tauri v2 桌面应用，React 19 + Rust）
> 审查版本：`3.9.0`（commit `1aa10e3c`）
> 审查范围：前端 `src/`、后端 `src-tauri/src/`、权限 `capabilities/`、配置 `tauri.conf.json`
> 审查方式：静态代码审查（覆盖命令执行、路径遍历、敏感信息、网络请求、反序列化、权限、加密、信息泄露、SQL 注入、IPC 校验 10 类）

## 总体评价

这是一款**安全工程做得相当扎实**的应用。代码中可见大量主动的安全设计：专门的 SSRF 防护模块 `url_safety.rs` 与逐跳重定向复校验、常量时间 token 比较、AES-256-GCM + Argon2id、SQL 全面参数化、敏感字段加密落库、跨平台路径逃逸防护。真正的高危问题较少，多数发现属于「深度防御不足 / 权限设计权衡」性质。

**本次改造已彻底移除自动更新功能**，因此原报告中与更新下载链路相关的 M-3（移动端更新 URL 校验弱）已随功能删除而不复存在。

---

## 一、高危（High）

### H-1. 插件清单安装 = 任意命令执行（设计性 RCE）

- **证据**
  - `src-tauri/src/commands/mcp.rs:561-573` `plugin_install_from_manifest` 直接接收前端 `manifest_json: String` 并落库
  - `src-tauri/src/commands/mcp.rs:577-591` `plugin_install_from_file` 读取任意路径清单文件
  - `src-tauri/src/services/plugin.rs:62-96` `manifest_to_input` 解析后把 `command/args/env` 原样填入 `McpServerInput`
  - `src-tauri/src/services/mcp_client.rs:53-65` `tokio::process::Command::new(&server.command)` + `args()` + `env()` 执行
- **潜在影响**：诱导用户导入恶意 `kb-plugin.json`，即以应用权限执行任意命令（供应链/社会工程型 RCE）。
- **修复建议**
  1. 安装清单时展示 `command + args` 全文，要求用户原生对话框显式确认。
  2. 对 `command` 做白名单（`node`/`python`/`deno`），拒绝绝对路径与 shell 解释器。
  3. 对清单做签名校验或至少展示 SHA-256 指纹。
  4. 过滤 `env` 中的 `PATH`/`NODE_OPTIONS`/`DYLD_*` 等危险变量（`mcp_client.rs:63-65` 目前照单全收）。

### H-2. IPC 文件读写命令缺少路径校验

- **证据**
  - `src-tauri/src/commands/system.rs:134-137` `write_text_file(path, content)` → `std::fs::write`，零校验
  - `src-tauri/src/commands/system.rs:171-177` `write_binary_file(path, base64_data)` → 任意二进制写入
  - `src-tauri/src/commands/system.rs:148-160` `read_text_file(path)` → 任意路径读取（仅限 32MB）
  - `src-tauri/src/commands/system.rs:252-254` `path_exists(path)` → 任意路径探测
  - `src-tauri/src/commands/export.rs:181-191` `export_png_to_file(target_path, ...)`
  - `src-tauri/src/commands/source_file.rs:28,37` `read_file_as_base64` / `convert_doc_to_docx_base64`
- **潜在影响**：在前端存在 XSS（如恶意笔记/剪藏内容注入）的前提下，可读写任意文件、覆盖启动项/DLL、外传敏感文件。
- **设计权衡说明**：这些命令的注释明确「路径由用户在原生 Save/Open 对话框中选定」。在 Tauri 威胁模型中信任自身 WebView 内容，若 CSP 足够严格（`script-src 'self'`），实际风险前提是前端被注入。因此属「深度防御不足」而非可直接利用的漏洞。
- **修复建议**
  1. 将上述命令收口：用一次性 token 关联「对话框选择结果」与「写入命令」，而非信任前端回传的裸路径字符串。
  2. 对写入类命令限制允许根目录与扩展名，`canonicalize` 后做前缀判断，拒绝 `..` 逃逸。
  3. 参照已有 `asset_path::rel_to_abs`（`system.rs:19`）的防护模式推广。

---

## 二、中危（Medium）

### M-1. 权限配置过宽：`opener` 任意路径 / 任意 URL 打开

- **证据**：`src-tauri/capabilities/default.json:22-29` `opener:allow-open-path` 为 `path: "**"`、`opener:allow-open-url` 允许 `http://**` 与 `https://**`；`capabilities/mobile.json:12-15` 同样放开全 URL。
- **设计权衡**：全路径打开是为支持「文件关联打开任意 md 文件」「导出到用户选定目录」，收敛会破坏核心功能。
- **修复建议**：路径收敛到业务目录白名单；URL 限制 https 且经 `url_safety::validate_url` 校验。注意未发现 `shell:allow-execute`、未发现 `fs` 全目录、未发现 `http` 任意域名，整体克制。

### M-2. 外链图片本地化疑似 SSRF 缺口

- **证据**：`src-tauri/src/services/import_attachments.rs:774-778` 用 `with_system_proxy(Client::builder())` 构建默认跟随重定向的 client；`:900-912` `client.get(url).send()`，URL 来自笔记正文，未经 `url_safety::validate_url` 校验。对比正确实现 `web_clip.rs:124-126,140-186` 与 `http_client.rs:104-122`（`shared_guarded` 逐跳复校验）。
- **潜在影响**：打开含恶意图片的笔记可借应用请求内网/云元数据（`169.254.169.254`），造成 SSRF 探测；下载结果仅存为图片资产不执行，危害受限。
- **修复建议**：改用 `http_client::shared_guarded()`，下载前调用 `url_safety::validate_url`，对重定向逐跳复校验（复用 `web_clip::fetch_html` 模式）。

### M-4. 本地敏感数据加密密钥派生强度依赖主机名

- **证据**：`src-tauri/src/crypto.rs:22-38` `APP_SALT` 硬编码 + `derive_key() = sha256(hostname || APP_SALT)`；`:99-108` `encrypt_field` 用于 `ai_models.api_key` / `asr.api_key`；`services/sync.rs:1048-1064` WebDAV 密码加密入库。
- **设计权衡**：`crypto.rs:6-9` 已声明威胁模型为「防跨机明文泄漏、不防本机逆向」。
- **修复建议**：改用 OS 密钥环（Windows Credential Manager / Keychain / libsecret）存主密钥，或引入用户主口令 + Argon2 派生（可复用 Vault 的 `derive_user_key`）。

### M-5. 配置分享 PIN 强度偏弱（代码已自述）

- **证据**：`src/lib/configCrypto.ts:4-11,19` 注释明确「单台 GPU 约 1-10 秒可爆 6 位数字 PIN」；PBKDF2-SHA256 100k + AES-GCM 实现本身正确。
- **修复建议**：提高迭代次数、强制 ≥8 位混合熵、或改用非对称加密 + 带外传递密钥。

---

## 三、低危（Low）

| 编号 | 风险点 | 结论 / 建议 |
|---|---|---|
| L-1 | 硬编码 `pubkey` / `APP_SALT` | **已核查无实质问题**：`pubkey` 是 minisign 公钥（公开可分发），全局无硬编码私钥 / 真实 `sk-` 密钥 / AK/SK / `.env` |
| L-2 | SQL 注入 | **未发现**：全部动态 SQL 走 `?N` 占位符；`database/dataset_query.rs:46-247` 对 AI 生成查询计划做列白名单校验 |
| L-3 | `unsafe` 代码块 | 均为 FFI 互操作（PDFium / macOS OCR / JNI / Win32 消息），无用户可控裸指针运算 |
| L-4 | 错误信息回传内部路径 | 大量 `map_err(\|e\| e.to_string())` 会回传 OS 错误与绝对路径；建议统一错误码 + 服务端日志 |
| L-5 | CSP `connect-src` 较宽 | `tauri.conf.json:29` 允许 `http://localhost:*` 与 `https://*`；为兼容用户自填 AI/WebDAV 端点，收敛需谨慎 |

---

## 四、10 类风险逐项核查结论

| # | 风险类别 | 结论 |
|---|---|---|
| 1 | 命令注入 / 任意进程执行 | **H-1**（插件/MCP 任意命令）；其余 PowerShell/LibreOffice/ffmpeg 调用均为 `.arg()` 传参，风险低 |
| 2 | 路径遍历 | **H-2**（路径类 IPC 命令零校验）；`safe_filename.rs` 与 `asset_path` 防护正确 |
| 3 | 硬编码密钥/令牌/密码 | **未发现真实密钥** |
| 4 | 不安全网络请求 / SSRF | **M-2**（图片下载绕过 SSRF）；未发现 `danger_accept_invalid_certs`；`web_clip` 防护完善 |
| 5 | 反序列化 / unsafe | 无高危 |
| 6 | Tauri 权限过宽 | **M-1**（opener 通配）；无 `shell:allow-execute` / `fs` 全目录 / `http` 乱域名 |
| 7 | 加密实现问题 | **M-4**（主机名派生）、**M-5**（弱 PIN）；Vault 用 Argon2id + AES-GCM 规范 |
| 8 | 敏感数据泄露 | 低危 L-4 |
| 9 | SQL 注入 | **未发现** |
| 10 | IPC 输入校验 | **H-2**、**H-1** 为最值得加固的面 |

---

## 五、修复优先级

1. **立即处理**：H-1（插件命令确认 + 白名单）、H-2（路径类命令统一收口校验）
2. **尽快处理**：M-2（图片下载纳入 SSRF 防护）
3. **规划处理**：M-1（capability 收敛）、M-4（密钥环）、M-5（PIN 强度）、L-4/L-5（错误与 CSP 收敛）

> 说明：本报告为静态审查结论，H-1/H-2 等关键项建议补充动态验证（PoC）确认可利用性后再实施对应加固。涉及功能权衡的项（M-1/L-5 等）未在本次便携版改造中强行收窄，以免破坏「打开任意本地文件 / 自定义 AI 与同步端点」等核心功能。
