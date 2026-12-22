import { Activity, activity, JobStore } from './jobs.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  ProviderStore,
  findProvider,
  inferModalitiesFromModelId,
  isDedicatedImageGenModelId,
  normalizeTimeoutSeconds,
  resolveDefaultDataDir,
} from './store.js';
import {
  fetchProviderModels,
  formatAttachedFilesContext,
  invokeExtraModel,
  normalizeBaseUrl,
  testProviderConnection,
} from './providers.js';
import {
  DEFAULT_RELEASES_API_URL,
  fetchLatestRelease,
  isUpdateCheckDue,
  PLUGIN_VERSION,
  toAppUpdateView,
} from './updater.js';
import {
  ALL_DISPATCH_MODES,
  ALL_MODALITIES,
  ALL_REASONING_EFFORTS,
  ALL_UI_LANGUAGES,
  MAX_CALL_TIMEOUT_SECONDS,
  MIN_CALL_TIMEOUT_SECONDS,
  type ChatMessage,
  type DispatchMode,
  type ModalityType,
  type ModelConfig,
  type ProviderConfig,
  type ReasoningEffort,
  type UiLanguage,
} from './types.js';

const APP_URI = 'ui://extra-model/app.html';
const APP_MIME = 'text/html;profile=mcp-app';

const APP_ONLY_META = {
  ui: {
    visibility: ['app'],
  },
};

const MANAGER_META = {
  ui: {
    resourceUri: APP_URI,
  },
  'com.google.antigravity/ui': {
    entrypoints: [
      { type: 'global', title: 'Extra Model · 额外模型' },
      { type: 'aux_pane', title: 'Extra Model · 额外模型' },
    ],
  },
};

const MODALITY_ENUM = z.enum(ALL_MODALITIES as unknown as [ModalityType, ...ModalityType[]]);
const REASONING_ENUM = z.enum(
  ALL_REASONING_EFFORTS as unknown as [ReasoningEffort, ...ReasoningEffort[]],
);
const DISPATCH_MODE_ENUM = z.enum(
  ALL_DISPATCH_MODES as unknown as [DispatchMode, ...DispatchMode[]],
);
const LANGUAGE_ENUM = z.enum(ALL_UI_LANGUAGES as unknown as [UiLanguage, ...UiLanguage[]]);
const PROTOCOL_ENUM = z.enum(['openai', 'anthropic', 'gemini']);

function parseCliArgs(argv: string[]): {
  dataDir: string;
  appHtmlPath: string;
  updateApiUrl: string;
} {
  let dataDir = process.env.EXTRA_MODEL_DATA_DIR?.trim() || '';
  let appHtmlPath = process.env.EXTRA_MODEL_APP_HTML?.trim() || '';
  let updateApiUrl = process.env.EXTRA_MODEL_UPDATE_URL?.trim() || '';

  for (const arg of argv) {
    if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length).trim();
    } else if (arg.startsWith('--data_dir=')) {
      dataDir = arg.slice('--data_dir='.length).trim();
    } else if (arg.startsWith('--app-html=')) {
      appHtmlPath = arg.slice('--app-html='.length).trim();
    } else if (arg.startsWith('--update-url=')) {
      updateApiUrl = arg.slice('--update-url='.length).trim();
    }
  }

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  if (!dataDir) {
    dataDir = resolveDefaultDataDir();
  }
  if (!appHtmlPath) {
    appHtmlPath = path.join(currentDir, 'app.html');
  }
  if (!updateApiUrl) {
    updateApiUrl = DEFAULT_RELEASES_API_URL;
  }

  return { dataDir, appHtmlPath, updateApiUrl };
}

function jsonContent(payload: unknown): {
  content: Array<{ type: 'text'; text: string }>;
  structuredContent: Record<string, unknown>;
} {
  const obj =
    payload && typeof payload === 'object' && !Array.isArray(payload)
      ? (payload as Record<string, unknown>)
      : { data: payload };
  return {
    content: [{ type: 'text', text: JSON.stringify(obj) }],
    structuredContent: obj,
  };
}

function errorResult(message: string) {
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: message }],
  };
}

const MAX_SESSIONS = 50;
const SESSION_TTL_MS = 60 * 60 * 1000;
const MAX_SESSION_MESSAGES = 60;

interface SessionState {
  systemPrompt?: string;
  messages: ChatMessage[];
  turnCount: number;
  updatedAt: number;
}

function derivePromptCacheKey(providerId: string, modelId: string, scope: string): string {
  const digest = crypto
    .createHash('sha256')
    .update(`${providerId}::${modelId}::${scope}`)
    .digest('hex')
    .slice(0, 24);
  return `extra-model-${digest}`;
}

function pruneSessions(sessions: Map<string, SessionState>): void {
  const now = Date.now();
  for (const [key, state] of sessions.entries()) {
    if (now - state.updatedAt > SESSION_TTL_MS) {
      sessions.delete(key);
    }
  }
  while (sessions.size > MAX_SESSIONS) {
    let oldestKey: string | undefined;
    let oldestTs = Infinity;
    for (const [key, state] of sessions.entries()) {
      if (state.updatedAt < oldestTs) {
        oldestTs = state.updatedAt;
        oldestKey = key;
      }
    }
    if (!oldestKey) break;
    sessions.delete(oldestKey);
  }
}

