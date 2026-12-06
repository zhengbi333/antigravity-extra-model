# Extra Model (`额外模型`) — Antigravity Plugin

English | [简体中文](./README.zh-CN.md)

A clean, local-first **Google Antigravity** MCP App plugin that lets you connect your own third-party LLM endpoints (**OpenAI-compatible**, **Anthropic Native**, and **Gemini Native**), manage models & modalities in an in-app UI, control reasoning effort tiers, and collaborate seamlessly in large tasks and `/swarm` sessions—without patching Antigravity or touching Google credentials.

---

## Features

- **100% Native Plugin & MCP App UI (Zero Host Patching)**  
  Ships as a standard Antigravity plugin (`plugin.json` + Stdio MCP + `ui://` MCP App). Opens directly from the Antigravity **left sidebar** or **side-pane `+` menu** as **Extra Model · 额外模型**, automatically following light/dark themes and supporting **English / 简体中文** switching.
- **Clean Lifecycle (Zero Orphan Processes)**  
  Runs purely over Stdio managed by the Antigravity Language Server—exits automatically on `stdin` EOF/close or termination signals, with no background HTTP daemon.
- **Strict Local API Key Isolation**  
  API keys are saved locally inside `${PLUGIN_DATA}/providers.json` (or read from environment variables). All provider CRUD, connectivity checks, and `/models` fetches use `visibility: ["app"]` tools invisible to the LLM—**your raw API keys never enter the conversation context**.
- **Auto Model Discovery, Modalities & 6-Tier Reasoning Effort**  
  One-click `/models` discovery + manual model additions, per-model enable/disable switches, modality tags (`text`, `vision`, `reasoning`, `tools`, `long_context`, `image_gen`), and per-model reasoning effort tiers (`auto`, `none`, `low`, `medium`, `high`, `xhigh`) mapped across OpenAI, Anthropic (`thinking.budget_tokens`), and Gemini (`thinkingConfig.thinkingBudget`).
- **Smart Collaboration & `/swarm` Ready**  
  Includes an always-on orchestration rule (`rules/AGENTS.md`), a dedicated subagent (`agents/extra-model-worker.md`), and a one-click topbar toggle between:
  - **Auto (`智能协同`)**: Proactively delegates large architecture reviews, hard debugging, and `/swarm` heterogeneous worker roles to enabled extra models, choosing `low`/`medium`/`high`/`xhigh` dynamically when a model's tier is set to `auto`.
  - **Manual (`仅手动`)**: Calls third-party APIs only when you explicitly ask.

---

## Requirements

- **Google Antigravity** (Desktop App, IDE, or `agy` CLI)
- **Node.js 20+** (`node` available on `PATH`)

---

## Installation

### Method 1: Ask Antigravity Agent to Install Automatically (Recommended)

Open any Antigravity chat and paste the following prompt:

```text
Please install the Antigravity plugin from https://github.com/zhengbi333/antigravity-extra-model:
1. Download the latest prebuilt release zip (extra-model-v*.zip) from https://github.com/zhengbi333/antigravity-extra-model/releases/latest and extract its `extra-model` folder directly into `~/.gemini/config/plugins/extra-model/`.
2. If no release asset is accessible, clone https://github.com/zhengbi333/antigravity-extra-model.git into a temporary folder, run `npm install && npm run build && npm run install-plugin`, then verify via `GetAllPlugins` and `RefreshMcpServers` that `extra-model` and `extra-model_extra_model` are READY.
3. Do not modify any Antigravity host binaries or global config.json manually.
```

---

### Method 2: Manual Installation

#### Option A — Zero-Build Install from GitHub Releases (Simplest, No `npm install` Needed)

Because `dist/server.mjs` and `dist/app.html` are pre-bundled into standalone files with **zero runtime `node_modules`**, you do not need to install dependencies or build anything:

1. Download the latest `extra-model-v*.zip` from the repository's [Releases](https://github.com/zhengbi333/antigravity-extra-model/releases/latest) page.
2. Extract the `extra-model` folder directly into your Antigravity plugins directory:
   - **Windows**: `C:\Users\<YourUsername>\.gemini\config\plugins\extra-model`
   - **macOS / Linux**: `~/.gemini/config/plugins/extra-model`
3. (Or extract anywhere and run `./install.ps1` on Windows / `bash ./install.sh` on macOS & Linux.)
4. Open **Extra Model · 额外模型** from the Antigravity left sidebar or side-pane `+` menu.

#### Option B — Build & Install from Source

```bash
git clone https://github.com/zhengbi333/antigravity-extra-model.git extra_model
cd extra_model
npm install
npm run build
npm test
npm run install-plugin
```

*(Alternatively, run `.\install.ps1` on Windows or `bash ./install.sh` on macOS/Linux after cloning.)*

---

## Building a GitHub Release Zip (For Maintainers)

```bash
npm run build
npm test
npm run package-release
```

This generates `release/extra-model-v<version>.zip` containing only the clean runtime bundle (`plugin.json`, `mcp_config.json`, `dist/`, `assets/`, `skills/`, `rules/`, `agents/`, `README*.md`, `LICENSE`, and installer scripts). Upload that zip to your GitHub Release.

---

## Project Structure

```text
extra_model/
├── plugin.json                    # Antigravity plugin manifest
├── mcp_config.json                # Stdio MCP server config (${PLUGIN_ROOT} / ${PLUGIN_DATA})
├── assets/logo.svg                # Plugin icon
├── rules/AGENTS.md                # Always-on dispatch, adaptive reasoning & /swarm rules
├── agents/extra-model-worker.md   # Dedicated subagent worker for third-party model dispatch
├── skills/extra-model/SKILL.md    # Skill guide for Extra Model tools
├── src/                           # TypeScript MCP Server & OpenAI/Anthropic/Gemini clients
├── ui/                            # Self-contained bilingual MCP App UI (ZH / EN)
├── scripts/                       # build.mjs, install-plugin.mjs, package-release.mjs
├── install.ps1 / install.sh       # One-step manual installers
└── tests/                         # End-to-end MCP, protocol, key-isolation & EOF exit tests
```

## Policy & Security Notes

- **Google Antigravity Compliance**: This plugin runs strictly through Antigravity's official **Plugins, MCP Apps, Skills, Rules, and Custom Agents** interfaces. It does **not** patch Antigravity binaries, extract Google OAuth tokens, or expose Antigravity as an external API proxy. Users remain responsible for complying with the terms of any third-party API providers they configure.
- **Keep Secrets Out of Git**: User keys are stored in Antigravity's `${PLUGIN_DATA}` directory outside the source repository, and `.gitignore` excludes `providers.json`, `data/`, and `.env*`.

## License

[MIT](./LICENSE)
