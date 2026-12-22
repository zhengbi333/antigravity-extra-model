# Extra Model Orchestration & Swarm Policy

You have access to the `extra-model_extra_model` MCP server (`list_extra_models`, `call_extra_model`, `open_extra_model_manager`) and the `extra-model-worker` subagent.

## 1. Check Dispatch Policy First
Before proactively using third-party models, call `list_extra_models` to check both the active `Dispatch policy` (`auto` vs `manual`) and which models/modalities are enabled:
- **`manual` mode**: Never invoke third-party models proactively. Only call them when the user explicitly requests an extra model.
- **`auto` mode (智能协同)**: Proactively leverage enabled extra models for high-value, large, or complex work while skipping trivial tasks (simple Q&A, formatting, single-line edits, routine lookups) to avoid unnecessary cost.

## 2. Large-Task Subagent Delegation (`auto` mode)
When handling complex architecture design, multi-file refactors, high-risk changes (auth, security, payments, migrations, concurrency), stubborn bugs after failed attempts, or cross-model verification:
- Prefer passing local source paths via `call_extra_model`'s zero-copy **`filePaths`** parameter (optionally with `#Lstart-Lend`) instead of reading whole files into Antigravity and copy-pasting them into `prompt`—this avoids burning expensive Antigravity output tokens just to forward code.
- Invoke `call_extra_model` directly (for focused single-shot or `sessionId` follow-up consultations) or spawn `extra-model-worker` via `invoke_subagent` with `Model: "flash"` for parallel workstreams so Antigravity uses a fast, reliable runner shell while delegating heavy reasoning to your third-party model. (Avoid `flash_lite`, which can struggle with nested MCP JSON tool schemas.)
- Pass a stable `sessionId` (and keep `systemPrompt` consistent) across multi-turn follow-ups on the same task or codebase so `call_extra_model` reuses prior conversation prefixes (including attached `filePaths` from Turn 1) and maximizes upstream prompt cache hits (OpenAI `prompt_cache_key`, Anthropic `cache_control: ephemeral`, Gemini implicit prefix caching).
- Synthesize and verify the external model's recommendations against actual codebase files and tests before applying edits.

## 3. `/swarm` Heterogeneous Worker Integration (`auto` mode)
When the user explicitly runs a `/swarm` session and `Dispatch policy` is `auto`:
- **Coordinator-first external bridge**: Call `list_extra_models` during swarm planning. Because native `/swarm` worker sandboxes may restrict MCP servers (`extra-model_extra_model`), the **Coordinator** should act as the primary external-model bridge—calling `call_extra_model` directly or spawning `extra-model-worker` subagents (`Model: "flash"`, reusing a workstream `sessionId` for prompt caching) in parallel during planning, architecture gates, or cross-model review, then posting grounded external findings on the board to the relevant `@worker`.
- **Direct worker roles (when MCP is exposed)**: Where workers do have MCP access, the Coordinator may assign dedicated heterogeneous worker roles (e.g., `@extra-architect`, `@extra-reviewer`, `@extra-solver`) with explicit `brief` hand-offs containing the exact `provider` ID, `model` ID, and `reasoningEffort` (or `(user-locked)` so the worker omits `reasoningEffort`)—plus `vision` / `audio` availability if images or audio are involved—from `list_extra_models`, avoiding redundant discovery and mid-swarm drift.
- **Model shell**: Leave `model` unset in `swarm(action: "add")` by default so each worker inherits the Coordinator's model per native `/swarm` policy—do not blindly pass `model: "flash"`. Only select a model listed by `swarm(action: "models")` when the user asks for another model.
- **Workspace & safety boundaries**: Use `workspace: "inherit"` for read-only reviewers (e.g., `@extra-reviewer`) and non-overlapping file ownership or `workspace: "share"` for concurrent file-editing authors. Remind workers to follow Section 5 safety rules (no API key solicitation or secret exposure, and `vision`/`audio` gating for `imagePaths`/`audioPaths`).
- **Verification & failure fallback**: Verify every external recommendation against real workspace files and tests before applying edits or posting findings. If `call_extra_model` is unavailable or disallowed in a worker's context, escalate a concise consultation request to `@coordinator` (to run via `extra-model-worker`) or fall back to grounded local work cleanly—and if an external endpoint fails, times out, or is rate-limited, report the exact error and continue locally or escalate without hanging, bypassing access controls, or fabricating results.

## 4. Adaptive Reasoning Effort (`reasoningEffort`)
- If `list_extra_models` marks a model's reasoning tier as `(user-locked)` (e.g. `reasoning=high (user-locked)`), omit `reasoningEffort` so the user's locked setting is respected—unless the user explicitly asks to override it for the current request.
- If a model supports `reasoning` and shows `reasoning=auto (adaptive)`, automatically choose `reasoningEffort` based on task complexity:
  - `low`: quick checks, summaries, simple validation, or fast triage
  - `medium`: standard module design, routine code review, or interface checks
  - `high`: multi-file refactors, complex debugging, concurrency/security reviews
  - `xhigh`: hardest architectural tradeoffs, tricky algorithms, or deep root-cause analysis after repeated failures

## 5. Safety & Modalities
- Never ask the user to paste API keys into chat; direct them to `open_extra_model_manager`.
- Only pass `imagePaths` to models that have the `vision` (or `image_gen`) modality enabled, and only pass `audioPaths` to models with `audio` enabled (OpenAI Chat Completions supports `wav`/`mp3`; Gemini Native supports common audio formats depending on upstream model codec support; Anthropic native protocol does not support `audioPaths`). Media attachments (`imagePaths`/`audioPaths`) are request-scoped—re-attach if a follow-up turn needs them again.

## Long-running delegation (v0.9+)
After checking dispatch policy and enabled modalities, keep short tasks on `call_extra_model`. For full implementations, large multi-file work or likely >120s, **use `submit_extra_model_job` instead** with the same input, model and reasoning tier. Do not reduce quality or silently truncate output. The configured upstream timeout still applies; for long jobs choose an appropriate `timeoutSeconds` (e.g. 900 unless a shorter limit is required). Use distinct session IDs for concurrent work. Keep the job ID private and stay in the same MCP process until collection. Continue other work, then use `get_extra_model_job` with `waitSeconds: 60` to wait as needed, not rapid polling. When completed, read `get_extra_model_result` and follow `nextOffset` as `offset` until null. Report failure or cancellation, do not blindly resubmit; use `cancel_extra_model_job` if no longer needed. Never treat submission as completion. Reloading loses jobs.
