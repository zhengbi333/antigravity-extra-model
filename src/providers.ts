import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CallExtraModelParams,
  ChatMessage,
  InvokeModelResult,
  ProtocolType,
  ProviderConfig,
  ReasoningEffort,
} from './types.js';

const REASONING_BUDGET_TOKENS: Record<Exclude<ReasoningEffort, 'auto' | 'none'>, number> = {
  low: 2048,
  medium: 8192,
  high: 16384,
  xhigh: 32768,
};
import { resolveProviderApiKey } from './store.js';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_ATTACHED_FILES = 10;
const MAX_ATTACHED_FILE_BYTES = 256 * 1024;
const MAX_ATTACHED_TOTAL_BYTES = 512 * 1024;
const DEFAULT_FETCH_TIMEOUT_MS = 20_000;
const DEFAULT_CALL_TIMEOUT_MS = 120_000;
const unsupportedCacheKeyTargets = new Set<string>();
const unsupportedAnthropicCacheControlTargets = new Set<string>();

const BLOCKED_SECRET_BASENAME_PATTERNS: readonly RegExp[] = [
  /^\.env(\..+)?$/i,
  /\.env$/i,
  /\.(pem|key|p12|pfx)$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)$/i,
  /^\.(npmrc|netrc|git-credentials|pypirc)$/i,
  /^(credentials|secrets|auth)\.json$/i,
  /^service[-_]?account.*\.json$/i,
];

