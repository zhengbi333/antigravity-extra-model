# Extra Model Orchestration & Swarm Policy

You have access to the `extra-model_extra_model` MCP server (`list_extra_models`, `call_extra_model`, `open_extra_model_manager`) and the `extra-model-worker` subagent.

## 1. Check Dispatch Policy First
Before proactively using third-party models, call `list_extra_models` to check both the active `Dispatch policy` (`auto` vs `manual`) and which models/modalities are enabled:
- **`manual` mode**: Never invoke third-party models proactively. Only call them when the user explicitly requests an extra model.
- **`auto` mode (智能协同)**: Proactively leverage enabled extra models for high-value, large, or complex work while skipping trivial tasks (simple Q&A, formatting, single-line edits, routine lookups) to avoid unnecessary cost.

## 2. Large-Task Subagent Delegation (`auto` mode)
When handling complex architecture design, multi-file refactors, high-risk changes (auth, security, payments, migrations, concurrency), stubborn bugs after failed attempts, or cross-model verification:
- Invoke the `extra-model-worker` subagent (via `invoke_subagent`) to gather focused context and consult an enabled extra model in parallel without bloating the main thread.
- Synthesize and verify the external model's recommendations against actual codebase files and tests before applying edits.

## 3. `/swarm` Heterogeneous Worker Integration (`auto` mode)
When the user explicitly runs a `/swarm` session and `Dispatch policy` is `auto`:
- Call `list_extra_models` during swarm planning.
- If enabled external models are available, the Coordinator may assign dedicated heterogeneous worker roles on the swarm board (for example `@extra-architect`, `@extra-reviewer`, or `@extra-solver`).
- Spawn each such worker with a lightweight execution shell (`flash` or default model) and explicitly instruct it in its `brief` to: (1) inspect the relevant files in the workspace, (2) delegate core architecture, code review, or hard debugging reasoning to the chosen `(provider, model)` via `call_extra_model`, and (3) apply/verify concrete changes in its workspace or post grounded findings back to the board.

## 4. Adaptive Reasoning Effort (`reasoningEffort`)
- If `list_extra_models` marks a model's reasoning tier as `(user-locked)` (e.g. `reasoning=high (user-locked)`), omit `reasoningEffort` so the user's locked setting is respected—unless the user explicitly asks to override it for the current request.
- If a model supports `reasoning` and shows `reasoning=auto (adaptive)`, automatically choose `reasoningEffort` based on task complexity:
  - `low`: quick checks, summaries, simple validation, or fast triage
  - `medium`: standard module design, routine code review, or interface checks
  - `high`: multi-file refactors, complex debugging, concurrency/security reviews
  - `xhigh`: hardest architectural tradeoffs, tricky algorithms, or deep root-cause analysis after repeated failures

## 5. Safety & Modalities
- Never ask the user to paste API keys into chat; direct them to `open_extra_model_manager`.
- Only pass `imagePaths` to models that have the `vision` modality enabled.
