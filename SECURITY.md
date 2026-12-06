# Security & Privacy Policy / 安全与隐私说明

## Zero Telemetry & Zero Unauthorized Upload / 零遥测、绝不上传任何信息

**Extra Model (`antigravity-extra-model`)** is 100% local-first and open source:

- **No telemetry or analytics**: This plugin contains **no** analytics, crash reporting, update-check beacons, or hidden external requests.
- **Strict outbound target**: The only outbound network requests made by the server (`src/providers.ts`) are direct HTTP(S) calls to the exact `Base URL` you explicitly configure for your own providers (during `Test`, `Fetch Models`, or `call_extra_model`).
- **UI sandbox isolation**: The MCP App UI (`ui/app.html`) runs inside Antigravity's sandboxed iframe under the default strict CSP (`default-src 'none'`) with zero external script/connect domains. It communicates exclusively with your local Stdio MCP process.
- **API key isolation (`visibility: ["app"]`)**:
  - Keys are stored locally in `${PLUGIN_DATA}/providers.json` (with `0o600` file permissions where supported) or read from your local environment variables (`apiKeyEnv`).
  - Provider CRUD, connectivity tests, and `/models` fetches are registered as `app`-only tools hidden from the LLM.
  - `list_extra_models` strips URL query parameters and credentials and never returns API keys. Error messages returned from upstream HTTP calls redact the configured secret before surfacing.

---

- **零遥测、零数据上传**：本插件**不包含**任何统计埋点、崩溃上报、自动联网检查或第三方服务器回传逻辑。所有网络请求仅由你本地 MCP 进程直连**你自己填写的 `Base URL`**。
- **前端严格沙箱**：配置面板运行在 Antigravity 默认最严 CSP（`default-src 'none'`）隔离 iframe 中，仅通过本地 Stdio MCP 通信，无法对外发包。
- **密钥不进模型上下文**：API Key 仅保存在本机 `${PLUGIN_DATA}/providers.json`（或环境变量），增删改与拉取模型列表使用仅 UI 可见的 `visibility: ["app"]` 工具，对 Gemini 不可见；错误日志也会自动对密钥脱敏。

## Reporting a Vulnerability / 漏洞反馈

- Please **do not** include real API keys, tokens, or private relay URLs in public GitHub Issues.
- If you discover a security bug (such as credential leakage or unsafe handling), please open a minimal sanitized issue or contact the maintainer privately via GitHub before public disclosure.
