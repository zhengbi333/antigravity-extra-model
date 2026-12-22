---
name: extra-model
description: >-
  Discover and invoke user-configured third-party LLM endpoints (OpenAI-compatible,
  Anthropic, Gemini) via the Extra Model MCP server, manage adaptive reasoning
  tiers and dispatch policy (auto vs manual), integrate extra models into /swarm
  or subagent workflows, and open the Extra Model management UI.
---

# 额外模型 (Extra Model)

This plugin lets the user configure custom third-party model providers (Base URL, API Key, auto-fetched model lists, enable/disable switches, modality tags, per-model reasoning tiers, and global dispatch policy) in a local MCP App UI, and lets agents invoke **enabled** external models cleanly without ever exposing API keys into the conversation context.

## When to open the configuration UI

Call `open_extra_model_manager` whenever the user asks to:
- Open the Extra Model / 额外模型 panel or settings UI
- Add, edit, test, or delete a custom URL or API key
- Fetch/refresh remote `/models` lists
- Enable/disable extra models, configure modalities/reasoning tiers, or toggle dispatch policy (`auto` vs `manual`)

Never ask the user to paste raw API keys into the chat. Direct them to enter keys in the **额外模型** panel (`open_extra_model_manager`), which saves keys locally via app-only tools invisible to the model.

## Calling & Delegating to Extra Models

1. **Inspect availability & policy first**: Call `list_extra_models` to read the current `Dispatch policy` (`auto` or `manual`), exact `provider` ID, `model` ID, `modalities`, and reasoning tier status (`auto (adaptive)` vs `(user-locked)`).
2. **Respect policy, enablement & modalities**:
   - Only call models returned as enabled by `list_extra_models`.
   - Do not pass `imagePaths` unless `vision` or `image_gen` is enabled in the model's `modalities`.
   - Do not pass `audioPaths` unless `audio` is enabled in the model's `modalities` (`wav`/`mp3` on OpenAI Chat Completions; Gemini Native accepts `wav`/`mp3`/`ogg`/`flac`/`aac`/`m4a`/`webm`/`aiff` depending on upstream model codec support; Anthropic native protocol does not support `audioPaths`). Media attachments (`imagePaths`/`audioPaths`) are request-scoped—resend them if a follow-up turn in the same `sessionId` needs them again.
   - For models with `image_gen` enabled (`gpt-image-*`, `dall-e-*`, `flux`, etc.), invoke `call_extra_model` with a `prompt` (and optional `imageSize`, `imageQuality`, `imageCount`, `outputDir`, or `imagePaths` for image editing). The server routes to `/images/generations` or `/images/edits` and returns the locally saved image path(s).
   - If `Dispatch policy` is `manual`, only call extra models on explicit user request.
   - If `Dispatch policy` is `auto`, delegate large/complex design, review, or debugging tasks via `extra-model-worker` (or heterogeneous `/swarm` workers during `/swarm` sessions).
3. **Reasoning tier selection**:
   - If a model is marked `(user-locked)`, omit `reasoningEffort` unless the user explicitly asks to override it.
   - If a model is `reasoning=auto (adaptive)`, pass `reasoningEffort` according to task difficulty (`low` / `medium` / `high` / `xhigh`).
4. **Invoke via `call_extra_model` with session & prompt-cache reuse**:
   - Pass exact `provider`, `model`, clear `prompt` (or `messages`), optional `systemPrompt`, and `reasoningEffort` when applicable.
   - For multi-turn exploration, iterative review, or repeated queries on the same codebase, pass a stable `sessionId` (and keep `systemPrompt` stable; pass `resetSession: true` only to start fresh). The server retains in-memory turn history and automatically applies protocol-specific prompt caching (`prompt_cache_key` with auto-fallback on OpenAI-compatible endpoints, `cache_control: ephemeral` breakpoints on native Anthropic, and stable prefix reuse on Gemini), reporting `cached` / `cache_write` token metrics in the response header.
   - Prefer passing local code/doc paths via zero-copy `filePaths` (optionally with `#Lstart-Lend`) instead of reading whole files into Antigravity and copy-pasting them into `prompt`.
   - When delegating via `invoke_subagent` (`TypeName: "extra-model-worker"`), pass `Model: "flash"` so the local wrapper shell stays fast and reliable (avoid `flash_lite` for complex nested MCP calls) while the configured third-party model performs the substantive reasoning.
   - Synthesize or apply the external model's response clearly, noting which provider and model produced it.

## Long-running delegation (v0.9+)
After checking dispatch policy and enabled modalities, keep short tasks on `call_extra_model`. For full implementations, large multi-file work or likely >120s, **use `submit_extra_model_job` instead** with the same input, model and reasoning tier. Do not reduce quality or silently truncate output. The configured upstream timeout still applies; for long jobs choose an appropriate `timeoutSeconds` (e.g. 900 unless a shorter limit is required). Use distinct session IDs for concurrent work. Keep the job ID private and stay in the same MCP process until collection. Continue other work, then use `get_extra_model_job` with `waitSeconds: 60` to wait as needed, not rapid polling. When completed, read `get_extra_model_result` and follow `nextOffset` as `offset` until null. Report failure or cancellation, do not blindly resubmit; use `cancel_extra_model_job` if no longer needed. Never treat submission as completion. Reloading loses jobs.
