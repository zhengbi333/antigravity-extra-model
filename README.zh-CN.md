# 额外模型 (`Extra Model`) — Antigravity 插件

[![CI](https://github.com/zhengbi333/antigravity-extra-model/actions/workflows/ci.yml/badge.svg)](https://github.com/zhengbi333/antigravity-extra-model/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/zhengbi333/antigravity-extra-model)](https://github.com/zhengbi333/antigravity-extra-model/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

[English](./README.md) | 简体中文

**这是什么？能干什么？**  
Google Antigravity 默认不支持直接填入你自己的第三方大模型 URL 和 Key（如 GPT、Claude、DeepSeek、OpenRouter 或本机 Ollama）。**额外模型 (Extra Model)** 用官方合规插件的方式解决这个问题：

- **直接在 Antigravity 内接入你自己的 URL 和 Key**：内置左侧边栏管理面板，支持填写自定义接口、一键拉取模型列表、逐个启停模型并设置模态与推理强度——不用登录任何第三方云账号、不魔改客户端、零数据上传。
- **把第三方模型变成你的外脑、子代理和 `/swarm` 协同队员**：由 Antigravity 原生 Agent 负责读写代码和跑终端，同时按需或智能自动将架构设计、代码审查、多模态识图、疑难排错和 `/swarm` 分工任务派发给你配置的第三方模型。
- *（定位说明：本插件严格遵守官方规范，不是强行替换客户端顶栏主模型下拉框的破解补丁，因此不会随客户端升级失效，也不会触发账号风控。）*

---

## 核心特性

- **100% 原生插件与内置 UI（零宿主魔改）**  
  严格基于 Antigravity 官方插件与 **MCP Apps** 规范实现，直接在 **左侧边栏** 与 **右侧辅助面板 `+` 菜单** 中呈现 **Extra Model · 额外模型** 管理界面，自动适配明暗主题，支持 **简体中文 / English** 一键切换。
- **零孤儿进程 & 极低占用**  
  纯 Stdio MCP 服务由 Antigravity Language Server 托管生命周期，监听 `stdin` 关闭与退出信号自动退出，无后台常驻 HTTP 守护进程。
- **本地密钥严格隔离 & 绝不静默上传任何信息**  
  插件**没有任何独立遥测、统计埋点或静默第三方上传代码**，仅将你明确发起的请求与主动附带的源码/图片/音频发往你选定的目标接口。API Key 仅保存在本机 `${PLUGIN_DATA}/providers.json`（或环境变量），增删改、测试连通性与拉取远端模型列表全部走 `visibility: ["app"]` 专用通道，**真实 Key 永远不会进入大模型对话上下文**。
- **自动拉取模型、生图/改图支持、视觉/音频多模态管控与 6 档推理强度**  
  支持一键拉取远端 `/models` 与手动添加模型、逐个开关启停、标注模态能力（`文本`、`视觉`、`音频`、`推理`、`工具`、`长文本`、`生图`），并为推理模型提供 6 档思考强度（`智能/默认`、`关`、`低`、`中`、`高`、`超高`）。支持通过 `imagePaths` 传入本地图片给 `视觉` 模型，通过按次传入的 `audioPaths` 向 `音频` 模型发送本地音频（OpenAI 协议支持 `wav`/`mp3`，Gemini 原生支持 `wav`/`mp3`/`ogg`/`flac`/`aac`/`m4a`/`webm`/`aiff` 等常见格式，具体编解码兼容性取决于上游模型）；识别到 `生图 (image_gen)` 模型（`gpt-image-*`、`dall-e-*`、`flux` 等）时自动路由到 `/images/generations` / `/images/edits` 并把图片落盘保存，避免巨量 Base64 塞爆对话上下文。
- **轻外壳零拷贝子代理协同与 `/swarm` 原生集成**  
  内置常驻协同规则（`rules/AGENTS.md`）与轻量专用子代理（`agents/extra-model-worker.md`，使用 `flash` 壳配合零拷贝 `filePaths` 直传本地源码，不浪费 Antigravity 输出 Token 抄写代码，核心思考全部交给你的第三方模型），顶栏一键切换 **调度策略**：
  - **智能协同（Auto）**：遇到多文件架构设计、复杂重构、高风险审查、疑难排错及 `/swarm` 协调者桥接交叉评审时，自动调度已启用的第三方模型；模型档位设为 `智能/默认` 时按难度自适应选择 `low`/`medium`/`high`/`xhigh`。
  - **仅手动（Manual）**：仅在你明确点名时才调用第三方 API，随时控费。
- **多轮会话记忆与全协议 Prompt Caching 加速**  
  `call_extra_model` 支持内存级 `sessionId` 多轮会话复用与零拷贝 `filePaths` 直传，多轮追问时自动保持前缀完全一致以命中上游提示词缓存；支持 OpenAI `prompt_cache_key`（按字段精准降级重试，避免误关缓存）与 OpenAI 渠道可选 `store: false`（适配 Codex / Cockpit Tools 等本地代理提示词缓存）、Anthropic 原生 `cache_control: { type: "ephemeral" }` 断点注入与 Gemini 隐式缓存统计，并在返回头直接回显 `cached` / `cache_write` Token 数。
- **默认流式响应（流式/非流式一键切换）& 可配最大超时等待**  
  全协议（OpenAI 兼容 / Anthropic / Gemini）**默认启用 SSE 流式响应**并由本地 MCP 无损拼接，大幅降低深度推理/长输出时中转站 504 断连概率；顶栏提供一键 **`流式 | 非流式`** 切换按钮（兼容仅支持非流式或特殊代理时自动回退）以及可配置的 **最大超时等待时间**（`5`–`3600` 秒，默认 `180` 秒）。
- **内置 Release 自检更新（可随时关闭）**  
  打开面板时默认每 12 小时纯只读查询一次 GitHub 公开 Release（0 后台常驻、绝不上传任何本地配置或密钥，可在面板内一键关闭）。发现新版本时自动亮红点，展示本次 Release 更新内容，并提供**一键复制给 Antigravity Agent 的升级指令**与随时可用的**一键自检**按钮。

---

## 后台长任务（v0.9+）
短任务仍用 `call_extra_model`。大型实现或预计超过 120 秒的任务，建议用 `submit_extra_model_job` 提交，按需指定 `timeoutSeconds`（如 900 秒，未传时沿用面板设置）。用 `get_extra_model_job` 等待状态（`waitSeconds` 最多 60 秒），完成后用 `get_extra_model_result` 获取结果，将 `nextOffset` 作为下一页 `offset` 直到返回 null。需要中止时用 `cancel_extra_model_job`。宿主超时不一定会发送取消信号。

同一 MCP 进程最多并行 4 个任务，并行请用不同会话 ID。任务 ID 可用于读取结果，请勿分享。结果仅存在内存中，单条最多 400 万 UTF-16 单元，最多保留 1 小时，达到 32 条时优先淘汰最早完成的记录。面板可手动刷新查看统计。更新后可关闭再启用插件，重载前请先取回结果，进程退出后任务与结果会丢失。

## 环境要求

- **Google Antigravity**（桌面端、IDE 或 `agy` CLI）
- **Node.js 20.3+**（确保 `node` 在系统 `PATH` 中可用）

---

## 安装方式

### 方式 1：让 Antigravity Agent 自动安装（最省心，推荐）

直接打开任意 Antigravity 对话窗口，把下面这段提示词复制发给 Agent：

```text
请帮我安装来自 https://github.com/zhengbi333/antigravity-extra-model 的 Antigravity 插件：
1. 优先从 https://github.com/zhengbi333/antigravity-extra-model/releases/latest 下载预构建压缩包（extra-model-v*.zip），并将其中的 `extra-model` 文件夹解压安装到 `~/.gemini/config/plugins/extra-model/`。
2. 如果无法直接下载 Release，请将 https://github.com/zhengbi333/antigravity-extra-model.git 克隆到临时目录，执行 `npm install && npm run build && npm run install-plugin` 完成构建和安装。
3. 安装后通过 `GetAllPlugins` 与 `RefreshMcpServers` 验证 `extra-model` 插件及 `extra-model_extra_model` MCP 服务已处于 READY 状态。
4. 全程不要修改任何 Antigravity 宿主程序文件或手改全局 config.json。
```

---

### 方式 2：手动安装

#### 方案 A — 从 GitHub Releases 零构建安装（最简单，无需 `npm install`）

由于发布包中的 `dist/server.mjs` 和 `dist/app.html` 已经打包成**零外部依赖的单文件产物**，手动安装**不需要**装任何依赖或执行编译：

1. 前往本仓库的 [Releases](https://github.com/zhengbi333/antigravity-extra-model/releases/latest) 页面，下载最新的 `extra-model-v*.zip`。
2. 解压，将里面的 `extra-model` 文件夹直接放到 Antigravity 插件目录：
   - **Windows**：`C:\Users\<你的用户名>\.gemini\config\plugins\extra-model`
   - **macOS / Linux**：`~/.gemini/config/plugins/extra-model`
3. （或者解压到任意位置后，Windows 运行 `.\install.ps1`、macOS/Linux 运行 `bash ./install.sh` 一键复制安装。）
4. 直接在 Antigravity 左侧边栏或辅助面板 `+` 菜单中打开 **Extra Model · 额外模型** 即可使用（无需重启客户端）。

#### 方案 B — 从源码构建安装

```bash
git clone https://github.com/zhengbi333/antigravity-extra-model.git extra_model
cd extra_model
npm install
npm run build
npm test
npm run install-plugin
```

*（克隆后也可以在 Windows 直接运行 `.\install.ps1`，或在 macOS / Linux 运行 `bash ./install.sh`，脚本会自动检测并完成构建与安装。）*

---

## 快速上手示例

1. **打开配置面板**：在 Antigravity 左侧边栏或右侧辅助面板 `+` 菜单点击 **Extra Model · 额外模型**，或在对话中说 `“打开额外模型配置面板”`。
2. **添加渠道与拉取模型**：点击预设（OpenAI 中转站 / DeepSeek / OpenRouter / Anthropic / Gemini / Ollama），填入你的 `Base URL` 与 `API Key`，点击 **保存并拉取模型**。
3. **启用模型与设定能力**：开启需要给 Gemini 调用的模型开关，按需点亮模态标签（`文本`、`视觉`、`音频`、`推理`、`工具` 等），点亮 `推理` 后可直接设置 6 档默认思考强度。
4. **日常对话与 `/swarm` 使用**：
   - `“查看当前已启用的额外模型和能力”`
   - `“用我配置的 GPT 模型以高推理强度审一下这个模块的架构”`
   - 在 **智能协同** 模式下开启 `/swarm`，Coordinator 会自动把已启用的第三方模型编排为异构协同角色；随时可在界面顶栏切换为 **仅手动** 来严格控费。

---

## 隐私与“绝不上传信息”承诺

- **零遥测、零统计、零后台上传**：整个仓库源码（`src/` 与 `ui/`）没有任何统计埋点、错误上报、自动联网检查或向开发者服务器发包的逻辑。
- **仅请求你配置的地址**：所有对外 HTTP 请求只发往你自己显式填写的 `Base URL`（详见 [src/providers.ts](./src/providers.ts)）。
- **前端沙箱 + 密钥隔离**：界面运行在 `default-src 'none'` 最严 CSP 沙箱内；增删改密钥的 `app_*` 工具对大模型完全不可见。完整说明见 [SECURITY.md](./SECURITY.md)。

---

## 打包 GitHub Release（给仓库维护者）

```bash
npm run build
npm test
npm run package-release
```

也可以直接推送版本 Tag（如 `git tag v0.4.0 && git push origin v0.4.0`），`.github/workflows/release.yml` 会自动构建、测试并打包发布 Release zip。

---

## 目录结构

```text
extra_model/
├── plugin.json                    # Antigravity 插件清单
├── mcp_config.json                # Stdio MCP 启动配置 (${PLUGIN_ROOT} / ${PLUGIN_DATA})
├── assets/logo.svg                # 插件图标
├── rules/AGENTS.md                # 常驻协同、自适应推理档位与 /swarm 编排规则
├── agents/extra-model-worker.md   # 内置第三方模型调度子代理
├── skills/extra-model/SKILL.md    # Extra Model 技能说明
├── src/                           # TypeScript MCP Server 与三协议客户端
├── ui/                            # 单文件打包的双语 MCP App 前端界面（中/英）
├── scripts/                       # build.mjs / install-plugin.mjs / package-release.mjs
├── install.ps1 / install.sh       # 跨平台一键安装脚本
├── tests/                         # 端到端协议、密钥隔离与退出防孤儿测试
├── SECURITY.md                    # 隐私与安全隔离说明
└── CONTRIBUTING.md                # 开源贡献指南
```

## Google Antigravity 服务条款合规说明

本插件仅使用 Antigravity 官方开放的 **Plugins、MCP Apps、Skills、Rules 与 Custom Agents** 扩展机制，**不修改宿主客户端程序、不提取谷歌 OAuth 令牌、不将 Antigravity 反代给外部循环**。你在插件中接入第三方模型服务商时，请自行遵守对应第三方服务商的使用条款。

## 开源协议

[MIT](./LICENSE)