async function main(): Promise<void> {
  const { dataDir, appHtmlPath, updateApiUrl } = parseCliArgs(process.argv.slice(2));
  const store = new ProviderStore(dataDir);
  const sessions = new Map<string, SessionState>();

  const server = new McpServer(
    {
      name: 'extra-model',
      version: PLUGIN_VERSION,
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    },
  );

  // Register the MCP App HTML document resource.
  server.registerResource(
    'extra-model-ui',
    APP_URI,
    {
      title: '额外模型配置面板',
      description: 'Interactive Extra Model manager UI for Antigravity',
      mimeType: APP_MIME,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => {
      const html = await fs.readFile(appHtmlPath, 'utf8');
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: APP_MIME,
            text: html,
          },
        ],
      };
    },
  );

  // ---------------------------------------------------------------------------
  // Model-visible tools (strictly sanitized: never expose raw API keys!)
  // ---------------------------------------------------------------------------

  server.registerTool(
    'open_extra_model_manager',
    {
      title: '额外模型',
      description:
        'Open the Extra Model (额外模型) configuration panel so the user can manage custom third-party URLs, API keys, auto-fetch model lists, enable/disable models, and set model modalities.',
      inputSchema: {
        providerId: z.string().optional().describe('Optional provider ID to pre-select in the UI'),
      },
      _meta: MANAGER_META,
    },
    async (args) => {
      const data = await store.load();
      const enabledProviders = store.toSanitizedViews(data.providers, false);
      const totalEnabledModels = enabledProviders.reduce((sum, p) => sum + p.models.length, 0);
      const summary =
        enabledProviders.length === 0
          ? '已打开「额外模型」管理面板。当前暂无已启用的第三方模型，请在面板中添加渠道、填入 URL 与 Key 并启用需要调用的模型。'
          : `已打开「额外模型」管理面板。当前已启用 ${enabledProviders.length} 个渠道，共 ${totalEnabledModels} 个可用模型。`;

      return {
        content: [{ type: 'text', text: summary }],
        // Pass only sanitized selection hint; the UI reads masked provider details via app_get_state.
        structuredContent: {
          selectedProviderId: args?.providerId ?? null,
          enabledProviderCount: enabledProviders.length,
          enabledModelCount: totalEnabledModels,
        },
      };
    },
  );

  server.registerTool(
    'list_extra_models',
    {
      title: 'List Extra Models',
      description:
        'List configured third-party model providers and their enabled models, including each model ID, protocol, sanitized base URL, and configured capabilities/modalities (text, vision, audio, reasoning, tools, long_context, image_gen). Never returns API keys.',
      inputSchema: {
        modality: MODALITY_ENUM.optional().describe('Optional filter to only include models supporting this modality'),
        provider: z.string().optional().describe('Optional provider ID or name filter'),
        includeDisabled: z
          .boolean()
          .optional()
          .describe('Include disabled providers or models in the listing (default false)'),
      },
    },
    async (args) => {
      const data = await store.load();
      let providers = store.toSanitizedViews(data.providers, Boolean(args.includeDisabled));

      if (args.provider?.trim()) {
        const needle = args.provider.trim().toLowerCase();
        providers = providers.filter(
          (p) => p.id.toLowerCase() === needle || p.name.toLowerCase() === needle,
        );
      }

      if (args.modality) {
        providers = providers
          .map((p) => ({
            ...p,
            models: p.models.filter((m) => m.modalities.includes(args.modality!)),
          }))
          .filter((p) => p.models.length > 0);
      }

      if (providers.length === 0) {
        return {
          content: [
            {
              type: 'text',
              text: `Dispatch policy: ${data.dispatchMode} | Transport: ${data.stream ? 'stream' : 'sync'} | Max timeout: ${data.requestTimeoutSeconds}s\n当前没有匹配且已启用的额外模型。可以调用 open_extra_model_manager 打开「额外模型」面板进行配置和启用。`,
            },
          ],
          structuredContent: {
            dispatchMode: data.dispatchMode,
            stream: data.stream,
            requestTimeoutSeconds: data.requestTimeoutSeconds,
            providers: [],
          },
        };
      }

      const policyLabel =
        data.dispatchMode === 'auto'
          ? 'auto (智能协同：允许大型任务与 /swarm 主动调度，auto 档位按难度自适应)'
          : 'manual (仅手动：仅在用户明确指定时调用)';
      const lines: string[] = [
        `Dispatch policy: ${policyLabel} | Transport: ${data.stream ? 'stream' : 'sync'} | Max timeout: ${data.requestTimeoutSeconds}s`,
      ];
      for (const p of providers) {
        lines.push(`Provider "${p.name}" (id: ${p.id}, protocol: ${p.protocol}, url: ${p.baseUrl}):`);
        for (const m of p.models) {
          const status = m.enabled ? 'enabled' : 'disabled';
          const mods = m.modalities.join(', ');
          const reasoningTag = m.modalities.includes('reasoning')
            ? m.reasoningEffort && m.reasoningEffort !== 'auto'
              ? `reasoning=${m.reasoningEffort} (user-locked)`
              : 'reasoning=auto (adaptive)'
            : '';
          const extra = [
            reasoningTag,
            m.contextWindow ? `ctx=${m.contextWindow}` : '',
            m.notes ? `notes=${m.notes}` : '',
          ]
            .filter(Boolean)
            .join(', ');
          lines.push(
            `  - ${m.id}${m.label !== m.id ? ` (${m.label})` : ''} [${status}] modalities=[${mods}]${extra ? ` (${extra})` : ''}`,
          );
        }
      }

      return {
        content: [{ type: 'text', text: lines.join('\n') }],
        structuredContent: {
          dispatchMode: data.dispatchMode,
          stream: data.stream,
          requestTimeoutSeconds: data.requestTimeoutSeconds,
          providers,
        },
      };
    },
  );

  const jobs = new JobStore();
  const busy = new Set<string>();
  const callSchema = {
    provider: z.string().min(1).describe('Provider ID or exact provider name from list_extra_models'),
    model: z.string().min(1).describe('Enabled model ID under that provider'),
    prompt: z.string().optional().describe('Single-turn user prompt (can be combined with filePaths, messages, or sessionId)'),
    filePaths: z
      .array(z.string())
      .optional()
      .describe(
        'Optional local UTF-8 text/code file paths (optionally with #Lstart-Lend) read directly by the local MCP server and attached to this turn without consuming Antigravity tokens. Secret/credential files and plugin data directory are blocked.',
      ),
    messages: z
      .array(
        z.object({
          role: z.enum(['system', 'user', 'assistant']),
          content: z.string(),
        }),
      )
      .optional()
      .describe('Optional multi-turn conversation messages'),
    systemPrompt: z
      .string()
      .optional()
      .describe('Optional system instruction (locked across turns when using sessionId unless changed)'),
    sessionId: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe(
        'Optional in-memory multi-turn session ID (scoped to provider + model). Reusing the same sessionId preserves text conversation history and identical prompt prefixes for upstream prompt caching. Media attachments (imagePaths/audioPaths) are request-scoped and should be re-passed if a follow-up turn needs them again.',
      ),
    resetSession: z
      .boolean()
      .optional()
      .describe('When true with sessionId, clears prior history for that session before sending this turn.'),
    cacheKey: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe('Optional explicit prompt cache routing key (auto-derived from sessionId or provider/model when omitted).'),
    imagePaths: z
      .array(z.string())
      .optional()
      .describe('Optional local image file paths (for vision models or image_gen editing via /images/edits)'),
    audioPaths: z
      .array(z.string())
      .optional()
      .describe(
        'Optional local audio file paths or base64 data URLs (request-scoped, for audio-capable models; OpenAI Chat Completions supports wav/mp3; Gemini Native accepts wav/mp3/ogg/flac/aac/m4a/webm/aiff depending on upstream model codec support)',
      ),
    imageSize: z
      .string()
      .optional()
      .describe('Optional output image size for image_gen models (e.g. "1024x1024", "1536x1024", "1024x1536", "auto")'),
    imageQuality: z
      .string()
      .optional()
      .describe('Optional output image quality for image_gen models (e.g. "auto", "low", "medium", "high", "hd", "standard")'),
    imageCount: z
      .number()
      .int()
      .min(1)
      .max(4)
      .optional()
      .describe('Optional number of images to generate (1-4) for image_gen models'),
    outputDir: z
      .string()
      .optional()
      .describe('Optional local directory path to save generated images (defaults to ${PLUGIN_DATA}/generated-images)'),
    temperature: z.number().min(0).max(2).optional(),
    maxTokens: z.number().int().positive().optional(),
    reasoningEffort: REASONING_ENUM.optional().describe(
      'Optional reasoning tier override (auto, none, low, medium, high, xhigh). Defaults to the model setting configured by the user.',
    ),
    stream: z
      .boolean()
      .optional()
      .describe('Optional override for upstream SSE streaming (defaults to user UI setting, true by default).'),
    timeoutSeconds: z
      .number()
      .int()
      .min(MIN_CALL_TIMEOUT_SECONDS)
      .max(MAX_CALL_TIMEOUT_SECONDS)
      .optional()
      .describe(`Optional max wait timeout override in seconds (${MIN_CALL_TIMEOUT_SECONDS}-${MAX_CALL_TIMEOUT_SECONDS}). Defaults to user UI setting.`),
  };
  type Args = z.infer<z.ZodObject<typeof callSchema>>;
  async function execute(args: Args, stats: Activity) {
    jobs.track(stats);
    return activity.run(stats, async () => {
      const data = await store.load();
      stats.signal.throwIfAborted();
      const provider = findProvider(data.providers, args.provider);
      if (!provider) {
        return errorResult(
          `Provider "${args.provider}" not found. Call list_extra_models to see configured providers.`,
        );
      }
      if (!provider.enabled) {
        return errorResult(
          `Provider "${provider.name}" is currently disabled in Extra Model settings.`,
        );
      }

      const modelCfg = provider.models.find((m) => m.id === args.model.trim());
      if (!modelCfg) {
        return errorResult(
          `Model "${args.model}" is not configured under provider "${provider.name}". Call list_extra_models first.`,
        );
      }
      if (!modelCfg.enabled) {
        return errorResult(
          `Model "${modelCfg.id}" under "${provider.name}" is currently disabled. Enable it in Extra Model settings before calling.`,
        );
      }
      const isImageGenRequest =
        provider.protocol === 'openai' &&
        (isDedicatedImageGenModelId(modelCfg.id) ||
          (modelCfg.modalities.includes('image_gen') && !modelCfg.modalities.includes('text')) ||
          Boolean(args.imageSize || args.imageQuality || args.imageCount));

      const imageCountArg = args.imagePaths?.filter((p) => p.trim().length > 0).length ?? 0;
      const audioCount = args.audioPaths?.filter((p) => p.trim().length > 0).length ?? 0;
      const hasCurrentUserTurn =
        Boolean(args.prompt?.trim()) ||
        args.messages?.some((m) => m.role === 'user' && Boolean(m.content.trim())) === true;

      if (audioCount > 0) {
        if (provider.protocol === 'openai' && isImageGenRequest) {
          return errorResult('audioPaths cannot be used with image generation endpoints.');
        }
        if (provider.protocol === 'anthropic') {
          return errorResult('The Anthropic protocol does not currently support audioPaths.');
        }
        if (!modelCfg.modalities.includes('audio')) {
          return errorResult(
            `Model "${modelCfg.id}" does not have the "audio" modality enabled in Extra Model settings.`,
          );
        }
        if (!hasCurrentUserTurn) {
          return errorResult('audioPaths requires at least one user message or prompt in the current call.');
        }
      }

      if (imageCountArg > 0) {
        if (!modelCfg.modalities.includes('vision') && !modelCfg.modalities.includes('image_gen')) {
          return errorResult(
            `Model "${modelCfg.id}" does not have the "vision" or "image_gen" modality enabled in Extra Model settings.`,
          );
        }
        if (!isImageGenRequest && !hasCurrentUserTurn) {
          return errorResult('imagePaths requires at least one user message or prompt in the current call.');
        }
      }

      let attachedFiles = { contextBlock: '', fileCount: 0, totalBytes: 0 };
      if (args.filePaths && args.filePaths.length > 0) {
        try {
          attachedFiles = await formatAttachedFilesContext(args.filePaths, dataDir);
        } catch (err) {
          return errorResult(`Failed attaching filePaths: ${(err as Error).message}`);
        }
      }

      const effectiveReasoning: ReasoningEffort | undefined =
        args.reasoningEffort ??
        (modelCfg.modalities.includes('reasoning') ? modelCfg.reasoningEffort : undefined);

      const cleanSessionId = args.sessionId?.trim() || undefined;
      const sessionKey = cleanSessionId
        ? `${provider.id}::${modelCfg.id}::${cleanSessionId}`
        : undefined;

      if (sessionKey && busy.has(sessionKey)) return errorResult('Session busy; wait for the previous turn.');
      if (sessionKey) busy.add(sessionKey);
      try {
        pruneSessions(sessions);
        if (sessionKey && args.resetSession) {
          sessions.delete(sessionKey);
        }
        const existingSession = sessionKey ? sessions.get(sessionKey) : undefined;

        const composePromptWithFiles = (rawPrompt?: string): string | undefined => {
          const trimmed = rawPrompt?.trim() || '';
          if (attachedFiles.contextBlock && trimmed) {
            return `${attachedFiles.contextBlock}\n\n${trimmed}`;
          }
          if (attachedFiles.contextBlock) {
            return attachedFiles.contextBlock;
          }
          return rawPrompt;
        };

        // Build current turn input & combine with prior session history when sessionId is used.
        let callSystemPrompt = args.systemPrompt?.trim() || undefined;
        let callMessages = args.messages ? args.messages.map((m) => ({ ...m })) : undefined;
        let callPrompt = composePromptWithFiles(args.prompt);
        let newNonSystemTurnMessages: ChatMessage[] = [];

        if (attachedFiles.contextBlock && !args.prompt?.trim() && callMessages && callMessages.length > 0) {
          const lastUserRevIdx = [...callMessages].reverse().findIndex((m) => m.role === 'user');
          if (lastUserRevIdx >= 0) {
            const targetIdx = callMessages.length - 1 - lastUserRevIdx;
            callMessages[targetIdx] = {
              ...callMessages[targetIdx],
              content: `${attachedFiles.contextBlock}\n\n${callMessages[targetIdx].content}`,
            };
            callPrompt = undefined;
          }
        }

        if (sessionKey) {
          const inlineSystems: string[] = [];
          const incoming: ChatMessage[] = [];
          if (Array.isArray(callMessages)) {
            for (const msg of callMessages) {
              if (!msg.content.trim()) continue;
              if (msg.role === 'system') {
                inlineSystems.push(msg.content.trim());
              } else {
                incoming.push({ role: msg.role, content: msg.content });
              }
            }
          }
          if (callPrompt?.trim()) {
            incoming.push({ role: 'user', content: callPrompt });
          }
          if (incoming.length === 0) {
            return errorResult('Provide a non-empty "prompt", "filePaths", or non-system "messages" for this session turn.');
          }

          const mergedRequestedSystem = [callSystemPrompt, ...inlineSystems].filter(Boolean).join('\n\n') || undefined;
          callSystemPrompt = mergedRequestedSystem ?? existingSession?.systemPrompt;
          newNonSystemTurnMessages = incoming;
          callMessages = [...(existingSession?.messages ?? []), ...incoming];
          callPrompt = undefined;
        }

        const effectiveCacheKey =
          args.cacheKey?.trim() ||
          derivePromptCacheKey(
            provider.id,
            modelCfg.id,
            cleanSessionId ? `session:${cleanSessionId}` : `sys:${callSystemPrompt ?? 'default'}`,
          );

        const effectiveStream = typeof args.stream === 'boolean' ? args.stream : data.stream;
        const effectiveTimeoutSeconds =
          typeof args.timeoutSeconds === 'number'
            ? normalizeTimeoutSeconds(args.timeoutSeconds)
            : data.requestTimeoutSeconds;
        const imageOutputDir = args.outputDir?.trim() || path.join(dataDir, 'generated-images');

        try {
          const result = await invokeExtraModel(provider, modelCfg.id, {
            prompt: callPrompt,
            messages: callMessages,
            systemPrompt: callSystemPrompt,
            imagePaths: args.imagePaths,
            audioPaths: args.audioPaths,
            blockedDataDir: dataDir,
            imageSize: args.imageSize,
            imageQuality: args.imageQuality,
            imageCount: args.imageCount,
            imageOutputDir,
            allowImageGenEndpoint: isImageGenRequest,
            temperature: args.temperature,
            maxTokens: args.maxTokens,
            reasoningEffort: effectiveReasoning,
            cacheKey: effectiveCacheKey,
            stream: effectiveStream,
            timeoutSeconds: effectiveTimeoutSeconds,
          });

          stats.signal.throwIfAborted();
          stats.outputChars = result.text.length;
          stats.finishReason = result.finishReason;
          stats.cachedTokens = result.usage?.cachedTokens;
          let sessionTurn: number | undefined;
          if (sessionKey && !(result.generatedImages && result.generatedImages.length > 0)) {
            const updatedMessages = [...(existingSession?.messages ?? []), ...newNonSystemTurnMessages];
            if (result.text.trim()) {
              updatedMessages.push({ role: 'assistant', content: result.text });
            }
            const trimmedMessages =
              updatedMessages.length > MAX_SESSION_MESSAGES
                ? updatedMessages.slice(updatedMessages.length - MAX_SESSION_MESSAGES)
                : updatedMessages;
            sessionTurn = (existingSession?.turnCount ?? 0) + 1;
            sessions.set(sessionKey, {
              systemPrompt: callSystemPrompt,
              messages: trimmedMessages,
              turnCount: sessionTurn,
              updatedAt: Date.now(),
            });
            pruneSessions(sessions);
          }

          const cacheBits: string[] = [];
          if (typeof result.usage?.cachedTokens === 'number' && result.usage.cachedTokens > 0) {
            cacheBits.push(`cached: ${result.usage.cachedTokens}`);
          }
          if (
            typeof result.usage?.cacheCreationTokens === 'number' &&
            result.usage.cacheCreationTokens > 0
          ) {
            cacheBits.push(`cache_write: ${result.usage.cacheCreationTokens}`);
          }
          const transportMode = result.generatedImages?.length
            ? 'image'
            : result.streamed
              ? 'stream'
              : 'sync';
          const tokenSegment = result.usage?.totalTokens
            ? ` · ${result.usage.totalTokens} tokens${cacheBits.length > 0 ? ` (${cacheBits.join(', ')})` : ''}`
            : cacheBits.length > 0
              ? ` · ${cacheBits.join(', ')}`
              : '';
          const filesSegment =
            attachedFiles.fileCount > 0
              ? ` · files: ${attachedFiles.fileCount} (${(attachedFiles.totalBytes / 1024).toFixed(1)}KB)`
              : '';
          const imagesSegment =
            result.generatedImages && result.generatedImages.length > 0
              ? ` · images: ${result.generatedImages.length}`
              : '';
          const audioSegment = audioCount > 0 ? ` · audio: ${audioCount}` : '';
          const sessionSegment =
            cleanSessionId && sessionTurn ? ` · session: ${cleanSessionId} (turn ${sessionTurn})` : '';

          const parts: string[] = [
            `[${provider.name} / ${modelCfg.id} · ${transportMode} · ${result.latencyMs}ms${tokenSegment}${filesSegment}${imagesSegment}${audioSegment}${sessionSegment}]`,
          ];
          if (result.reasoning) {
            parts.push(`\n<reasoning>\n${result.reasoning}\n</reasoning>`);
          }
          parts.push(`\n${result.text}`);

          return {
            content: [{ type: 'text' as const, text: parts.join('\n') }],
          };
        } catch (err) {
          return errorResult(`Failed calling ${provider.name}/${modelCfg.id}: ${(err as Error).message}`);
        }
      } finally { if (sessionKey) busy.delete(sessionKey); }
    });
  }

  server.registerTool('call_extra_model', {
    title: 'Call Extra Model', inputSchema: callSchema,
    description: 'Short calls only. List enabled models first. Use filePaths and stable sessionId. For full implementations or potentially long tasks use submit_extra_model_job instead.',
  }, async (args, extra) => {
    const stats = new Activity(args.model, extra.signal);
    try {
      const reply = await execute(args, stats);
      stats.status = 'isError' in reply ? 'failed' : 'completed';
      return reply;
    } finally {
      if (extra.signal.aborted) stats.status = 'cancelled';
      else if (stats.status === 'running') stats.status = 'failed';
      stats.end = Date.now();
    }
  });
  server.registerTool('submit_extra_model_job', {
    description: 'Start a long call, same policy and options as call_extra_model. Returns a private in-memory jobId. Set timeoutSeconds for expected runtime. Keep this MCP process alive.',
    inputSchema: callSchema,
  }, async args => {
    try { return jsonContent(jobs.submit(args.model, stats => execute(args, stats))); }
    catch (err) { return errorResult((err as Error).message); }
  });
  const ticket = { jobId: z.string().uuid() };
  const missing = () => errorResult('Unknown or expired job ID in this MCP process.');
  server.registerTool('get_extra_model_job', {
    description: 'Check job status; waitSeconds waits up to 60s for completion without cancelling the job.',
    inputSchema: { ...ticket, waitSeconds: z.number().int().min(0).max(60).optional() },
  }, async ({jobId, waitSeconds}, extra) => {
    const job = jobs.get(jobId);
    if (!job) return missing();
    await job.wait(waitSeconds ?? 0, extra.signal);
    return jsonContent({ ...job.stats.view(), error: job.stats.status === 'failed' ? job.text : undefined });
  });
  server.registerTool('get_extra_model_result', {
    description: 'Read a completed job. Pass nextOffset as offset until null. Results expire after one hour or capacity eviction.',
    inputSchema: { ...ticket, offset: z.number().int().nonnegative().optional(), limit: z.number().int().min(1).max(32000).optional() },
  }, async ({jobId, offset, limit}) => {
    const job = jobs.get(jobId);
    if (!job) return missing();
    try { return jsonContent(job.page(offset ?? 0, limit ?? 12000)); }
    catch (err) { return errorResult((err as Error).message); }
  });
  server.registerTool('cancel_extra_model_job', {
    description: 'Abort an active upstream job. Completed results remain available.', inputSchema: ticket,
  }, async ({jobId}) => {
    const job = jobs.get(jobId);
    if (!job) return missing();
    job.cancel();
    return jsonContent(job.stats.view());
  });
  server.registerTool('app_get_jobs', {
    description: 'Recent call metrics only', inputSchema: {}, _meta: APP_ONLY_META,
  }, async () => jsonContent({ jobs: jobs.views() }));


  // ---------------------------------------------------------------------------
  // App-only tools (hidden from the model; used exclusively by the UI iframe)
  // ---------------------------------------------------------------------------

  server.registerTool(
    'app_get_state',
    {
      title: 'Get Extra Model State',
      description: 'App-only tool to read full Extra Model configuration with masked API keys.',
      inputSchema: {},
      _meta: APP_ONLY_META,
    },
    async () => {
      const data = await store.load();
      return jsonContent({
        configPath: store.filePath,
        dispatchMode: data.dispatchMode,
        language: data.language,
        stream: data.stream,
        requestTimeoutSeconds: data.requestTimeoutSeconds,
        update: toAppUpdateView(data.update),
        modalities: ALL_MODALITIES,
        reasoningEfforts: ALL_REASONING_EFFORTS,
        providers: store.toAppViews(data.providers),
      });
    },
  );

  server.registerTool(
    'app_set_call_settings',
    {
      title: 'Set Call Transport & Timeout Settings',
      description:
        'App-only tool to switch between SSE streaming (default) and non-streaming sync responses, and configure max wait timeout in seconds.',
      inputSchema: {
        stream: z.boolean().optional(),
        requestTimeoutSeconds: z
          .number()
          .min(MIN_CALL_TIMEOUT_SECONDS)
          .max(MAX_CALL_TIMEOUT_SECONDS)
          .optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const updated = await store.mutate((current) => {
        const nextStream = typeof args.stream === 'boolean' ? args.stream : current.stream;
        const nextTimeout =
          typeof args.requestTimeoutSeconds === 'number'
            ? normalizeTimeoutSeconds(args.requestTimeoutSeconds)
            : current.requestTimeoutSeconds;
        return {
          data: {
            ...current,
            stream: nextStream,
            requestTimeoutSeconds: nextTimeout,
          },
          result: { stream: nextStream, requestTimeoutSeconds: nextTimeout },
        };
      });
      return jsonContent(updated);
    },
  );

  server.registerTool(
    'app_set_update_settings',
    {
      title: 'Set Update Check Settings',
      description:
        'App-only tool to enable or disable automatic 12-hour GitHub Release update checks.',
      inputSchema: {
        autoCheck: z.boolean(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const updated = await store.mutate((current) => {
        const nextUpdate = {
          ...current.update,
          autoCheck: args.autoCheck,
        };
        return {
          data: { ...current, update: nextUpdate },
          result: nextUpdate,
        };
      });
      return jsonContent({ update: toAppUpdateView(updated) });
    },
  );

  server.registerTool(
    'app_check_updates',
    {
      title: 'Check GitHub Release Updates',
      description:
        'App-only tool to check GitHub public Releases API for a newer Extra Model release (read-only, zero local data uploaded). Respects 12h interval and autoCheck flag unless force=true.',
      inputSchema: {
        force: z
          .boolean()
          .optional()
          .describe('When true (manual one-click check), always query GitHub even if autoCheck is disabled or <12h since last check.'),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const currentData = await store.load();
      const force = Boolean(args.force);
      if (!force && !isUpdateCheckDue(currentData.update)) {
        return jsonContent({
          checked: false,
          update: toAppUpdateView(currentData.update),
        });
      }

      const nowIso = new Date().toISOString();
      try {
        const latest = await fetchLatestRelease(updateApiUrl);
        const saved = await store.mutate((current) => {
          const nextUpdate = {
            ...current.update,
            lastCheckedAt: nowIso,
            latestVersion: latest.version,
            latestReleaseName: latest.releaseName,
            latestReleaseNotes: latest.releaseNotes,
            latestReleaseUrl: latest.releaseUrl,
            latestPublishedAt: latest.publishedAt,
            lastError: undefined,
          };
          return {
            data: { ...current, update: nextUpdate },
            result: nextUpdate,
          };
        });
        return jsonContent({
          checked: true,
          update: toAppUpdateView(saved),
        });
      } catch (err) {
        const message = (err as Error).message || 'Update check failed';
        const saved = await store.mutate((current) => {
          const nextUpdate = {
            ...current.update,
            lastCheckedAt: nowIso,
            lastError: message,
          };
          return {
            data: { ...current, update: nextUpdate },
            result: nextUpdate,
          };
        });
        return jsonContent({
          checked: true,
          error: message,
          update: toAppUpdateView(saved),
        });
      }
    },
  );

  server.registerTool(
    'app_set_language',
    {
      title: 'Set UI Language',
      description: 'App-only tool to persist UI language preference (auto, zh, en).',
      inputSchema: {
        language: LANGUAGE_ENUM,
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      await store.mutate((current) => ({
        ...current,
        language: args.language,
      }));
      return jsonContent({ language: args.language });
    },
  );

  server.registerTool(
    'app_set_dispatch_mode',
    {
      title: 'Set Dispatch Mode',
      description: 'App-only tool to switch between auto collaboration (including /swarm) and manual-only dispatch.',
      inputSchema: {
        dispatchMode: DISPATCH_MODE_ENUM,
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      await store.mutate((current) => ({
        ...current,
        dispatchMode: args.dispatchMode,
      }));
      return jsonContent({ dispatchMode: args.dispatchMode });
    },
  );

  server.registerTool(
    'app_save_provider',
    {
      title: 'Save Provider',
      description: 'App-only tool to create or update a provider URL, API key, and metadata.',
      inputSchema: {
        id: z.string().optional(),
        name: z.string().min(1),
        protocol: PROTOCOL_ENUM,
        baseUrl: z.string().min(1),
        apiKey: z.string().optional(),
        clearApiKey: z.boolean().optional(),
        apiKeyEnv: z.string().optional(),
        enabled: z.boolean().optional(),
        sendStoreFalse: z.boolean().optional(),
        notes: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      let cleanUrl: string;
      try {
        cleanUrl = normalizeBaseUrl(args.baseUrl);
      } catch (err) {
        return errorResult((err as Error).message);
      }

      const savedId = await store.mutate<string>((current) => {
        const now = new Date().toISOString();
        const existingIndex = args.id
          ? current.providers.findIndex((p) => p.id === args.id)
          : -1;

        if (existingIndex >= 0) {
          const prev = current.providers[existingIndex];
          const nextApiKey = args.clearApiKey
            ? ''
            : args.apiKey !== undefined && args.apiKey.trim() !== ''
              ? args.apiKey.trim()
              : prev.apiKey ?? '';

          const updated: ProviderConfig = {
            ...prev,
            name: args.name.trim(),
            protocol: args.protocol,
            baseUrl: cleanUrl,
            apiKey: nextApiKey,
            apiKeyEnv: args.apiKeyEnv !== undefined ? args.apiKeyEnv.trim() : prev.apiKeyEnv ?? '',
            enabled: args.enabled ?? prev.enabled,
            sendStoreFalse:
              args.protocol === 'openai'
                ? args.sendStoreFalse !== undefined
                  ? args.sendStoreFalse
                  : Boolean(prev.sendStoreFalse)
                : false,
            notes: args.notes !== undefined ? args.notes.trim() : prev.notes ?? '',
            updatedAt: now,
          };
          const nextProviders = [...current.providers];
          nextProviders[existingIndex] = updated;
          return { data: { ...current, providers: nextProviders }, result: updated.id };
        }

        const newId = `prov_${crypto.randomBytes(5).toString('hex')}`;
        const created: ProviderConfig = {
          id: newId,
          name: args.name.trim(),
          protocol: args.protocol,
          baseUrl: cleanUrl,
          apiKey: args.apiKey?.trim() ?? '',
          apiKeyEnv: args.apiKeyEnv?.trim() ?? '',
          enabled: args.enabled !== false,
          sendStoreFalse: args.protocol === 'openai' ? Boolean(args.sendStoreFalse) : false,
          notes: args.notes?.trim() ?? '',
          models: [],
          updatedAt: now,
        };
        return {
          data: { ...current, providers: [...current.providers, created] },
          result: newId,
        };
      });

      const updatedStore = await store.load();
      return jsonContent({
        savedProviderId: savedId,
        providers: store.toAppViews(updatedStore.providers),
      });
    },
  );

  server.registerTool(
    'app_delete_provider',
    {
      title: 'Delete Provider',
      description: 'App-only tool to delete a configured provider.',
      inputSchema: {
        id: z.string().min(1),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      await store.mutate((current) => ({
        ...current,
        providers: current.providers.filter((p) => p.id !== args.id),
      }));
      const updatedStore = await store.load();
      return jsonContent({
        providers: store.toAppViews(updatedStore.providers),
      });
    },
  );

  server.registerTool(
    'app_toggle_provider',
    {
      title: 'Toggle Provider',
      description: 'App-only tool to enable or disable a provider.',
      inputSchema: {
        id: z.string().min(1),
        enabled: z.boolean(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      await store.mutate((current) => ({
        ...current,
        providers: current.providers.map((p) =>
          p.id === args.id ? { ...p, enabled: args.enabled, updatedAt: new Date().toISOString() } : p,
        ),
      }));
      const updatedStore = await store.load();
      return jsonContent({
        providers: store.toAppViews(updatedStore.providers),
      });
    },
  );

  server.registerTool(
    'app_test_provider',
    {
      title: 'Test Provider Connection',
      description: 'App-only tool to test connectivity with current or unsaved URL/Key values.',
      inputSchema: {
        id: z.string().optional(),
        protocol: PROTOCOL_ENUM,
        baseUrl: z.string().min(1),
        apiKey: z.string().optional(),
        apiKeyEnv: z.string().optional(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      let cleanUrl: string;
      try {
        cleanUrl = normalizeBaseUrl(args.baseUrl);
      } catch (err) {
        return jsonContent({ ok: false, latencyMs: 0, modelCount: 0, message: (err as Error).message });
      }

      const data = await store.load();
      const existing = args.id ? data.providers.find((p) => p.id === args.id) : undefined;
      const effectiveKey =
        args.apiKey !== undefined && args.apiKey.trim() !== ''
          ? args.apiKey.trim()
          : existing?.apiKey ?? '';
      const effectiveEnv =
        args.apiKeyEnv !== undefined ? args.apiKeyEnv.trim() : existing?.apiKeyEnv ?? '';

      const res = await testProviderConnection({
        protocol: args.protocol,
        baseUrl: cleanUrl,
        apiKey: effectiveKey,
        apiKeyEnv: effectiveEnv,
      });
      return jsonContent(res);
    },
  );

  server.registerTool(
    'app_fetch_models',
    {
      title: 'Fetch Provider Models',
      description:
        'App-only tool to auto-fetch remote models for a provider and merge them while preserving existing enablement and modality settings.',
      inputSchema: {
        id: z.string().min(1),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const current = await store.load();
      const target = current.providers.find((p) => p.id === args.id);
      if (!target) {
        return errorResult(`Provider "${args.id}" not found.`);
      }

      let fetched: { models: Array<{ id: string; label?: string }>; latencyMs: number };
      try {
        fetched = await fetchProviderModels(target);
      } catch (err) {
        return errorResult(`拉取模型列表失败: ${(err as Error).message}`);
      }

      const mergeSummary = await store.mutate<{ added: number; total: number }>((latest) => {
        const idx = latest.providers.findIndex((p) => p.id === args.id);
        if (idx < 0) {
          return { data: latest, result: { added: 0, total: 0 } };
        }
        const prov = latest.providers[idx];
        const existingMap = new Map<string, ModelConfig>(prov.models.map((m) => [m.id, m]));
        let added = 0;

        for (const remote of fetched.models) {
          const prev = existingMap.get(remote.id);
          if (prev) {
            existingMap.set(remote.id, {
              ...prev,
              label: prev.label === prev.id && remote.label ? remote.label : prev.label,
            });
          } else {
            added += 1;
            existingMap.set(remote.id, {
              id: remote.id,
              label: remote.label || remote.id,
              enabled: false, // New auto-fetched models default to disabled so user explicitly opts in.
              modalities: inferModalitiesFromModelId(remote.id, prov.protocol),
            });
          }
        }

        const mergedModels = Array.from(existingMap.values());
        const nextProviders = [...latest.providers];
        nextProviders[idx] = {
          ...prov,
          models: mergedModels,
          lastFetchedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };

        return {
          data: { ...latest, providers: nextProviders },
          result: { added, total: mergedModels.length },
        };
      });

      const updatedStore = await store.load();
      return jsonContent({
        added: mergeSummary.added,
        fetchedCount: fetched.models.length,
        latencyMs: fetched.latencyMs,
        providers: store.toAppViews(updatedStore.providers),
      });
    },
  );

  server.registerTool(
    'app_upsert_model',
    {
      title: 'Upsert Model Config',
      description: 'App-only tool to add or update a model under a provider (enablement, label, modalities, contextWindow, notes).',
      inputSchema: {
        providerId: z.string().min(1),
        model: z.object({
          id: z.string().min(1),
          label: z.string().optional(),
          enabled: z.boolean(),
          modalities: z.array(MODALITY_ENUM).min(1),
          reasoningEffort: REASONING_ENUM.optional().nullable(),
          contextWindow: z.number().int().positive().optional().nullable(),
          notes: z.string().optional(),
        }),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const modelId = args.model.id.trim();
      await store.mutate((current) => {
        const nextProviders = current.providers.map((p) => {
          if (p.id !== args.providerId) return p;
          const nextModels = [...p.models];
          const idx = nextModels.findIndex((m) => m.id === modelId);
          const nextModel: ModelConfig = {
            id: modelId,
            label: args.model.label?.trim() || modelId,
            enabled: args.model.enabled,
            modalities: Array.from(new Set(args.model.modalities)),
            reasoningEffort: args.model.reasoningEffort ?? undefined,
            contextWindow: args.model.contextWindow ?? undefined,
            notes: args.model.notes?.trim() || undefined,
          };
          if (idx >= 0) {
            nextModels[idx] = nextModel;
          } else {
            nextModels.unshift(nextModel);
          }
          return { ...p, models: nextModels, updatedAt: new Date().toISOString() };
        });
        return { ...current, providers: nextProviders };
      });

      const updatedStore = await store.load();
      return jsonContent({
        providers: store.toAppViews(updatedStore.providers),
      });
    },
  );

  server.registerTool(
    'app_delete_model',
    {
      title: 'Delete Model',
      description: 'App-only tool to remove a model entry from a provider.',
      inputSchema: {
        providerId: z.string().min(1),
        modelId: z.string().min(1),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      await store.mutate((current) => ({
        ...current,
        providers: current.providers.map((p) =>
          p.id === args.providerId
            ? {
                ...p,
                models: p.models.filter((m) => m.id !== args.modelId),
                updatedAt: new Date().toISOString(),
              }
            : p,
        ),
      }));

      const updatedStore = await store.load();
      return jsonContent({
        providers: store.toAppViews(updatedStore.providers),
      });
    },
  );

  server.registerTool(
    'app_batch_toggle_models',
    {
      title: 'Batch Toggle Models',
      description: 'App-only tool to enable or disable multiple models under a provider.',
      inputSchema: {
        providerId: z.string().min(1),
        modelIds: z.array(z.string()).min(1),
        enabled: z.boolean(),
      },
      _meta: APP_ONLY_META,
    },
    async (args) => {
      const targetIds = new Set(args.modelIds);
      await store.mutate((current) => ({
        ...current,
        providers: current.providers.map((p) => {
          if (p.id !== args.providerId) return p;
          return {
            ...p,
            models: p.models.map((m) => (targetIds.has(m.id) ? { ...m, enabled: args.enabled } : m)),
            updatedAt: new Date().toISOString(),
          };
        }),
      }));

      const updatedStore = await store.load();
      return jsonContent({
        providers: store.toAppViews(updatedStore.providers),
      });
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Ensure clean exit on parent disconnect or termination signals so no orphan process remains.
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    jobs.close();
    try {
      await server.close();
    } catch {
      // Ignore close errors during shutdown.
    }
    process.exit(0);
  };

  process.stdin.on('end', () => void shutdown());
  process.stdin.on('close', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGHUP', () => void shutdown());
}

main().catch((err) => {
  process.stderr.write(`[extra-model] Fatal error: ${(err as Error).stack || err}\n`);
  process.exit(1);
});
