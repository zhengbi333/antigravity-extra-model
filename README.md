# Extra Model (`额外模型`) — Antigravity Plugin

[![CI](https://github.com/zhengbi333/antigravity-extra-model/actions/workflows/ci.yml/badge.svg)](https://github.com/zhengbi333/antigravity-extra-model/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/zhengbi333/antigravity-extra-model)](https://github.com/zhengbi333/antigravity-extra-model/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

English | [简体中文](./README.zh-CN.md)

**What is this?**  
Google Antigravity does not natively let you plug in your own third-party API URLs and keys (OpenAI, Claude, DeepSeek, OpenRouter, Ollama, etc.). **Extra Model** solves this cleanly inside the official plugin system:

- **Use your own URL & API keys directly inside Antigravity**: Configure custom endpoints, auto-fetch models, toggle individual models, and set modality & reasoning effort tiers from a built-in sidebar panel—no third-party cloud login, no client patching, and zero telemetry.
- **Turn external models into subagents & `/swarm` teammates**: Antigravity's native agent remains your hands (reading/editing files and running commands), while automatically or manually dispatching architecture reviews, hard debugging, multimodal analysis, and `/swarm` worker roles to your configured GPT, Claude, DeepSeek, or local models.
- *(Note on scope: This is an official, ToS-compliant MCP App plugin—not a binary patch that replaces Antigravity's top-bar primary model dropdown.)*

---

## Features

- **100% Native Plugin & MCP App UI (Zero Host Patching)**  
  Ships as a standard Antigravity plugin (`plugin.json` + Stdio MCP + `ui://` MCP App). Opens directly from the Antigravity **left sidebar** or **side-pane `+` menu** as **Extra Model · 额外模型**, automatically following light/dark themes and supporting **English / 简体中文** switching.
- **Clean Lifecycle (Zero Orphan Processes)**  
  Runs purely over Stdio managed by the Antigravity Language Server—exits automatically on `stdin` EOF/close or termination signals, with no background HTTP daemon.
- **Strict Local API Key Isolation & Zero Telemetry**  
  Contains **zero** independent telemetry, analytics, or unsolicited upload code. Outbound requests go exclusively to endpoints you configure (and explicit prompts or explicitly attached local files/images/audio go only to the selected provider). API keys stay locally inside `${PLUGIN_DATA}/providers.json` (or env vars). All provider CRUD, connectivity checks, and `/models` fetches use `visibility: ["app"]` tools invisible to the LLM—**your raw API keys never enter the conversation context**.
- **Auto Model Discovery, Image Generation, Audio/Vision Modalities & 6-Tier Reasoning Effort**  
  One-click `/models` discovery + manual model additions, per-model enable/disable switches, modality tags (`text`, `vision`, `audio`, `reasoning`, `tools`, `long_context`, `image_gen`), and per-model reasoning effort tiers (`auto`, `none`, `low`, `medium`, `high`, `xhigh`) mapped across OpenAI, Anthropic (`thinking`), and Gemini (`thinkingConfig`). Vision models accept local `imagePaths`, audio-capable models (`audio`) accept request-scoped `audioPaths` (`wav`/`mp3` on OpenAI Chat Completions, and common audio containers like `wav`/`mp3`/`ogg`/`flac`/`aac`/`m4a`/`webm`/`aiff` on Gemini Native depending on upstream codec support), and dedicated `image_gen` models (`gpt-image-*`, `dall-e-*`, `flux`, etc.) automatically route to `/images/generations` or `/images/edits` and save generated images locally to disk without flooding LLM context with base64.
- **Smart Collaboration, Light-Shell Subagent & `/swarm` Ready**  
  Includes an always-on orchestration rule (`rules/AGENTS.md`), a lightweight worker subagent (`agents/extra-model-worker.md`, `flash` shell using zero-copy `filePaths` to delegate real reasoning to your third-party models without burning Antigravity output tokens copy-pasting code), and a one-click topbar toggle between:
  - **Auto (`智能协同`)**: Proactively delegates large architecture reviews, hard debugging, and `/swarm` Coordinator-bridged cross-model reviews to enabled extra models, choosing `low`/`medium`/`high`/`xhigh` dynamically when a model's tier is set to `auto`.
  - **Manual (`仅手动`)**: Calls third-party APIs only when you explicitly ask.
- **Multi-Turn Sessions & Full-Protocol Prompt Caching**  
  Supports optional in-memory `sessionId` continuity and zero-copy `filePaths` on `call_extra_model` so follow-up turns preserve identical prefixes for upstream caching without spending Antigravity tokens copying code, automatically sends OpenAI `prompt_cache_key` (with field-scoped fallback retry so unrelated parameter rejections never disable caching) and optional per-provider `store: false` compatibility for Codex / local proxies, Anthropic `cache_control: { type: "ephemeral" }` breakpoints, and reports cached/cache-write token counts directly in tool output.
- **Streaming-First Transport & Configurable Max Timeout**  
  Uses SSE streaming (`Stream`) **by default** across OpenAI-compatible, Anthropic, and Gemini endpoints (resembling chunks cleanly in-process so proxies don't time out during deep reasoning or long generations), paired with a topbar **`Stream | Sync`** switch, automatic JSON/`stream_options` fallback, and a configurable **Max Wait Timeout** (`5`–`3600` seconds, default `180s`).
- **Built-in Release Update Self-Check (Opt-Out Anytime)**  
  Checks GitHub public Releases every 12 hours when you open the panel (zero background daemon, zero user/config/key data sent—can be turned off with one click). When a newer release exists, shows a red-dot indicator, full release notes, and a one-click copyable upgrade prompt for Antigravity Agent, plus a manual **Check Now** button.

---

## Long-running delegation (v0.9+)
After checking dispatch policy and enabled modalities, keep short tasks on `call_extra_model`. For full implementations, large multi-file work or likely >120s, **use `submit_extra_model_job` instead** with the same input, model and reasoning tier. Do not reduce quality or silently truncate output. The configured upstream timeout still applies; for long jobs choose an appropriate `timeoutSeconds` (e.g. 900 unless a shorter limit is required). Use distinct session IDs for concurrent work. Keep the job ID private and stay in the same MCP process until collection. Continue other work, then use `get_extra_model_job` with `waitSeconds: 60` to wait as needed, not rapid polling. When completed, read `get_extra_model_result` and follow `nextOffset` as `offset` until null. Report failure or cancellation, do not blindly resubmit; use `cancel_extra_model_job` if no longer needed. Never treat submission as completion. Reloading loses jobs.

Up to 4 concurrent jobs. Results (up to 4M UTF-16 units each) are in memory for up to one hour; oldest finished jobs may be evicted at 32 entries. Manual activity view shows statistics only. Job IDs grant access to results. A host timeout alone may not send cancellation. Toggle the plugin off/on to load a new build after collecting results.

## Requirements

- **Google Antigravity** (Desktop App, IDE, or `agy` CLI)
- **Node.js 20.3+** (`node` available on `PATH`)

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

## Quick Start

1. **Open the panel**: Click **Extra Model · 额外模型** in Antigravity's left sidebar (or side-pane `+` menu), or say `"Open Extra Model manager"` in chat.
2. **Add a provider**: Pick a preset (OpenAI Relay, DeepSeek, OpenRouter, Anthropic, Gemini, Ollama), paste your `Base URL` and `API Key`, and click **Save & Fetch Models**.
3. **Enable models & capabilities**: Toggle on only the models you want Gemini to access, adjust modality chips (`Text`, `Vision`, `Audio`, `Reasoning`, `Tools`, etc.), and pick a reasoning effort tier (`Auto`, `Off`, `Low`, `Med`, `High`, `Max`).
4. **Use in chat or `/swarm`**:
   - `"List my enabled extra models and their capabilities"`
   - `"Have my configured GPT model review this architecture at high reasoning"`
   - In `/swarm` with **Auto** dispatch enabled, the coordinator automatically assigns enabled external models to heterogeneous worker roles.
   - Switch the topbar toggle to **Manual** anytime to prevent automatic background API calls.

---

## Privacy & Zero-Telemetry Guarantee

- **No data collection or phone-home**: There is zero telemetry, analytics, crash reporting, or remote update checking in either the MCP server or UI.
- **Only contacts your configured URLs**: Outbound HTTP requests are sent exclusively to the `Base URL` endpoints you explicitly configure (`src/providers.ts`).
- **Strict sandbox & key isolation**: The UI runs under `default-src 'none'` CSP, and key management tools use `visibility: ["app"]` so raw API keys never appear in LLM context. See [SECURITY.md](./SECURITY.md) for full details.

---

## Building a GitHub Release Zip (For Maintainers)

```bash
npm run build
npm test
npm run package-release
```

Or simply push a semver tag (e.g. `git tag v0.4.0 && git push origin v0.4.0`) and `.github/workflows/release.yml` will build, test, and publish the release zip automatically.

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
├── tests/                         # End-to-end MCP, protocol, key-isolation & EOF exit tests
├── SECURITY.md                    # Local-first privacy & security guarantees
└── CONTRIBUTING.md                # Developer & PR checklist
```

## Google Antigravity Compliance

This plugin runs strictly through Antigravity's official **Plugins, MCP Apps, Skills, Rules, and Custom Agents** interfaces. It does **not** patch Antigravity binaries, extract Google OAuth tokens, or expose Antigravity as an external API proxy. Users remain responsible for complying with the terms of any third-party API providers they configure.

## License

[MIT](./LICENSE)