function isPathInsideDir(targetPath: string, dirPath: string): boolean {
  const normTarget = path.resolve(targetPath);
  const normDir = path.resolve(dirPath);
  const rel =
    process.platform === 'win32'
      ? path.relative(normDir.toLowerCase(), normTarget.toLowerCase())
      : path.relative(normDir, normTarget);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function parseFilePathSpec(rawSpec: string): {
  filePath: string;
  startLine?: number;
  endLine?: number;
} {
  const trimmed = rawSpec.trim();
  const match = trimmed.match(/^(.*?)#L(\d+)(?:-L?(\d+))?$/i);
  if (!match) {
    return { filePath: trimmed };
  }
  const startLine = Number.parseInt(match[2], 10);
  const endLine = match[3] ? Number.parseInt(match[3], 10) : startLine;
  return {
    filePath: match[1],
    startLine: Number.isFinite(startLine) && startLine > 0 ? startLine : undefined,
    endLine: Number.isFinite(endLine) && endLine > 0 ? endLine : undefined,
  };
}

/**
 * Reads local text files directly on the MCP server (zero-copy: file contents are sent
 * straight to the configured external model without passing through Antigravity's LLM tokens).
 * Enforces strict secret-file and size guardrails.
 */
export async function formatAttachedFilesContext(
  filePaths?: string[],
  blockedDataDir?: string,
): Promise<{ contextBlock: string; fileCount: number; totalBytes: number }> {
  if (!filePaths || filePaths.length === 0) {
    return { contextBlock: '', fileCount: 0, totalBytes: 0 };
  }
  if (filePaths.length > MAX_ATTACHED_FILES) {
    throw new Error(`At most ${MAX_ATTACHED_FILES} filePaths may be attached in a single call.`);
  }

  let resolvedBlockedDir: string | undefined;
  if (blockedDataDir) {
    try {
      resolvedBlockedDir = await fs.realpath(blockedDataDir);
    } catch {
      resolvedBlockedDir = path.resolve(blockedDataDir);
    }
  }

  const sections: string[] = [];
  let totalBytes = 0;

  for (const raw of filePaths) {
    const { filePath, startLine, endLine } = parseFilePathSpec(raw);
    if (!filePath) continue;

    const resolvedPath = path.resolve(filePath);
    let realFilePath = resolvedPath;
    try {
      realFilePath = await fs.realpath(resolvedPath);
    } catch {
      throw new Error(`Attached file not found: ${resolvedPath}`);
    }

    if (
      resolvedBlockedDir &&
      (isPathInsideDir(realFilePath, resolvedBlockedDir) ||
        (blockedDataDir && isPathInsideDir(resolvedPath, blockedDataDir)))
    ) {
      throw new Error(`Access denied: cannot attach files from Extra Model plugin data directory.`);
    }

    const baseName = path.basename(realFilePath);
    if (BLOCKED_SECRET_BASENAME_PATTERNS.some((re) => re.test(baseName))) {
      throw new Error(`Access denied: "${baseName}" looks like a secret/credential file and cannot be attached.`);
    }

    const stat = await fs.stat(realFilePath);
    if (!stat.isFile()) {
      throw new Error(`Attached path is not a regular file: ${resolvedPath}`);
    }
    if (stat.size > MAX_ATTACHED_FILE_BYTES) {
      throw new Error(
        `Attached file "${baseName}" (${stat.size} bytes) exceeds ${MAX_ATTACHED_FILE_BYTES} byte limit. Use #L<start>-L<end> or split into smaller slices.`,
      );
    }

    const buf = await fs.readFile(realFilePath);
    const probeLen = Math.min(buf.length, 8192);
    for (let i = 0; i < probeLen; i += 1) {
      if (buf[i] === 0) {
        throw new Error(`Attached file "${baseName}" appears to be binary and cannot be attached via filePaths.`);
      }
    }

    let text = buf.toString('utf8');
    let label = resolvedPath;
    if (startLine !== undefined) {
      const lines = text.split(/\r?\n/);
      const from = Math.max(1, startLine);
      const to = Math.min(lines.length, Math.max(from, endLine ?? from));
      text = lines.slice(from - 1, to).join('\n');
      label = `${resolvedPath}#L${from}-L${to}`;
    }

    const sliceBytes = Buffer.byteLength(text, 'utf8');
    totalBytes += sliceBytes;
    if (totalBytes > MAX_ATTACHED_TOTAL_BYTES) {
      throw new Error(
        `Total attached file content exceeds ${MAX_ATTACHED_TOTAL_BYTES} bytes limit.`,
      );
    }

    sections.push(`<file path="${label}">\n${text}\n</file>`);
  }

  return {
    contextBlock:
      sections.length > 0 ? `<attached_files>\n${sections.join('\n\n')}\n</attached_files>` : '',
    fileCount: sections.length,
    totalBytes,
  };
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

interface ResolvedImage {
  mimeType: string;
  base64: string;
}

/**
 * Validates and normalizes an upstream base URL (HTTP/HTTPS only).
 */
export function normalizeBaseUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid Base URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}". Only http: and https: are allowed.`);
  }
  return rawUrl.trim().replace(/\/+$/, '');
}

/**
 * Builds an endpoint URL without duplicating version prefixes like /v1 or /v1beta.
 */
export function buildEndpointUrl(baseUrl: string, protocol: ProtocolType, suffix: string): string {
  const cleanBase = normalizeBaseUrl(baseUrl);
  const parsed = new URL(cleanBase);
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const [suffixPath, suffixQuery] = suffix.split('?');
  const normalizedSuffixPath = suffixPath.startsWith('/') ? suffixPath : `/${suffixPath}`;

  if (protocol === 'gemini') {
    parsed.pathname = /\/v1(beta|alpha)?$/i.test(cleanPath)
      ? `${cleanPath}${normalizedSuffixPath}`
      : `${cleanPath}/v1beta${normalizedSuffixPath}`;
  } else {
    parsed.pathname = /\/v\d+(alpha|beta)?$/i.test(cleanPath)
      ? `${cleanPath}${normalizedSuffixPath}`
      : `${cleanPath}/v1${normalizedSuffixPath}`;
  }

  if (suffixQuery) {
    const extraParams = new URLSearchParams(suffixQuery);
    for (const [k, v] of extraParams.entries()) {
      if (!parsed.searchParams.has(k)) {
        parsed.searchParams.set(k, v);
      }
    }
  }
  return parsed.toString();
}

