# 额外模型 (`Extra Model`) — Antigravity 插件

[English](./README.md) | 简体中文

一个干净、纯本地运行的 **Google Antigravity** 官方规范插件（MCP App）：让你在不修改客户端本体、不触碰谷歌账号凭证的前提下，直接在 Antigravity 内置界面中配置自定义第三方模型 **URL 与 API Key**（支持 **OpenAI 兼容 / Anthropic 原生 / Gemini 原生**），自动拉取模型列表、逐个启停模型并设置 **模态能力** 与 **6 档推理强度**，并支持大型任务与 `/swarm` 智能协同调度。

---

## 核心特性

- **100% 原生插件与内置 UI（零宿主魔改）**  
  严格基于 Antigravity 官方插件与 **MCP Apps** 规范实现，直接在 **左侧边栏** 与 **右侧辅助面板 `+` 菜单** 中呈现 **Extra Model · 额外模型** 管理界面，自动适配明暗主题，支持 **简体中文 / English** 一键切换。
- **零孤儿进程 & 极低占用**  
  纯 Stdio MCP 服务由 Antigravity Language Server 托管生命周期，监听 `stdin` 关闭与退出信号自动退出，无后台常驻 HTTP 守护进程。
- **本地密钥严格隔离**  
  API Key 仅保存在 Antigravity 的本地数据目录 `${PLUGIN_DATA}/providers.json`（或通过环境变量名读取）。增删改配置、测试连通性与拉取远端模型列表全部走 `visibility: ["app"]` 专用通道，**真实 Key 永远不会进入大模型对话上下文**。
- **自动拉取模型、多模态管控与 6 档推理强度**  
  支持一键拉取远端 `/models` 与手动添加模型、逐个开关启停、标注模态能力（`文本`、`视觉`、`推理`、`工具`、`长文本`、`生图`），并为推理模型提供 6 档思考强度（`智能/默认`、`关`、`低`、`中`、`高`、`超高`），自动透传 OpenAI `reasoning_effort`、Anthropic `thinking.budget_tokens` 与 Gemini `thinkingConfig.thinkingBudget`。
- **智能协同与 `/swarm` 原生集成**  
  内置常驻协同规则（`rules/AGENTS.md`）与专用子代理（`agents/extra-model-worker.md`），并在界面顶栏提供一键切换的 **调度策略**：
  - **智能协同（Auto）**：遇到多文件架构设计、复杂重构、高风险审查、疑难排错及 `/swarm` 多智能体编排时，自动将已启用模型作为异构子代理/Swarm 角色协同调用；模型档位设为 `智能/默认` 时按难度自适应选择 `low`/`medium`/`high`/`xhigh`。
  - **仅手动（Manual）**：仅在你明确点名时才调用第三方 API，随时控费。

---

## 环境要求

- **Google Antigravity**（桌面端、IDE 或 `agy` CLI）
- **Node.js 20+**（确保 `node` 在系统 `PATH` 中可用）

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

## 打包 GitHub Release（给仓库维护者）

```bash
npm run build
npm test
npm run package-release
```

执行后会在 `release/` 目录生成可直接解压即用的 `extra-model-v<版本号>.zip`（不含 `node_modules` 和本地密钥），直接上传到 GitHub Releases 即可大幅降低用户手动安装门槛。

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
└── tests/                         # 端到端协议、密钥隔离与退出防孤儿测试
```

## 合规与安全说明

- **符合 Google Antigravity 服务条款**：本插件仅使用 Antigravity 官方开放的 **Plugins、MCP Apps、Skills、Rules 与 Custom Agents** 扩展机制，**不修改宿主客户端程序、不提取谷歌 OAuth 令牌、不将 Antigravity 反代给外部循环**。你在插件中接入第三方模型服务商时，请自行遵守对应第三方服务商的使用条款。
- **源码与密钥物理隔离**：个人配置保存在 Antigravity 的 `${PLUGIN_DATA}` 目录，且 `.gitignore` 已排除 `providers.json`、`data/` 与 `.env*`，可放心开源推送至 GitHub。

## 开源协议

[MIT](./LICENSE)
