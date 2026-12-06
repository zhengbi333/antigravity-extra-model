# Security & Privacy Policy / 安全与隐私说明

## Zero Telemetry & Zero Unauthorized Upload / 零遥测、绝不上传任何信息

**Extra Model (`antigravity-extra-model`)** is 100% local-first and open source:

- **No telemetry or analytics**: This plugin contains **no** analytics, crash reporting, tracking beacons, or unauthorized data uploads.
- **Strict, transparent outbound targets**:
  1. `src/providers.ts`: Direct HTTP(S) calls to the exact `Base URL` you explicitly configure for your own providers (during `Test`, `Fetch Models`, or `call_extra_model`).
  2. `src/updater.ts` *(optional, opt-out in UI)*: When automatic update checks are enabled (default: once every 12 hours upon opening the panel) or when you click **Check Now**, a pure read-only `GET` request is sent to GitHub's public Releases API (`https://api.github.com/repos/zhengbi333/antigravity-extra-model/releases/latest`) to fetch the latest public release tag and release notes. It sends **zero** local config, API keys, user identifiers, or device metadata, and can be disabled completely in one click.
- **UI sandbox isolation**: The MCP App UI (`ui/app.html`) runs inside Antigravity's sandboxed iframe under the default strict CSP (`default-src 'none'`) with zero external script/connect domains. It communicates exclusively with your local Stdio MCP process.
- **API key isolation (`visibility: ["app"]`)**:
  - Keys are stored locally in `${PLUGIN_DATA}/providers.json` (with `0o600` file permissions where supported) or read from your local environment variables (`apiKeyEnv`).
  - Provider CRUD, connectivity tests, `/models` fetches, and update checks are registered as `app`-only tools hidden from the LLM.
  - `list_extra_models` strips URL query parameters and credentials and never returns API keys. Error messages returned from upstream HTTP calls redact the configured secret before surfacing.
  - Zero-copy `filePaths` attachment blocks the plugin data directory (`providers.json`), `.env*`, private keys, and credential files.

---

- **零遥测、绝不上传隐私数据**：本插件**不包含**任何统计埋点、崩溃上报或用户数据回传逻辑。
- **全部出站网络请求完全透明**：
  1. `src/providers.ts`：仅由本地 MCP 进程直连**你自己填写的 `Base URL`**（用于测试连接、拉取模型和调用模型）。
  2. `src/updater.ts` *（可在面板内一键关闭）*：仅当开启「每 12 小时自动检查新 Release」（或主动点击「一键自检」）时，向 GitHub 公开 Releases API 发一条纯只读 `GET` 请求以获取最新版本号与更新日志，**不附带任何本地配置、API Key、用户标识或设备信息**；关闭开关后完全不会发任何 GitHub 请求。
- **前端严格沙箱**：配置面板运行在 Antigravity 默认最严 CSP（`default-src 'none'`）隔离 iframe 中，仅通过本地 Stdio MCP 通信，无法对外发包。
- **密钥不进模型上下文**：API Key 仅保存在本机 `${PLUGIN_DATA}/providers.json`（或环境变量），增删改、拉取模型列表与更新自检使用仅 UI 可见的 `visibility: ["app"]` 工具，对 Gemini 不可见；错误日志自动脱敏，`filePaths` 直传亦强制拦截插件数据目录与 `.env`/私钥文件。

## Reporting a Vulnerability / 漏洞反馈

- Please **do not** include real API keys, tokens, or private relay URLs in public GitHub Issues.
- If you discover a security bug (such as credential leakage or unsafe handling), please open a minimal sanitized issue or contact the maintainer privately via GitHub before public disclosure.