function redactErrorText(text: string, secret: string): string {
  if (!secret) return text;
  return text.split(secret).join('[REDACTED]');
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  secretToRedact: string,
): Promise<{ ok: boolean; status: number; data: unknown; rawText: string }> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const rawText = await response.text();
  let data: unknown = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const safeBody = redactErrorText(rawText, secretToRedact).slice(0, 600);
    const extracted =
      (data as { error?: { message?: string }; message?: string } | null)?.error?.message ??
      (data as { message?: string } | null)?.message;
    const msg = extracted ? redactErrorText(String(extracted), secretToRedact) : safeBody || response.statusText;
    return { ok: false, status: response.status, data, rawText: msg };
  }
  return { ok: true, status: response.status, data, rawText };
}

function buildAuthHeaders(protocol: ProtocolType, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (protocol === 'openai') {
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
  } else if (protocol === 'anthropic') {
    if (apiKey) headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (protocol === 'gemini') {
    if (apiKey) headers['x-goog-api-key'] = apiKey;
  }
  return headers;
}

/**
 * Fetches available model IDs from an upstream OpenAI, Anthropic, or Gemini endpoint.
 */
export async function fetchProviderModels(
  provider: Pick<ProviderConfig, 'protocol' | 'baseUrl' | 'apiKey' | 'apiKeyEnv'>,
): Promise<{ models: Array<{ id: string; label?: string }>; latencyMs: number }> {
  const apiKey = resolveProviderApiKey(provider);
  const startedAt = Date.now();
  const headers = buildAuthHeaders(provider.protocol, apiKey);

  const endpoint =
    provider.protocol === 'gemini'
      ? buildEndpointUrl(provider.baseUrl, 'gemini', '/models?pageSize=200')
      : buildEndpointUrl(provider.baseUrl, provider.protocol, '/models');

  const res = await fetchJsonWithTimeout(
    endpoint,
    { method: 'GET', headers },
    DEFAULT_FETCH_TIMEOUT_MS,
    apiKey,
  );
  const latencyMs = Date.now() - startedAt;

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${res.rawText}`);
  }

  const parsed = res.data as Record<string, unknown> | null;
  const models: Array<{ id: string; label?: string }> = [];

  if (provider.protocol === 'gemini') {
    const list = Array.isArray(parsed?.models) ? parsed.models : [];
    for (const item of list) {
      const rec = item as { name?: string; displayName?: string };
      if (typeof rec.name === 'string' && rec.name.trim()) {
        const cleanId = rec.name.replace(/^models\//, '').trim();
        models.push({ id: cleanId, label: rec.displayName?.trim() || cleanId });
      }
    }
  } else {
    const list = Array.isArray(parsed?.data)
      ? parsed.data
      : Array.isArray(parsed?.models)
        ? parsed.models
        : [];
    for (const item of list) {
      if (typeof item === 'string' && item.trim()) {
        models.push({ id: item.trim() });
      } else if (item && typeof item === 'object') {
        const rec = item as { id?: string; display_name?: string; name?: string };
        const id = (rec.id ?? rec.name ?? '').trim();
        if (id) {
          models.push({ id, label: rec.display_name?.trim() || id });
        }
      }
    }
  }

  // Deduplicate while preserving order.
  const seen = new Set<string>();
  const deduped: Array<{ id: string; label?: string }> = [];
  for (const m of models) {
    if (!seen.has(m.id)) {
      seen.add(m.id);
      deduped.push(m);
    }
  }

  return { models: deduped, latencyMs };
}

/**
 * Tests connectivity against a provider without mutating stored models.
 */
export async function testProviderConnection(
  provider: Pick<ProviderConfig, 'protocol' | 'baseUrl' | 'apiKey' | 'apiKeyEnv'>,
): Promise<{ ok: boolean; latencyMs: number; modelCount: number; message: string }> {
  const startedAt = Date.now();
  try {
    const { models, latencyMs } = await fetchProviderModels(provider);
    return {
      ok: true,
      latencyMs,
      modelCount: models.length,
      message: `连接成功 (${latencyMs}ms)，远端返回 ${models.length} 个模型`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      modelCount: 0,
      message: (err as Error).message,
    };
  }
}

async function resolveImages(imagePaths?: string[]): Promise<ResolvedImage[]> {
  if (!imagePaths || imagePaths.length === 0) return [];
  const results: ResolvedImage[] = [];

  for (const item of imagePaths) {
    const trimmed = item.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('data:image/')) {
      const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/.exec(trimmed);
      if (!match) {
        throw new Error('Invalid base64 data URL for image');
      }
      results.push({ mimeType: match[1], base64: match[2] });
      continue;
    }

    const resolvedPath = path.resolve(trimmed);
    const ext = path.extname(resolvedPath).toLowerCase();
    const mimeType = IMAGE_MIME_BY_EXT[ext];
    if (!mimeType) {
      throw new Error(`Unsupported image extension "${ext}". Supported: png, jpg, jpeg, webp, gif.`);
    }
    const stat = await fs.stat(resolvedPath);
    if (!stat.isFile()) {
      throw new Error(`Image path is not a file: ${resolvedPath}`);
    }
    if (stat.size > MAX_IMAGE_BYTES) {
      throw new Error(`Image "${resolvedPath}" exceeds 10 MiB limit`);
    }
    const buf = await fs.readFile(resolvedPath);
    results.push({ mimeType, base64: buf.toString('base64') });
  }

  return results;
}

function normalizeMessages(params: CallExtraModelParams): ChatMessage[] {
  const list: ChatMessage[] = [];
  if (Array.isArray(params.messages)) {
    for (const msg of params.messages) {
      if (msg && typeof msg.content === 'string' && msg.content.trim()) {
        list.push({ role: msg.role, content: msg.content });
      }
    }
  }
  if (params.prompt && params.prompt.trim()) {
    list.push({ role: 'user', content: params.prompt });
  }
  if (list.length === 0) {
    throw new Error('Either "prompt" or non-empty "messages" must be provided.');
  }
  return list;
}

function extractOpenAITextContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .join('');
  }
  return '';
}

/**
 * Invokes an enabled model on a configured upstream provider.
 */
export async function invokeExtraModel(
  provider: ProviderConfig,
  modelId: string,
  params: CallExtraModelParams,
): Promise<InvokeModelResult> {
  const apiKey = resolveProviderApiKey(provider);
  const headers = buildAuthHeaders(provider.protocol, apiKey);
  const messages = normalizeMessages(params);
  const images = await resolveImages(params.imagePaths);
  const startedAt = Date.now();

  if (provider.protocol === 'openai') {
    const endpoint = buildEndpointUrl(provider.baseUrl, 'openai', '/chat/completions');
    const payloadMessages: Array<Record<string, unknown>> = [];

    if (params.systemPrompt?.trim()) {
      payloadMessages.push({ role: 'system', content: params.systemPrompt.trim() });
    }

    const lastUserIdx = [...messages].reverse().findIndex((m) => m.role === 'user');
    const attachIdx = lastUserIdx >= 0 ? messages.length - 1 - lastUserIdx : -1;

    messages.forEach((msg, idx) => {
      if (idx === attachIdx && images.length > 0) {
        const parts: Array<Record<string, unknown>> = [{ type: 'text', text: msg.content }];
        for (const img of images) {
          parts.push({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
          });
        }
        payloadMessages.push({ role: msg.role, content: parts });
      } else {
        payloadMessages.push({ role: msg.role, content: msg.content });
      }
    });

    const body: Record<string, unknown> = {
      model: modelId,
      messages: payloadMessages,
    };
    if (typeof params.temperature === 'number') body.temperature = params.temperature;
    if (typeof params.maxTokens === 'number') body.max_tokens = params.maxTokens;
    if (params.reasoningEffort && params.reasoningEffort !== 'auto') {
      body.reasoning_effort = params.reasoningEffort;
    }
    const targetKey = `${provider.id}::${modelId}`;
    const sentCacheKey = Boolean(params.cacheKey && !unsupportedCacheKeyTargets.has(targetKey));
    if (sentCacheKey) {
      body.prompt_cache_key = params.cacheKey;
    }

    let res = await fetchJsonWithTimeout(
      endpoint,
      { method: 'POST', headers, body: JSON.stringify(body) },
      DEFAULT_CALL_TIMEOUT_MS,
      apiKey,
    );
    if (
      !res.ok &&
      sentCacheKey &&
      (res.status === 400 || res.status === 422) &&
      /prompt_cache_key|unknown|unrecognized|extra_forbidden|additional properties/i.test(res.rawText)
    ) {
      unsupportedCacheKeyTargets.add(targetKey);
      delete body.prompt_cache_key;
      res = await fetchJsonWithTimeout(
        endpoint,
        { method: 'POST', headers, body: JSON.stringify(body) },
        DEFAULT_CALL_TIMEOUT_MS,
        apiKey,
      );
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.rawText}`);

    const parsed = res.data as {
      choices?: Array<{
        finish_reason?: string;
        message?: { content?: unknown; reasoning_content?: string; reasoning?: string };
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
        prompt_cache_hit_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
        prompt_tokens_details?: {
          cached_tokens?: number;
          cache_creation_tokens?: number;
        };
      };
    };

    const choice = parsed?.choices?.[0];
    const text = extractOpenAITextContent(choice?.message?.content);
    const reasoning = choice?.message?.reasoning_content ?? choice?.message?.reasoning;
    const cachedTokens =
      parsed?.usage?.prompt_tokens_details?.cached_tokens ??
      parsed?.usage?.prompt_cache_hit_tokens ??
      parsed?.usage?.cache_read_input_tokens;
    const cacheCreationTokens =
      parsed?.usage?.cache_creation_input_tokens ??
      parsed?.usage?.prompt_tokens_details?.cache_creation_tokens;
    return {
      text,
      reasoning: typeof reasoning === 'string' && reasoning.trim() ? reasoning : undefined,
      finishReason: choice?.finish_reason,
      usage: parsed?.usage
        ? {
            promptTokens: parsed.usage.prompt_tokens,
            completionTokens: parsed.usage.completion_tokens,
            totalTokens: parsed.usage.total_tokens,
            cachedTokens: typeof cachedTokens === 'number' ? cachedTokens : undefined,
            cacheCreationTokens:
              typeof cacheCreationTokens === 'number' ? cacheCreationTokens : undefined,
          }
        : undefined,
      latencyMs: Date.now() - startedAt,
    };
  }

  if (provider.protocol === 'anthropic') {
    const endpoint = buildEndpointUrl(provider.baseUrl, 'anthropic', '/messages');
    const systemParts: string[] = [];
    if (params.systemPrompt?.trim()) systemParts.push(params.systemPrompt.trim());

    const nonSystem = messages.filter((m) => {
      if (m.role === 'system') {
        systemParts.push(m.content);
        return false;
      }
      return true;
    });
    if (nonSystem.length === 0) {
      throw new Error(
        'Anthropic protocol requires at least one non-system ("user" or "assistant") message or "prompt".',
      );
    }

    const lastUserIdx = [...nonSystem].reverse().findIndex((m) => m.role === 'user');
    const attachIdx = lastUserIdx >= 0 ? nonSystem.length - 1 - lastUserIdx : -1;
    const targetKey = `${provider.id}::${modelId}`;
    const useCacheControl = !unsupportedAnthropicCacheControlTargets.has(targetKey);

    const buildAnthropicPayload = (withCacheControl: boolean): Record<string, unknown> => {
      const anthropicMessages = nonSystem.map((msg, idx) => {
        // Place ephemeral breakpoints on the latest message (to write cache for next turn)
        // and on the previous user turn (idx === length - 3) for exact multi-turn cache reads.
        const isCacheBreakpoint =
          withCacheControl &&
          (idx === nonSystem.length - 1 ||
            (nonSystem.length >= 3 && idx === nonSystem.length - 3));
        if (idx === attachIdx && images.length > 0) {
          const blocks: Array<Record<string, unknown>> = images.map((img) => ({
            type: 'image',
            source: { type: 'base64', media_type: img.mimeType, data: img.base64 },
          }));
          const textBlock: Record<string, unknown> = { type: 'text', text: msg.content };
          if (isCacheBreakpoint) textBlock.cache_control = { type: 'ephemeral' };
          blocks.push(textBlock);
          return { role: msg.role, content: blocks };
        }
        if (isCacheBreakpoint) {
          return {
            role: msg.role,
            content: [
              {
                type: 'text',
                text: msg.content,
                cache_control: { type: 'ephemeral' },
              },
            ],
          };
        }
        return { role: msg.role, content: msg.content };
      });

      const payload: Record<string, unknown> = {
        model: modelId,
        max_tokens: params.maxTokens ?? 4096,
        messages: anthropicMessages,
      };
      if (systemParts.length > 0) {
        const joinedSystem = systemParts.join('\n\n');
        payload.system = withCacheControl
          ? [{ type: 'text', text: joinedSystem, cache_control: { type: 'ephemeral' } }]
          : joinedSystem;
      }

      const effort = params.reasoningEffort;
      if (effort && effort !== 'auto' && effort !== 'none') {
        const budget = REASONING_BUDGET_TOKENS[effort];
        payload.thinking = { type: 'enabled', budget_tokens: budget };
        if ((payload.max_tokens as number) <= budget) {
          payload.max_tokens = budget + 2048;
        }
        // Anthropic extended thinking requires temperature to be omitted or 1.
      } else if (typeof params.temperature === 'number') {
        payload.temperature = params.temperature;
      }
      return payload;
    };

    let body = buildAnthropicPayload(useCacheControl);
    let res = await fetchJsonWithTimeout(
      endpoint,
      { method: 'POST', headers, body: JSON.stringify(body) },
      DEFAULT_CALL_TIMEOUT_MS,
      apiKey,
    );
    if (
      !res.ok &&
      useCacheControl &&
      (res.status === 400 || res.status === 422) &&
      /cache_control/i.test(res.rawText)
    ) {
      unsupportedAnthropicCacheControlTargets.add(targetKey);
      body = buildAnthropicPayload(false);
      res = await fetchJsonWithTimeout(
        endpoint,
        { method: 'POST', headers, body: JSON.stringify(body) },
        DEFAULT_CALL_TIMEOUT_MS,
        apiKey,
      );
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.rawText}`);

    const parsed = res.data as {
      content?: Array<{ type?: string; text?: string; thinking?: string }>;
      stop_reason?: string;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
    };

    const blocks = Array.isArray(parsed?.content) ? parsed.content : [];
    const text = blocks
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n');
    const thinking = blocks
      .filter((b) => b.type === 'thinking' && typeof b.thinking === 'string')
      .map((b) => b.thinking)
      .join('\n');

    const cachedTokens = parsed?.usage?.cache_read_input_tokens;
    const cacheCreationTokens = parsed?.usage?.cache_creation_input_tokens;
    const promptTokens = parsed?.usage
      ? (parsed.usage.input_tokens ?? 0) + (cachedTokens ?? 0) + (cacheCreationTokens ?? 0)
      : undefined;

    return {
      text,
      reasoning: thinking.trim() ? thinking : undefined,
      finishReason: parsed?.stop_reason,
      usage: parsed?.usage
        ? {
            promptTokens,
            completionTokens: parsed.usage.output_tokens,
            totalTokens: (promptTokens ?? 0) + (parsed.usage.output_tokens ?? 0),
            cachedTokens: typeof cachedTokens === 'number' ? cachedTokens : undefined,
            cacheCreationTokens:
              typeof cacheCreationTokens === 'number' ? cacheCreationTokens : undefined,
          }
        : undefined,
      latencyMs: Date.now() - startedAt,
    };
  }

  // Gemini native protocol
  const cleanModel = encodeURIComponent(modelId.replace(/^models\//, ''));
  const endpoint = buildEndpointUrl(provider.baseUrl, 'gemini', `/models/${cleanModel}:generateContent`);
  const systemParts: string[] = [];
  if (params.systemPrompt?.trim()) systemParts.push(params.systemPrompt.trim());

  const nonSystem = messages.filter((m) => {
    if (m.role === 'system') {
      systemParts.push(m.content);
      return false;
    }
    return true;
  });
  if (nonSystem.length === 0) {
    throw new Error(
      'Gemini protocol requires at least one non-system ("user" or "assistant") message or "prompt".',
    );
  }

  const lastUserIdx = [...nonSystem].reverse().findIndex((m) => m.role === 'user');
  const attachIdx = lastUserIdx >= 0 ? nonSystem.length - 1 - lastUserIdx : -1;

  const contents = nonSystem.map((msg, idx) => {
    const parts: Array<Record<string, unknown>> = [{ text: msg.content }];
    if (idx === attachIdx && images.length > 0) {
      for (const img of images) {
        parts.push({ inlineData: { mimeType: img.mimeType, data: img.base64 } });
      }
    }
    return {
      role: msg.role === 'assistant' ? 'model' : 'user',
      parts,
    };
  });

  const body: Record<string, unknown> = { contents };
  if (systemParts.length > 0) {
    body.systemInstruction = { parts: [{ text: systemParts.join('\n\n') }] };
  }
  const generationConfig: Record<string, unknown> = {};
  if (typeof params.temperature === 'number') generationConfig.temperature = params.temperature;
  if (typeof params.maxTokens === 'number') generationConfig.maxOutputTokens = params.maxTokens;
  if (params.reasoningEffort && params.reasoningEffort !== 'auto') {
    if (params.reasoningEffort === 'none') {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    } else {
      generationConfig.thinkingConfig = {
        thinkingBudget: REASONING_BUDGET_TOKENS[params.reasoningEffort],
      };
    }
  }
  if (Object.keys(generationConfig).length > 0) body.generationConfig = generationConfig;

  const res = await fetchJsonWithTimeout(
    endpoint,
    { method: 'POST', headers, body: JSON.stringify(body) },
    DEFAULT_CALL_TIMEOUT_MS,
    apiKey,
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.rawText}`);

  const parsed = res.data as {
    candidates?: Array<{
      finishReason?: string;
      content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
      cachedContentTokenCount?: number;
    };
  };

  const parts = parsed?.candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .filter((p) => !p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('');
  const thoughts = parts
    .filter((p) => p.thought && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n');

  return {
    text,
    reasoning: thoughts.trim() ? thoughts : undefined,
    finishReason: parsed?.candidates?.[0]?.finishReason,
    usage: parsed?.usageMetadata
      ? {
          promptTokens: parsed.usageMetadata.promptTokenCount,
          completionTokens: parsed.usageMetadata.candidatesTokenCount,
          totalTokens: parsed.usageMetadata.totalTokenCount,
          cachedTokens:
            typeof parsed.usageMetadata.cachedContentTokenCount === 'number'
              ? parsed.usageMetadata.cachedContentTokenCount
              : undefined,
        }
      : undefined,
    latencyMs: Date.now() - startedAt,
  };
}
