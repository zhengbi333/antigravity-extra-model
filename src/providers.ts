import { activity, recordText } from './jobs.js';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type {
  CallExtraModelParams,
  ChatMessage,
  GeneratedImageArtifact,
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
import {
  isDedicatedImageGenModelId,
  normalizeTimeoutSeconds,
  resolveDefaultDataDir,
  resolveProviderApiKey,
} from './store.js';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const MAX_MEDIA_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_MEDIA_ATTACHMENTS = 10;
const MAX_ATTACHED_FILES = 10;
const MAX_ATTACHED_FILE_BYTES = 256 * 1024;
const MAX_ATTACHED_TOTAL_BYTES = 512 * 1024;
const DEFAULT_FETCH_TIMEOUT_MS = 20_000;
const unsupportedCacheKeyTargets = new Set<string>();
const unsupportedStoreTargets = new Set<string>();
const unsupportedStreamOptionsTargets = new Set<string>();
const unsupportedReasoningEffortTargets = new Set<string>();
const unsupportedOpenAICacheControlTargets = new Set<string>();
const unsupportedAnthropicCacheControlTargets = new Set<string>();
const unsupportedAnthropicBetaTargets = new Set<string>();
const unsupportedAnthropicMetadataTargets = new Set<string>();
const adaptiveAnthropicThinkingTargets = new Set<string>();

function isClaudeModelId(modelId: string): boolean {
  return /claude|anthropic/i.test(modelId);
}

function deriveAnthropicStickyUserId(cacheScope: string): string {
  const hash = crypto.createHash('sha256').update(cacheScope).digest('hex');
  const uuidHex = crypto.createHash('md5').update(cacheScope).digest('hex');
  const uuid = `${uuidHex.slice(0, 8)}-${uuidHex.slice(8, 12)}-4${uuidHex.slice(13, 16)}-a${uuidHex.slice(17, 20)}-${uuidHex.slice(20, 32)}`;
  return `user_${hash}_account__session_${uuid}`;
}

function detectImageTypeFromBuffer(buf: Buffer, mimeHint?: string): { mimeType: string; ext: string } {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  if (buf.length >= 6 && buf.subarray(0, 4).toString('ascii') === 'GIF8') {
    return { mimeType: 'image/gif', ext: 'gif' };
  }
  const lower = (mimeHint ?? '').toLowerCase();
  if (lower.includes('jpeg') || lower.includes('jpg')) return { mimeType: 'image/jpeg', ext: 'jpg' };
  if (lower.includes('webp')) return { mimeType: 'image/webp', ext: 'webp' };
  if (lower.includes('gif')) return { mimeType: 'image/gif', ext: 'gif' };
  return { mimeType: 'image/png', ext: 'png' };
}

async function saveGeneratedImageBuffer(
  buf: Buffer,
  outputDir: string,
  mimeHint?: string,
  revisedPrompt?: string,
): Promise<GeneratedImageArtifact> {
  const { mimeType, ext } = detectImageTypeFromBuffer(buf, mimeHint);
  await fs.mkdir(outputDir, { recursive: true });
  const fileName = `img_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.${ext}`;
  const fullPath = path.join(outputDir, fileName);
  await fs.writeFile(fullPath, buf);
  return {
    path: fullPath,
    mimeType,
    bytes: buf.length,
    revisedPrompt,
  };
}

async function downloadImageUrlToFile(
  rawUrl: string,
  outputDir: string,
  timeoutMs: number,
  secretToRedact: string,
  revisedPrompt?: string,
): Promise<GeneratedImageArtifact> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid generated image URL returned by upstream: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported generated image URL protocol: ${parsed.protocol}`);
  }
  const deadline = createDeadline(timeoutMs);
  try {
    const response = await fetch(parsed.toString(), { signal: deadline.signal });
    if (!response.ok) {
      throw new Error(`Failed downloading generated image (HTTP ${response.status})`);
    }
    const contentType = response.headers.get('content-type') ?? undefined;
    const arrayBuf = await response.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    return await saveGeneratedImageBuffer(buf, outputDir, contentType, revisedPrompt);
  } catch (err) {
    if (deadline.timedOut()) {
      throw formatTimeoutError(timeoutMs);
    }
    throw new Error(redactErrorText((err as Error).message || String(err), secretToRedact));
  } finally {
    deadline.dispose();
  }
}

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

async function normalizeBlockedDir(blockedDataDir?: string): Promise<string | undefined> {
  if (!blockedDataDir) return undefined;
  try {
    return await fs.realpath(blockedDataDir);
  } catch {
    return path.resolve(blockedDataDir);
  }
}

async function readSafeLocalFileBuffer(
  rawPath: string,
  options: {
    kindLabel: string;
    blockedDataDir?: string;
    resolvedBlockedDir?: string;
    allowedDataSubdir?: string;
    allowedRawDataSubdir?: string;
    maxBytes: number;
    maxBytesError: (baseName: string, resolvedPath: string, size: number) => string;
    remainingBudget?: number;
    budgetError?: string;
  },
): Promise<{
  resolvedPath: string;
  realFilePath: string;
  baseName: string;
  buf: Buffer;
}> {
  const resolvedPath = path.resolve(rawPath);
  let realFilePath = resolvedPath;
  try {
    realFilePath = await fs.realpath(resolvedPath);
  } catch {
    throw new Error(`${options.kindLabel} file not found: ${resolvedPath}`);
  }

  if (options.resolvedBlockedDir) {
    const insideBlocked =
      isPathInsideDir(realFilePath, options.resolvedBlockedDir) ||
      (options.blockedDataDir && isPathInsideDir(resolvedPath, options.blockedDataDir));
    if (insideBlocked) {
      const realAllowed =
        options.allowedDataSubdir && isPathInsideDir(realFilePath, options.allowedDataSubdir);
      const rawAllowed =
        (options.allowedRawDataSubdir && isPathInsideDir(resolvedPath, options.allowedRawDataSubdir)) ||
        (options.allowedDataSubdir && isPathInsideDir(resolvedPath, options.allowedDataSubdir));
      if (!(realAllowed && rawAllowed)) {
        throw new Error(`Access denied: cannot attach files from Extra Model plugin data directory.`);
      }
    }
  }

  const baseName = path.basename(realFilePath);
  if (BLOCKED_SECRET_BASENAME_PATTERNS.some((re) => re.test(baseName))) {
    throw new Error(
      `Access denied: "${baseName}" looks like a secret/credential file and cannot be attached.`,
    );
  }

  // Check regular-file type before open() so POSIX FIFOs/pipes cannot block.
  const preStat = await fs.stat(realFilePath);
  if (!preStat.isFile()) {
    throw new Error(`${options.kindLabel} path is not a regular file: ${resolvedPath}`);
  }
  if (preStat.size > options.maxBytes) {
    throw new Error(options.maxBytesError(baseName, resolvedPath, preStat.size));
  }
  if (options.remainingBudget !== undefined && preStat.size > options.remainingBudget) {
    throw new Error(options.budgetError ?? 'Total attached media size exceeds limit.');
  }

  const effectiveMax =
    options.remainingBudget !== undefined
      ? Math.min(options.maxBytes, Math.max(0, options.remainingBudget))
      : options.maxBytes;
  const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await fs.open(realFilePath, openFlags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw new Error(`${options.kindLabel} path is not a regular file: ${resolvedPath}`);
    }
    if (stat.size > options.maxBytes) {
      throw new Error(options.maxBytesError(baseName, resolvedPath, stat.size));
    }
    if (options.remainingBudget !== undefined && stat.size > options.remainingBudget) {
      throw new Error(options.budgetError ?? 'Total attached media size exceeds limit.');
    }

    const chunks: Buffer[] = [];
    let totalRead = 0;
    const chunkBuf = Buffer.allocUnsafe(64 * 1024);
    while (true) {
      const { bytesRead } = await handle.read(chunkBuf, 0, chunkBuf.length, totalRead);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
      if (totalRead > options.maxBytes) {
        throw new Error(options.maxBytesError(baseName, resolvedPath, totalRead));
      }
      if (options.remainingBudget !== undefined && totalRead > options.remainingBudget) {
        throw new Error(options.budgetError ?? 'Total attached media size exceeds limit.');
      }
      chunks.push(Buffer.from(chunkBuf.subarray(0, bytesRead)));
    }
    if (totalRead > effectiveMax) {
      throw new Error(options.budgetError ?? 'Total attached media size exceeds limit.');
    }
    const buf = totalRead === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, totalRead);
    return { resolvedPath, realFilePath, baseName, buf };
  } finally {
    await handle.close();
  }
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

  const resolvedBlockedDir = await normalizeBlockedDir(blockedDataDir);
  const sections: string[] = [];
  let totalBytes = 0;

  for (const raw of filePaths) {
    const { filePath, startLine, endLine } = parseFilePathSpec(raw);
    if (!filePath) continue;

    const { resolvedPath, baseName, buf } = await readSafeLocalFileBuffer(filePath, {
      kindLabel: 'Attached',
      blockedDataDir,
      resolvedBlockedDir,
      maxBytes: MAX_ATTACHED_FILE_BYTES,
      maxBytesError: (name, _p, size) =>
        `Attached file "${name}" (${size} bytes) exceeds ${MAX_ATTACHED_FILE_BYTES} byte limit. Use #L<start>-L<end> or split into smaller slices.`,
    });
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

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const IMAGE_MIME_ALIASES: Readonly<Record<string, string>> = {
  'image/png': 'image/png',
  'image/jpeg': 'image/jpeg',
  'image/jpg': 'image/jpeg',
  'image/webp': 'image/webp',
  'image/gif': 'image/gif',
};

const OPENAI_AUDIO_FORMAT_BY_MIME: Readonly<Record<string, 'wav' | 'mp3'>> = {
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/wave': 'wav',
  'audio/vnd.wave': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
};

const OPENAI_AUDIO_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
};

const OPENAI_AUDIO_MIME_ALIASES: Readonly<Record<string, string>> = {
  'audio/wav': 'audio/wav',
  'audio/x-wav': 'audio/wav',
  'audio/wave': 'audio/wav',
  'audio/vnd.wave': 'audio/wav',
  'audio/mpeg': 'audio/mpeg',
  'audio/mp3': 'audio/mpeg',
};

const GEMINI_AUDIO_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ...OPENAI_AUDIO_MIME_BY_EXT,
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.aiff': 'audio/aiff',
  '.aif': 'audio/aiff',
  '.webm': 'audio/webm',
  '.m4a': 'audio/mp4',
};

const GEMINI_AUDIO_MIME_ALIASES: Readonly<Record<string, string>> = {
  ...OPENAI_AUDIO_MIME_ALIASES,
  'audio/ogg': 'audio/ogg',
  'audio/vorbis': 'audio/ogg',
  'audio/flac': 'audio/flac',
  'audio/x-flac': 'audio/flac',
  'audio/aac': 'audio/aac',
  'audio/aiff': 'audio/aiff',
  'audio/x-aiff': 'audio/aiff',
  'audio/webm': 'audio/webm',
  'audio/mp4': 'audio/mp4',
  'audio/m4a': 'audio/mp4',
  'audio/x-m4a': 'audio/mp4',
};

interface ResolvedMedia {
  mimeType: string;
  base64: string;
  byteLength: number;
}

type ResolvedImage = ResolvedMedia;

interface ResolvedAudio extends ResolvedMedia {
  format?: 'wav' | 'mp3';
}

interface MediaResolveOptions {
  kindLabel: 'Image' | 'Audio';
  mimeByExt: Readonly<Record<string, string>>;
  mimeAliases: Readonly<Record<string, string>>;
  maxBytes: number;
  maxBytesLabel: string;
  blockedDataDir?: string;
  allowGeneratedImagesSubdir?: boolean;
  budget: { remainingBytes: number };
  unsupportedExtError: (ext: string) => string;
  unsupportedMimeError: (mime: string) => string;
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

function createDeadline(timeoutMs: number): {
  signal: AbortSignal;
  timedOut: () => boolean;
  dispose: () => void;
} {
  const controller = new AbortController();
  const parent = activity.getStore()?.signal;
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
  }, timeoutMs);
  return {
    signal: parent ? AbortSignal.any([parent, controller.signal]) : controller.signal,
    timedOut: () => expired,
    dispose: () => clearTimeout(timer),
  };
}

function formatTimeoutError(timeoutMs: number): Error {
  const seconds = Math.max(1, Math.round(timeoutMs / 1000));
  return new Error(`Request exceeded max wait timeout of ${seconds}s`);
}

async function readHttpFailure(
  response: Response,
  secretToRedact: string,
): Promise<{ ok: false; status: number; data: unknown; rawText: string }> {
  const rawText = await response.text();
  let data: unknown = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = null;
  }
  const safeBody = redactErrorText(rawText, secretToRedact).slice(0, 600);
  const extracted =
    (data as { error?: { message?: string }; message?: string } | null)?.error?.message ??
    (data as { message?: string } | null)?.message;
  const msg = extracted
    ? redactErrorText(String(extracted), secretToRedact)
    : safeBody || response.statusText;
  return { ok: false, status: response.status, data, rawText: msg };
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  secretToRedact: string,
): Promise<{ ok: boolean; status: number; data: unknown; rawText: string }> {
  const deadline = createDeadline(timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      signal: deadline.signal,
    });
    if (!response.ok) {
      return await readHttpFailure(response, secretToRedact);
    }
    const rawText = await response.text();
    let data: unknown = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = null;
    }
    return { ok: true, status: response.status, data, rawText };
  } catch (err) {
    if (deadline.timedOut()) {
      throw formatTimeoutError(timeoutMs);
    }
    throw new Error(redactErrorText((err as Error).message || String(err), secretToRedact));
  } finally {
    deadline.dispose();
  }
}

interface SseEvent {
  event: string;
  data: string;
}

type StreamOrJsonResult =
  | { ok: false; status: number; data: unknown; rawText: string }
  | { ok: true; mode: 'sse'; events: SseEvent[] }
  | { ok: true; mode: 'json'; data: unknown };

async function fetchSseOrJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  secretToRedact: string,
  onEvent?: (evt: SseEvent) => void,
  terminal?: () => boolean,
): Promise<StreamOrJsonResult> {
  const deadline = createDeadline(timeoutMs);
  let grace: NodeJS.Timeout | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const headers = new Headers(init.headers);
    if (!headers.has('Accept')) {
      headers.set('Accept', 'text/event-stream, application/json');
    }
    const response = await fetch(url, {
      ...init,
      headers,
      signal: deadline.signal,
    });
    if (!response.ok) {
      return await readHttpFailure(response, secretToRedact);
    }

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
      const rawText = await response.text();
      let data: unknown = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch {
        throw new Error(`Invalid JSON response from upstream (${rawText.slice(0, 200)})`);
      }
      return { ok: true, mode: 'json', data };
    }

    if (!response.body) {
      return { ok: true, mode: 'sse', events: [] };
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let lineBuffer = '';
    let currentEvent = '';
    let dataLines: string[] = [];
    const collected: SseEvent[] = [];
    let sseEventCount = 0;
    const rawNonSseLines: string[] = [];
    let finished = false;

    const flushEvent = () => {
      if (dataLines.length === 0) {
        currentEvent = '';
        return;
      }
      const dataStr = dataLines.join('\n');
      const evtName = currentEvent;
      currentEvent = '';
      dataLines = [];
      if (dataStr === '[DONE]') {
        finished = true;
        return;
      }
      activity.getStore()?.event(dataStr);
      sseEventCount += 1;
      const evt: SseEvent = { event: evtName, data: dataStr };
      if (onEvent) {
        onEvent(evt);
        // Keep accepting trailing usage, but do not require a gateway to close after stop.
        if (!grace && terminal?.()) {
          grace = setTimeout(() => { finished = true; void reader?.cancel().catch(() => {}); }, 2000);
        }
      } else {
        collected.push(evt);
      }
    };

    const processLine = (rawLine: string) => {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (line === '') {
        flushEvent();
        return;
      }
      if (line.startsWith(':')) {
        return;
      }
      if (line.startsWith('event:')) {
        currentEvent = line.slice(6).trim();
        return;
      }
      if (line.startsWith('data:')) {
        const val = line[5] === ' ' ? line.slice(6) : line.slice(5);
        dataLines.push(val);
        return;
      }
      if (sseEventCount === 0 && rawNonSseLines.length < 200) {
        rawNonSseLines.push(line);
      }
    };

    while (!finished) {
      const { value, done } = await reader.read();
      if (done) break;
      lineBuffer += decoder.decode(value, { stream: true });
      let newlineIdx = lineBuffer.indexOf('\n');
      while (newlineIdx !== -1 && !finished) {
        const line = lineBuffer.slice(0, newlineIdx);
        lineBuffer = lineBuffer.slice(newlineIdx + 1);
        processLine(line);
        newlineIdx = lineBuffer.indexOf('\n');
      }
    }

    if (!finished) {
      lineBuffer += decoder.decode();
      if (lineBuffer.length > 0) {
        for (const rem of lineBuffer.split('\n')) {
          if (finished) break;
          processLine(rem);
        }
      }
      if (!finished) {
        flushEvent();
      }
    }

    if (finished) {
      await reader.cancel().catch(() => {});
    }

    if (sseEventCount === 0 && rawNonSseLines.length > 0) {
      const rawJoined = rawNonSseLines.join('\n').trim();
      if (rawJoined.startsWith('{') || rawJoined.startsWith('[')) {
        try {
          const fallbackJson = JSON.parse(rawJoined) as unknown;
          return { ok: true, mode: 'json', data: fallbackJson };
        } catch {
          // Fall through as empty SSE if not valid JSON
        }
      }
    }

    return { ok: true, mode: 'sse', events: collected };
  } catch (err) {
    if (reader) {
      await reader.cancel().catch(() => {});
    }
    if (deadline.timedOut()) {
      throw formatTimeoutError(timeoutMs);
    }
    throw new Error(redactErrorText((err as Error).message || String(err), secretToRedact));
  } finally {
    clearTimeout(grace);
    deadline.dispose();
  }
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

async function resolveMedia(
  paths: string[] | undefined,
  options: MediaResolveOptions,
): Promise<ResolvedMedia[]> {
  if (!paths || paths.length === 0) return [];
  const resolvedBlockedDir = await normalizeBlockedDir(options.blockedDataDir);
  const allowedDataSubdir =
    options.allowGeneratedImagesSubdir && resolvedBlockedDir
      ? path.join(resolvedBlockedDir, 'generated-images')
      : undefined;
  const allowedRawDataSubdir =
    options.allowGeneratedImagesSubdir && options.blockedDataDir
      ? path.join(path.resolve(options.blockedDataDir), 'generated-images')
      : undefined;
  const results: ResolvedMedia[] = [];

  for (const item of paths) {
    const trimmed = item.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('data:')) {
      const effectiveLimit = Math.min(options.maxBytes, options.budget.remainingBytes);
      const maxEncodedLen = 4 * Math.ceil(Math.max(0, effectiveLimit) / 3);
      if (trimmed.length > maxEncodedLen + 4096) {
        if (options.budget.remainingBytes < options.maxBytes) {
          throw new Error('Total attached media size exceeds 20 MiB limit.');
        }
        throw new Error(`${options.kindLabel} data URL exceeds ${options.maxBytesLabel} limit.`);
      }
      const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+)(?:;[a-z0-9.+-]+=[^;,]+)*;base64,([A-Za-z0-9+/=\s]+)$/i.exec(
        trimmed,
      );
      if (!match) {
        throw new Error(`Invalid base64 data URL for ${options.kindLabel.toLowerCase()}.`);
      }
      const rawMime = match[1].toLowerCase();
      const canonicalMime = options.mimeAliases[rawMime];
      if (!canonicalMime) {
        throw new Error(options.unsupportedMimeError(rawMime));
      }
      const compactB64 = match[2].replace(/\s+/g, '');
      if (compactB64.length > maxEncodedLen) {
        if (options.budget.remainingBytes < options.maxBytes) {
          throw new Error('Total attached media size exceeds 20 MiB limit.');
        }
        throw new Error(`${options.kindLabel} data URL exceeds ${options.maxBytesLabel} limit.`);
      }
      if (compactB64.length === 0 || compactB64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(compactB64)) {
        throw new Error(`Invalid base64 encoding for ${options.kindLabel.toLowerCase()}.`);
      }
      const buf = Buffer.from(compactB64, 'base64');
      if (buf.length === 0 || buf.toString('base64') !== compactB64) {
        throw new Error(`Invalid base64 encoding for ${options.kindLabel.toLowerCase()}.`);
      }
      if (buf.length > options.maxBytes) {
        throw new Error(`${options.kindLabel} data URL exceeds ${options.maxBytesLabel} limit.`);
      }
      if (buf.length > options.budget.remainingBytes) {
        throw new Error('Total attached media size exceeds 20 MiB limit.');
      }
      options.budget.remainingBytes -= buf.length;
      results.push({ mimeType: canonicalMime, base64: compactB64, byteLength: buf.length });
      continue;
    }

    const ext = path.extname(trimmed).toLowerCase();
    const mimeType = options.mimeByExt[ext];
    if (!mimeType) {
      throw new Error(options.unsupportedExtError(ext));
    }

    const { resolvedPath, realFilePath, buf } = await readSafeLocalFileBuffer(trimmed, {
      kindLabel: options.kindLabel,
      blockedDataDir: options.blockedDataDir,
      resolvedBlockedDir,
      allowedDataSubdir,
      allowedRawDataSubdir,
      maxBytes: options.maxBytes,
      maxBytesError: (_name, filePath) =>
        `${options.kindLabel} "${filePath}" exceeds ${options.maxBytesLabel} limit.`,
      remainingBudget: options.budget.remainingBytes,
      budgetError: 'Total attached media size exceeds 20 MiB limit.',
    });
    const realExt = path.extname(realFilePath).toLowerCase();
    const realMimeType = options.mimeByExt[realExt];
    if (!realMimeType) {
      throw new Error(options.unsupportedExtError(realExt || ext));
    }
    if (buf.length === 0) {
      throw new Error(`${options.kindLabel} file "${resolvedPath}" is empty.`);
    }
    options.budget.remainingBytes -= buf.length;
    results.push({ mimeType: realMimeType, base64: buf.toString('base64'), byteLength: buf.length });
  }

  return results;
}

async function resolveImages(
  imagePaths?: string[],
  blockedDataDir?: string,
  budget: { remainingBytes: number } = { remainingBytes: MAX_MEDIA_TOTAL_BYTES },
): Promise<ResolvedImage[]> {
  return await resolveMedia(imagePaths, {
    kindLabel: 'Image',
    mimeByExt: IMAGE_MIME_BY_EXT,
    mimeAliases: IMAGE_MIME_ALIASES,
    maxBytes: MAX_IMAGE_BYTES,
    maxBytesLabel: '10 MiB',
    blockedDataDir,
    allowGeneratedImagesSubdir: true,
    budget,
    unsupportedExtError: (ext) =>
      `Unsupported image extension "${ext}". Supported: png, jpg, jpeg, webp, gif.`,
    unsupportedMimeError: (mime) =>
      `Unsupported image MIME type "${mime}". Supported: image/png, image/jpeg, image/webp, image/gif.`,
  });
}

async function resolveAudios(
  audioPaths: string[] | undefined,
  protocol: ProtocolType,
  blockedDataDir?: string,
  budget: { remainingBytes: number } = { remainingBytes: MAX_MEDIA_TOTAL_BYTES },
): Promise<ResolvedAudio[]> {
  if (protocol === 'anthropic') {
    throw new Error('The Anthropic protocol does not currently support audioPaths.');
  }

  const isOpenAI = protocol === 'openai';
  const items = await resolveMedia(audioPaths, {
    kindLabel: 'Audio',
    mimeByExt: isOpenAI ? OPENAI_AUDIO_MIME_BY_EXT : GEMINI_AUDIO_MIME_BY_EXT,
    mimeAliases: isOpenAI ? OPENAI_AUDIO_MIME_ALIASES : GEMINI_AUDIO_MIME_ALIASES,
    maxBytes: MAX_AUDIO_BYTES,
    maxBytesLabel: '15 MiB',
    blockedDataDir,
    allowGeneratedImagesSubdir: false,
    budget,
    unsupportedExtError: (ext) =>
      isOpenAI
        ? `Unsupported audio format "${ext}" for OpenAI Chat Completions. Supported formats: wav, mp3 (Gemini Native also supports ogg, flac, aac, m4a, webm, aiff).`
        : `Unsupported audio format "${ext}". Supported for Gemini Native: wav, mp3, ogg, flac, aac, m4a, webm, aiff.`,
    unsupportedMimeError: (mime) =>
      isOpenAI
        ? `Unsupported audio MIME type "${mime}" for OpenAI Chat Completions. Supported formats: wav, mp3.`
        : `Unsupported audio MIME type "${mime}" for Gemini Native audio input.`,
  });

  if (!isOpenAI) return items;
  return items.map((item) => ({
    ...item,
    format: OPENAI_AUDIO_FORMAT_BY_MIME[item.mimeType],
  }));
}

function findLastUserIndex(list: readonly ChatMessage[]): number {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].role === 'user') return i;
  }
  return -1;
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
export type OpenAIRawUsage = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  prompt_cache_hit_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  input_tokens_details?: {
    cached_tokens?: number;
  };
  prompt_tokens_details?: {
    cached_tokens?: number;
    cache_write_tokens?: number;
    cache_creation_tokens?: number;
  };
};

function buildOpenAIUsage(raw?: OpenAIRawUsage): InvokeModelResult['usage'] | undefined {
  if (!raw) return undefined;
  const cachedTokens =
    raw.prompt_tokens_details?.cached_tokens ??
    raw.input_tokens_details?.cached_tokens ??
    raw.prompt_cache_hit_tokens ??
    raw.cache_read_input_tokens;
  const cacheCreationTokens =
    raw.cache_creation_input_tokens ??
    raw.prompt_tokens_details?.cache_write_tokens ??
    raw.prompt_tokens_details?.cache_creation_tokens;
  const promptTokens = raw.prompt_tokens ?? raw.input_tokens;
  const completionTokens = raw.completion_tokens ?? raw.output_tokens;
  const totalTokens =
    raw.total_tokens ??
    (typeof promptTokens === 'number' || typeof completionTokens === 'number'
      ? (promptTokens ?? 0) + (completionTokens ?? 0)
      : undefined);
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    cachedTokens: typeof cachedTokens === 'number' ? cachedTokens : undefined,
    cacheCreationTokens:
      typeof cacheCreationTokens === 'number' ? cacheCreationTokens : undefined,
  };
}

type AnthropicRawUsage = {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
};

function buildAnthropicUsage(raw?: AnthropicRawUsage): InvokeModelResult['usage'] | undefined {
  if (!raw) return undefined;
  const cachedTokens = raw.cache_read_input_tokens;
  const cacheCreationTokens = raw.cache_creation_input_tokens;
  const promptTokens = (raw.input_tokens ?? 0) + (cachedTokens ?? 0) + (cacheCreationTokens ?? 0);
  const completionTokens = raw.output_tokens;
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + (completionTokens ?? 0),
    cachedTokens: typeof cachedTokens === 'number' ? cachedTokens : undefined,
    cacheCreationTokens:
      typeof cacheCreationTokens === 'number' ? cacheCreationTokens : undefined,
  };
}

interface GeminiCandidateResponse {
  candidates?: Array<{
    finishReason?: string;
    content?: {
      parts?: Array<{
        text?: string;
        thought?: boolean;
        inlineData?: { mimeType?: string; data?: string };
      }>;
    };
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
    cachedContentTokenCount?: number;
  };
  error?: { message?: string };
}

function buildGeminiUsage(
  meta?: GeminiCandidateResponse['usageMetadata'],
): InvokeModelResult['usage'] | undefined {
  if (!meta) return undefined;
  return {
    promptTokens: meta.promptTokenCount,
    completionTokens: meta.candidatesTokenCount,
    totalTokens: meta.totalTokenCount,
    cachedTokens:
      typeof meta.cachedContentTokenCount === 'number'
        ? meta.cachedContentTokenCount
        : undefined,
  };
}

function extractImagePromptText(params: CallExtraModelParams, messages: ChatMessage[]): string {
  const parts: string[] = [];
  if (params.systemPrompt?.trim()) parts.push(params.systemPrompt.trim());
  for (const m of messages) {
    if (m.role !== 'assistant' && m.content.trim()) {
      parts.push(m.content.trim());
    }
  }
  const combined = parts.join('\n\n').trim();
  if (!combined) {
    throw new Error('Image generation requires a non-empty prompt.');
  }
  return combined;
}

async function invokeOpenAIImageEndpoint(
  provider: ProviderConfig,
  modelId: string,
  params: CallExtraModelParams,
  messages: ChatMessage[],
  images: ResolvedImage[],
  apiKey: string,
  callTimeoutMs: number,
  startedAt: number,
): Promise<InvokeModelResult> {
  const promptText = extractImagePromptText(params, messages);
  const outputDir = params.imageOutputDir?.trim() || path.join(resolveDefaultDataDir(), 'generated-images');
  const isEdit = images.length > 0;
  const endpoint = buildEndpointUrl(
    provider.baseUrl,
    'openai',
    isEdit ? '/images/edits' : '/images/generations',
  );

  let res: { ok: boolean; status: number; data: unknown; rawText: string };
  if (isEdit) {
    const headers: Record<string, string> = {};
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;
    const form = new FormData();
    form.append('model', modelId);
    form.append('prompt', promptText);
    if (params.imageCount && params.imageCount > 0) form.append('n', String(params.imageCount));
    if (params.imageSize?.trim()) form.append('size', params.imageSize.trim());
    if (params.imageQuality?.trim()) form.append('quality', params.imageQuality.trim());
    const fieldName = images.length > 1 ? 'image[]' : 'image';
    images.forEach((img, idx) => {
      const ext = img.mimeType.includes('jpeg')
        ? 'jpg'
        : img.mimeType.includes('webp')
          ? 'webp'
          : img.mimeType.includes('gif')
            ? 'gif'
            : 'png';
      const rawBuf = Buffer.from(img.base64, 'base64');
      const blob = new Blob([Uint8Array.from(rawBuf)], { type: img.mimeType });
      form.append(fieldName, blob, `input_${idx}.${ext}`);
    });
    res = await fetchJsonWithTimeout(
      endpoint,
      { method: 'POST', headers, body: form },
      callTimeoutMs,
      apiKey,
    );
  } else {
    const headers = buildAuthHeaders('openai', apiKey);
    const body: Record<string, unknown> = {
      model: modelId,
      prompt: promptText,
    };
    if (params.imageCount && params.imageCount > 0) body.n = params.imageCount;
    if (params.imageSize?.trim()) body.size = params.imageSize.trim();
    if (params.imageQuality?.trim()) body.quality = params.imageQuality.trim();
    res = await fetchJsonWithTimeout(
      endpoint,
      { method: 'POST', headers, body: JSON.stringify(body) },
      callTimeoutMs,
      apiKey,
    );
  }

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${res.rawText}`);
  }

  const parsed = res.data as {
    data?: Array<{ b64_json?: string; url?: string; revised_prompt?: string; mime_type?: string }>;
    usage?: OpenAIRawUsage;
    error?: { message?: string };
  };
  if (parsed?.error?.message) {
    throw new Error(redactErrorText(parsed.error.message, apiKey));
  }

  const items = Array.isArray(parsed?.data) ? parsed.data : [];
  if (items.length === 0) {
    throw new Error('Upstream image endpoint returned no image items.');
  }

  const generatedImages: GeneratedImageArtifact[] = [];
  for (const item of items) {
    if (typeof item.b64_json === 'string' && item.b64_json.trim()) {
      let b64 = item.b64_json.trim();
      let mimeHint = item.mime_type;
      const dataUrlMatch = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s.exec(b64);
      if (dataUrlMatch) {
        mimeHint = dataUrlMatch[1];
        b64 = dataUrlMatch[2];
      }
      const buf = Buffer.from(b64, 'base64');
      generatedImages.push(
        await saveGeneratedImageBuffer(buf, outputDir, mimeHint, item.revised_prompt),
      );
    } else if (typeof item.url === 'string' && item.url.trim()) {
      generatedImages.push(
        await downloadImageUrlToFile(
          item.url.trim(),
          outputDir,
          callTimeoutMs,
          apiKey,
          item.revised_prompt,
        ),
      );
    }
  }

  if (generatedImages.length === 0) {
    throw new Error('Upstream image items contained neither b64_json nor downloadable url.');
  }

  const lines = generatedImages.map(
    (img, i) =>
      `Image ${i + 1}: ${img.path} (${img.mimeType}, ${(img.bytes / 1024).toFixed(1)} KB)${img.revisedPrompt ? `\nRevised prompt: ${img.revisedPrompt}` : ''}`,
  );

  return {
    text: lines.join('\n'),
    streamed: false,
    generatedImages,
    usage: buildOpenAIUsage(parsed?.usage),
    latencyMs: Date.now() - startedAt,
  };
}

type OpenAIResponsesPayload = {
  error?: { message?: string } | null;
  status?: string;
  incomplete_details?: { reason?: string } | null;
  output_text?: string;
  output?: Array<{
    type?: string;
    content?: Array<{ type?: string; text?: string }>;
    summary?: Array<{ type?: string; text?: string }>;
  }>;
  usage?: OpenAIRawUsage;
};

function extractOpenAIResponsesOutput(payload?: OpenAIResponsesPayload): {
  text: string;
  reasoning: string;
} {
  const texts: string[] = [];
  const reasons: string[] = [];
  if (Array.isArray(payload?.output)) {
    for (const item of payload.output) {
      if (item?.type === 'reasoning') {
        if (Array.isArray(item.summary)) {
          for (const part of item.summary) {
            if (typeof part?.text === 'string' && part.text) reasons.push(part.text);
          }
        }
        if (Array.isArray(item.content)) {
          for (const part of item.content) {
            if (typeof part?.text === 'string' && part.text) reasons.push(part.text);
          }
        }
      } else if (Array.isArray(item?.content)) {
        for (const part of item.content) {
          if (
            typeof part?.text === 'string' &&
            part.text &&
            (part.type === 'output_text' || part.type === 'text' || !part.type)
          ) {
            texts.push(part.text);
          }
        }
      }
    }
  }
  if (texts.length === 0 && typeof payload?.output_text === 'string' && payload.output_text) {
    texts.push(payload.output_text);
  }
  return { text: texts.join(''), reasoning: reasons.join('') };
}

async function invokeOpenAIResponsesEndpoint(opts: {
  provider: ProviderConfig;
  modelId: string;
  params: CallExtraModelParams;
  messages: ChatMessage[];
  images: ResolvedImage[];
  audios: ResolvedAudio[];
  headers: Record<string, string>;
  apiKey: string;
  stream: boolean;
  callTimeoutMs: number;
  startedAt: number;
  useCacheKey: boolean;
  useStoreFalse: boolean;
  useReasoningEffort: boolean;
}): Promise<InvokeModelResult> {
  const {
    provider,
    modelId,
    params,
    messages,
    images,
    audios,
    headers,
    apiKey,
    stream,
    callTimeoutMs,
    startedAt,
  } = opts;
  const endpoint = buildEndpointUrl(provider.baseUrl, 'openai', '/responses');
  const attachIdx = findLastUserIndex(messages);
  let useTemperature = typeof params.temperature === 'number';
  let useCacheKey = opts.useCacheKey;
  let useStoreFalse = opts.useStoreFalse;
  let useReasoningEffort = opts.useReasoningEffort;

  const buildResponsesBody = () => {
    const input: Array<Record<string, unknown>> = [];
    if (params.systemPrompt?.trim()) {
      input.push({ type: 'message', role: 'system', content: params.systemPrompt.trim() });
    }
    const hasAttachments = images.length > 0 || audios.length > 0;
    messages.forEach((msg, idx) => {
      if (idx === attachIdx && hasAttachments) {
        const parts: Array<Record<string, unknown>> = [{ type: 'input_text', text: msg.content }];
        for (const img of images) {
          parts.push({
            type: 'input_image',
            image_url: `data:${img.mimeType};base64,${img.base64}`,
          });
        }
        for (const audio of audios) {
          parts.push({
            type: 'input_audio',
            audio_url: `data:${audio.mimeType};base64,${audio.base64}`,
          });
        }
        input.push({ type: 'message', role: msg.role, content: parts });
      } else {
        input.push({ type: 'message', role: msg.role, content: msg.content });
      }
    });

    const body: Record<string, unknown> = {
      model: modelId,
      input,
    };
    if (typeof params.maxTokens === 'number') body.max_output_tokens = params.maxTokens;
    if (useTemperature && typeof params.temperature === 'number') body.temperature = params.temperature;
    if (useReasoningEffort && params.reasoningEffort && params.reasoningEffort !== 'auto') {
      body.reasoning = { effort: params.reasoningEffort };
    }
    if (useCacheKey && params.cacheKey) {
      body.prompt_cache_key = params.cacheKey;
    }
    if (useStoreFalse) {
      body.store = false;
    }
    if (stream) {
      body.stream = true;
    }
    return body;
  };

  // Retry-local field-scoped fallbacks so /responses rejections never poison /chat/completions state.
  const handleResponsesCompatFallback = (status: number, rawText: string): boolean => {
    if (status !== 400 && status !== 422) return false;
    let changed = false;
    if (useTemperature && /\btemperature\b/i.test(rawText)) {
      useTemperature = false;
      changed = true;
    }
    if (useStoreFalse && /\bstore\b/i.test(rawText)) {
      useStoreFalse = false;
      changed = true;
    }
    if (useCacheKey && /\bprompt_cache_key\b/i.test(rawText)) {
      useCacheKey = false;
      changed = true;
    }
    if (
      useReasoningEffort &&
      /\breasoning\b/i.test(rawText) &&
      !/does not support reasoning[\s._-]+effort|unsupported value|valid values|must be one of|use low/i.test(
        rawText,
      )
    ) {
      useReasoningEffort = false;
      changed = true;
    }
    return changed;
  };

  const parseResponsesJsonResult = (data: unknown): InvokeModelResult => {
    const parsed = data as OpenAIResponsesPayload;
    if (parsed?.status === 'failed' || parsed?.error?.message) {
      throw new Error(
        redactErrorText(parsed?.error?.message || 'Responses API request failed.', apiKey),
      );
    }
    const { text, reasoning } = extractOpenAIResponsesOutput(parsed);
    const finishReason =
      parsed?.status === 'incomplete'
        ? parsed.incomplete_details?.reason || 'incomplete'
        : parsed?.status === 'completed'
          ? 'stop'
          : parsed?.status;
    return {
      text,
      reasoning: reasoning.trim() ? reasoning : undefined,
      finishReason,
      streamed: false,
      usage: buildOpenAIUsage(parsed?.usage),
      latencyMs: Date.now() - startedAt,
    };
  };

  if (!stream) {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const res = await fetchJsonWithTimeout(
        endpoint,
        { method: 'POST', headers, body: JSON.stringify(buildResponsesBody()) },
        callTimeoutMs,
        apiKey,
      );
      if (res.ok) {
        return parseResponsesJsonResult(res.data);
      }
      if (!handleResponsesCompatFallback(res.status, res.rawText)) {
        throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      }
    }
    throw new Error('Failed invoking OpenAI Responses endpoint after parameter compatibility retries.');
  }

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const textParts: string[] = [];
    const reasoningParts: string[] = [];
    let completed = false;
    let finishReason: string | undefined;
    let lastUsage: OpenAIRawUsage | undefined;

    const onEvent = (evt: SseEvent) => {
      let payload: {
        type?: string;
        delta?: string;
        text?: string;
        message?: string;
        error?: { message?: string } | null;
        response?: OpenAIResponsesPayload;
      };
      try {
        payload = JSON.parse(evt.data);
      } catch {
        return;
      }
      const evType = payload?.type || evt.event;
      if (evType === 'error' || (!evType && payload?.error?.message)) {
        throw new Error(
          redactErrorText(
            payload?.error?.message || payload?.message || 'Responses API stream error.',
            apiKey,
          ),
        );
      }
      if (evType === 'response.failed') {
        completed = true;
        throw new Error(
          redactErrorText(
            payload?.response?.error?.message ||
              payload?.error?.message ||
              'Responses API stream failed.',
            apiKey,
          ),
        );
      }
      if (
        evType === 'response.output_text.delta' &&
        typeof payload.delta === 'string' &&
        payload.delta
      ) {
        recordText(textParts, payload.delta);
      } else if (
        evType === 'response.output_text.done' &&
        textParts.length === 0 &&
        typeof payload.text === 'string' &&
        payload.text
      ) {
        recordText(textParts, payload.text);
      } else if (
        (evType === 'response.reasoning_summary_text.delta' ||
          evType === 'response.reasoning_text.delta') &&
        typeof payload.delta === 'string' &&
        payload.delta
      ) {
        reasoningParts.push(payload.delta);
      } else if (
        (evType === 'response.reasoning_summary_text.done' ||
          evType === 'response.reasoning_text.done') &&
        reasoningParts.length === 0 &&
        typeof payload.text === 'string' &&
        payload.text
      ) {
        reasoningParts.push(payload.text);
      } else if (evType === 'response.completed' || evType === 'response.incomplete') {
        completed = true;
        finishReason =
          evType === 'response.incomplete'
            ? payload?.response?.incomplete_details?.reason || 'incomplete'
            : 'stop';
        if (payload?.response?.usage) {
          lastUsage = payload.response.usage;
        }
        const fallback = extractOpenAIResponsesOutput(payload?.response);
        if (textParts.length === 0 && fallback.text) {
          recordText(textParts, fallback.text);
        }
        if (reasoningParts.length === 0 && fallback.reasoning) {
          reasoningParts.push(fallback.reasoning);
        }
      }
    };

    const res = await fetchSseOrJsonWithTimeout(
      endpoint,
      { method: 'POST', headers, body: JSON.stringify(buildResponsesBody()) },
      callTimeoutMs,
      apiKey,
      onEvent,
      () => completed,
    );
    if (res.ok) {
      if (res.mode === 'json') return parseResponsesJsonResult(res.data);
      const reasoning = reasoningParts.join('');
      return {
        text: textParts.join(''),
        reasoning: reasoning.trim() ? reasoning : undefined,
        finishReason,
        streamed: true,
        usage: buildOpenAIUsage(lastUsage),
        latencyMs: Date.now() - startedAt,
      };
    }
    if (!handleResponsesCompatFallback(res.status, res.rawText)) {
      throw new Error(`HTTP ${res.status}: ${res.rawText}`);
    }
  }
  throw new Error('Failed invoking OpenAI Responses endpoint after parameter compatibility retries.');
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
  const hasAudioInputs = Boolean(params.audioPaths?.some((p) => p.trim().length > 0));
  const hasImageInputs = Boolean(params.imagePaths?.some((p) => p.trim().length > 0));
  const preferImageEndpoint =
    provider.protocol === 'openai' &&
    Boolean(
      params.allowImageGenEndpoint ||
        isDedicatedImageGenModelId(modelId) ||
        params.imageSize ||
        params.imageQuality ||
        params.imageCount,
    );

  if (hasAudioInputs) {
    if (preferImageEndpoint) {
      throw new Error('audioPaths cannot be used with image generation endpoints.');
    }
    if (provider.protocol === 'anthropic') {
      throw new Error('The Anthropic protocol does not currently support audioPaths.');
    }
    if (findLastUserIndex(messages) < 0) {
      throw new Error('audioPaths requires at least one user message or prompt.');
    }
  }
  if (hasImageInputs && !preferImageEndpoint && findLastUserIndex(messages) < 0) {
    throw new Error('imagePaths requires at least one user message or prompt.');
  }

  const mediaCount =
    (params.imagePaths?.filter((p) => p.trim().length > 0).length ?? 0) +
    (params.audioPaths?.filter((p) => p.trim().length > 0).length ?? 0);
  if (mediaCount > MAX_MEDIA_ATTACHMENTS) {
    throw new Error(`At most ${MAX_MEDIA_ATTACHMENTS} image/audio attachments may be attached in a single call.`);
  }

  const mediaBudget = { remainingBytes: MAX_MEDIA_TOTAL_BYTES };
  const images = await resolveImages(params.imagePaths, params.blockedDataDir, mediaBudget);
  const audios = hasAudioInputs
    ? await resolveAudios(params.audioPaths, provider.protocol, params.blockedDataDir, mediaBudget)
    : [];

  const stream = params.stream !== false;
  const callTimeoutMs = normalizeTimeoutSeconds(params.timeoutSeconds) * 1000;
  const outputDir = params.imageOutputDir?.trim() || path.join(resolveDefaultDataDir(), 'generated-images');
  const startedAt = Date.now();

  if (provider.protocol === 'openai') {
    if (preferImageEndpoint) {
      return await invokeOpenAIImageEndpoint(
        provider,
        modelId,
        params,
        messages,
        images,
        apiKey,
        callTimeoutMs,
        startedAt,
      );
    }

    const endpoint = buildEndpointUrl(provider.baseUrl, 'openai', '/chat/completions');
    const targetKey = `${provider.id}::${modelId}`;
    let useCacheKey = Boolean(params.cacheKey && !unsupportedCacheKeyTargets.has(targetKey));
    let useStoreFalse = Boolean(
      provider.sendStoreFalse && !isClaudeModelId(modelId) && !unsupportedStoreTargets.has(targetKey),
    );
    let useStreamOptions = Boolean(stream && !unsupportedStreamOptionsTargets.has(targetKey));
    let useReasoningEffort = Boolean(
      params.reasoningEffort &&
        params.reasoningEffort !== 'auto' &&
        !unsupportedReasoningEffortTargets.has(targetKey),
    );
    let useOpenAICacheControl = Boolean(
      isClaudeModelId(modelId) && !unsupportedOpenAICacheControlTargets.has(targetKey),
    );

    const attachIdx = findLastUserIndex(messages);

    const buildOpenAIBody = () => {
      const payloadMessages: Array<Record<string, unknown>> = [];
      if (params.systemPrompt?.trim()) {
        const sysText = params.systemPrompt.trim();
        payloadMessages.push({
          role: 'system',
          content: useOpenAICacheControl
            ? [{ type: 'text', text: sysText, cache_control: { type: 'ephemeral' } }]
            : sysText,
        });
      }

      const hasAttachments = images.length > 0 || audios.length > 0;
      messages.forEach((msg, idx) => {
        const isBreakpoint =
          useOpenAICacheControl &&
          msg.role !== 'system' &&
          (idx === messages.length - 1 || (messages.length >= 3 && idx === messages.length - 3));
        if (idx === attachIdx && hasAttachments) {
          const textPart: Record<string, unknown> = { type: 'text', text: msg.content };
          if (isBreakpoint) textPart.cache_control = { type: 'ephemeral' };
          const parts: Array<Record<string, unknown>> = [textPart];
          for (const img of images) {
            parts.push({
              type: 'image_url',
              image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
            });
          }
          for (const audio of audios) {
            parts.push({
              type: 'input_audio',
              input_audio: { data: audio.base64, format: audio.format },
            });
          }
          payloadMessages.push({ role: msg.role, content: parts });
        } else if (isBreakpoint || (useOpenAICacheControl && msg.role === 'system')) {
          payloadMessages.push({
            role: msg.role,
            content: [
              {
                type: 'text',
                text: msg.content,
                cache_control: { type: 'ephemeral' },
              },
            ],
          });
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
      if (useReasoningEffort && params.reasoningEffort && params.reasoningEffort !== 'auto') {
        body.reasoning_effort = params.reasoningEffort;
      }
      if (useCacheKey && params.cacheKey) {
        body.prompt_cache_key = params.cacheKey;
      }
      if (useStoreFalse) {
        body.store = false;
      }
      if (stream) {
        body.stream = true;
        if (useStreamOptions) {
          body.stream_options = { include_usage: true };
        }
      }
      return body;
    };

    const shouldFallbackToImageEndpoint = (status: number, rawText: string): boolean => {
      return (
        (status === 400 || status === 404 || status === 422) &&
        /\/images\/generations|\/images\/edits|image model.*chat|cannot be used on chat/i.test(
          rawText,
        )
      );
    };

    const shouldFallbackToResponsesAudioEndpoint = (status: number, rawText: string): boolean => {
      return (
        audios.length > 0 &&
        (status === 400 || status === 422) &&
        /input_audio.{0,80}responses|cannot be converted to responses/i.test(rawText)
      );
    };

    type OpenAIProbeFlag = 'store' | 'cacheKey' | 'streamOptions' | 'reasoningEffort';
    let activeProbe: OpenAIProbeFlag | null = null;
    const triedProbes = new Set<OpenAIProbeFlag>();

    const restoreActiveProbe = () => {
      if (!activeProbe) return;
      if (activeProbe === 'store') useStoreFalse = true;
      else if (activeProbe === 'cacheKey') useCacheKey = true;
      else if (activeProbe === 'streamOptions') useStreamOptions = true;
      else if (activeProbe === 'reasoningEffort') useReasoningEffort = true;
      activeProbe = null;
    };

    const commitActiveProbe = () => {
      if (!activeProbe) return;
      if (activeProbe === 'store') unsupportedStoreTargets.add(targetKey);
      else if (activeProbe === 'cacheKey') unsupportedCacheKeyTargets.add(targetKey);
      else if (activeProbe === 'streamOptions') unsupportedStreamOptionsTargets.add(targetKey);
      else if (activeProbe === 'reasoningEffort') unsupportedReasoningEffortTargets.add(targetKey);
      activeProbe = null;
    };

    const handleOpenAICompatFallback = (status: number, rawText: string): boolean => {
      if (status !== 400 && status !== 422) return false;
      // Restore any unsuccessful blind Pass-2 probe before deciding next action so innocent
      // flags (especially store:false and prompt_cache_key) are never permanently blacklisted.
      restoreActiveProbe();
      let changed = false;
      const isFieldRejection =
        /unknown|unrecognized|unsupported|extra_forbidden|additional properties|unexpected|invalid|not allowed|not permitted/i.test(
          rawText,
        );
      const isUnnamedExtraFieldRejection =
        /\b(unknown|unrecognized|extra_forbidden|additional properties|unexpected (?:field|parameter|property|key))\b/i.test(
          rawText,
        );

      // Pass 1: Field-scoped checks prevent an unrelated parameter rejection (e.g. reasoning effort,
      // store, or stream_options) from collaterally blacklisting prompt_cache_key.
      if (useStreamOptions && /\b(stream_options|include_usage)\b/i.test(rawText)) {
        unsupportedStreamOptionsTargets.add(targetKey);
        useStreamOptions = false;
        changed = true;
      }
      if (useCacheKey && /\bprompt_cache_key\b/i.test(rawText)) {
        unsupportedCacheKeyTargets.add(targetKey);
        useCacheKey = false;
        changed = true;
      }
      if (useStoreFalse && isFieldRejection && /\bstore\b/i.test(rawText)) {
        unsupportedStoreTargets.add(targetKey);
        useStoreFalse = false;
        changed = true;
      }
      if (
        useOpenAICacheControl &&
        /\bcache_control\b|content.*string|expected.*string|invalid.*content/i.test(rawText)
      ) {
        unsupportedOpenAICacheControlTargets.add(targetKey);
        useOpenAICacheControl = false;
        changed = true;
      }
      if (
        useReasoningEffort &&
        /\breasoning(?:[._\s-]+)effort\b|adaptive thinking|output_config\.effort|\bthinking\b|(?:unsupported|not support|does not support|invalid).*reasoning/i.test(
          rawText,
        )
      ) {
        // Distinguish a single unsupported tier value (e.g. `reasoning effort "none"`) from
        // the endpoint rejecting reasoning_effort altogether so valid tiers keep working.
        const isSingleValueRejection =
          /does not support reasoning[\s._-]+effort|unsupported value|valid values|must be one of|use low/i.test(
            rawText,
          );
        if (!isSingleValueRejection) {
          unsupportedReasoningEffortTargets.add(targetKey);
        }
        useReasoningEffort = false;
        changed = true;
      }

      // Pass 2: For unnamed unknown/extra-field errors only, probe disabling one optional flag at
      // a time in isolation and commit to the blacklist ONLY when that retry succeeds.
      if (!changed && isUnnamedExtraFieldRejection) {
        const candidates: Array<[OpenAIProbeFlag, boolean]> = [
          ['store', useStoreFalse],
          ['cacheKey', useCacheKey],
          ['streamOptions', useStreamOptions],
          ['reasoningEffort', useReasoningEffort],
        ];
        for (const [flag, enabled] of candidates) {
          if (!enabled || triedProbes.has(flag)) continue;
          triedProbes.add(flag);
          activeProbe = flag;
          if (flag === 'store') useStoreFalse = false;
          else if (flag === 'cacheKey') useCacheKey = false;
          else if (flag === 'streamOptions') useStreamOptions = false;
          else if (flag === 'reasoningEffort') useReasoningEffort = false;
          changed = true;
          break;
        }
      }
      return changed;
    };

    const parseOpenAIJsonResult = (data: unknown): InvokeModelResult => {
      const parsed = data as {
        error?: { message?: string };
        choices?: Array<{
          finish_reason?: string;
          message?: { content?: unknown; reasoning_content?: string; reasoning?: string };
        }>;
        usage?: OpenAIRawUsage;
      };
      if (parsed?.error?.message) {
        throw new Error(redactErrorText(parsed.error.message, apiKey));
      }
      const choice = parsed?.choices?.[0];
      const text = extractOpenAITextContent(choice?.message?.content);
      const reasoning = choice?.message?.reasoning_content ?? choice?.message?.reasoning;
      return {
        text,
        reasoning: typeof reasoning === 'string' && reasoning.trim() ? reasoning : undefined,
        finishReason: choice?.finish_reason,
        streamed: false,
        usage: buildOpenAIUsage(parsed?.usage),
        latencyMs: Date.now() - startedAt,
      };
    };

    if (!stream) {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const res = await fetchJsonWithTimeout(
          endpoint,
          { method: 'POST', headers, body: JSON.stringify(buildOpenAIBody()) },
          callTimeoutMs,
          apiKey,
        );
        if (res.ok) {
          commitActiveProbe();
          return parseOpenAIJsonResult(res.data);
        }
        if (shouldFallbackToResponsesAudioEndpoint(res.status, res.rawText)) {
          return await invokeOpenAIResponsesEndpoint({
            provider,
            modelId,
            params,
            messages,
            images,
            audios,
            headers,
            apiKey,
            stream: false,
            callTimeoutMs,
            startedAt,
            useCacheKey,
            useStoreFalse,
            useReasoningEffort,
          });
        }
        if (audios.length === 0 && shouldFallbackToImageEndpoint(res.status, res.rawText)) {
          return await invokeOpenAIImageEndpoint(
            provider,
            modelId,
            params,
            messages,
            images,
            apiKey,
            callTimeoutMs,
            startedAt,
          );
        }
        if (!handleOpenAICompatFallback(res.status, res.rawText)) {
          throw new Error(`HTTP ${res.status}: ${res.rawText}`);
        }
      }
      throw new Error('Failed invoking OpenAI endpoint after parameter compatibility retries.');
    }

    const executeOpenAIStream = () => {
      const textParts: string[] = [];
      const reasoningParts: string[] = [];
      let finishReason: string | undefined;
      let lastUsage: OpenAIRawUsage | undefined;

      const onEvent = (evt: SseEvent) => {
        let chunk: {
          error?: { message?: string };
          delta?: { type?: string; text?: string; thinking?: string };
          choices?: Array<{
            finish_reason?: string | null;
            delta?: { content?: unknown; text?: string; reasoning_content?: string; reasoning?: string };
            message?: { content?: unknown; reasoning_content?: string; reasoning?: string };
          }>;
          usage?: OpenAIRawUsage | null;
        };
        try {
          chunk = JSON.parse(evt.data);
        } catch {
          return;
        }
        if (chunk?.error?.message) {
          throw new Error(redactErrorText(chunk.error.message, apiKey));
        }
        const choice = chunk?.choices?.[0];
        if (choice?.delta) {
          const dText =
            extractOpenAITextContent(choice.delta.content) ||
            (typeof choice.delta.text === 'string' ? choice.delta.text : '');
          if (dText) recordText(textParts, dText);
          const dReason = choice.delta.reasoning_content ?? choice.delta.reasoning;
          if (typeof dReason === 'string' && dReason) reasoningParts.push(dReason);
        } else if (choice?.message && textParts.length === 0) {
          const mText = extractOpenAITextContent(choice.message.content);
          if (mText) recordText(textParts, mText);
          const mReason = choice.message.reasoning_content ?? choice.message.reasoning;
          if (typeof mReason === 'string' && mReason) reasoningParts.push(mReason);
        } else if (chunk?.delta?.type === 'text_delta' && typeof chunk.delta.text === 'string') {
          recordText(textParts, chunk.delta.text);
        } else if (chunk?.delta?.type === 'thinking_delta' && typeof chunk.delta.thinking === 'string') {
          reasoningParts.push(chunk.delta.thinking);
        }
        if (choice?.finish_reason) {
          finishReason = choice.finish_reason;
        }
        if (chunk?.usage) {
          lastUsage = chunk.usage;
        }
      };

      return {
        run: () =>
          fetchSseOrJsonWithTimeout(
            endpoint,
            { method: 'POST', headers, body: JSON.stringify(buildOpenAIBody()) },
            callTimeoutMs,
            apiKey,
            onEvent,
            () => Boolean(finishReason),
          ),
        finalize: (resData?: unknown): InvokeModelResult => {
          if (resData !== undefined) return parseOpenAIJsonResult(resData);
          const reasoning = reasoningParts.join('');
          return {
            text: textParts.join(''),
            reasoning: reasoning.trim() ? reasoning : undefined,
            finishReason,
            streamed: true,
            usage: buildOpenAIUsage(lastUsage),
            latencyMs: Date.now() - startedAt,
          };
        },
      };
    };

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const streamRun = executeOpenAIStream();
      const res = await streamRun.run();
      if (res.ok) {
        commitActiveProbe();
        return res.mode === 'json' ? streamRun.finalize(res.data) : streamRun.finalize();
      }
      if (shouldFallbackToResponsesAudioEndpoint(res.status, res.rawText)) {
        return await invokeOpenAIResponsesEndpoint({
          provider,
          modelId,
          params,
          messages,
          images,
          audios,
          headers,
          apiKey,
          stream: true,
          callTimeoutMs,
          startedAt,
          useCacheKey,
          useStoreFalse,
          useReasoningEffort,
        });
      }
      if (audios.length === 0 && shouldFallbackToImageEndpoint(res.status, res.rawText)) {
        return await invokeOpenAIImageEndpoint(
          provider,
          modelId,
          params,
          messages,
          images,
          apiKey,
          callTimeoutMs,
          startedAt,
        );
      }
      if (!handleOpenAICompatFallback(res.status, res.rawText)) {
        throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      }
    }
    throw new Error('Failed invoking OpenAI endpoint after parameter compatibility retries.');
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

    const attachIdx = findLastUserIndex(nonSystem);
    const targetKey = `${provider.id}::${modelId}`;
    let useCacheControl = !unsupportedAnthropicCacheControlTargets.has(targetKey);
    let useBetaHeader = useCacheControl && !unsupportedAnthropicBetaTargets.has(targetKey);
    let useStickyMetadata = Boolean(
      params.cacheKey && !unsupportedAnthropicMetadataTargets.has(targetKey),
    );
    let useAdaptiveThinking = adaptiveAnthropicThinkingTargets.has(targetKey);

    const buildAnthropicHeaders = (): Record<string, string> => {
      if (!useBetaHeader) return headers;
      return {
        ...headers,
        'anthropic-beta': 'prompt-caching-2024-07-31',
      };
    };

    const buildAnthropicPayload = (): Record<string, unknown> => {
      const anthropicMessages = nonSystem.map((msg, idx) => {
        // Place ephemeral breakpoints on the latest message (to write cache for next turn)
        // and on the previous user turn (idx === length - 3) for exact multi-turn cache reads.
        const isCacheBreakpoint =
          useCacheControl &&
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
      if (stream) {
        payload.stream = true;
      }
      if (useStickyMetadata && params.cacheKey) {
        payload.metadata = {
          user_id: deriveAnthropicStickyUserId(params.cacheKey),
        };
      }
      if (systemParts.length > 0) {
        const joinedSystem = systemParts.join('\n\n');
        payload.system = useCacheControl
          ? [{ type: 'text', text: joinedSystem, cache_control: { type: 'ephemeral' } }]
          : joinedSystem;
      }

      const effort = params.reasoningEffort;
      if (effort && effort !== 'auto' && effort !== 'none') {
        if (useAdaptiveThinking) {
          payload.thinking = { type: 'adaptive' };
          payload.output_config = { effort: effort === 'xhigh' ? 'max' : effort };
        } else {
          const budget = REASONING_BUDGET_TOKENS[effort];
          payload.thinking = { type: 'enabled', budget_tokens: budget };
          if ((payload.max_tokens as number) <= budget) {
            payload.max_tokens = budget + 2048;
          }
        }
        // Anthropic extended thinking requires temperature to be omitted or 1.
      } else if (typeof params.temperature === 'number') {
        payload.temperature = params.temperature;
      }
      return payload;
    };

    const handleAnthropicCompatFallback = (status: number, rawText: string): boolean => {
      if (status !== 400 && status !== 422) return false;
      let changed = false;
      if (useCacheControl && /cache_control/i.test(rawText)) {
        unsupportedAnthropicCacheControlTargets.add(targetKey);
        useCacheControl = false;
        useBetaHeader = false;
        changed = true;
      }
      if (useBetaHeader && /anthropic-beta|prompt-caching|beta/i.test(rawText)) {
        unsupportedAnthropicBetaTargets.add(targetKey);
        useBetaHeader = false;
        changed = true;
      }
      if (useStickyMetadata && /metadata|user_id/i.test(rawText)) {
        unsupportedAnthropicMetadataTargets.add(targetKey);
        useStickyMetadata = false;
        changed = true;
      }
      if (
        !useAdaptiveThinking &&
        params.reasoningEffort &&
        params.reasoningEffort !== 'auto' &&
        params.reasoningEffort !== 'none' &&
        /adaptive thinking|output_config\.effort|thinking\.type/i.test(rawText)
      ) {
        adaptiveAnthropicThinkingTargets.add(targetKey);
        useAdaptiveThinking = true;
        changed = true;
      }
      return changed;
    };

    const parseAnthropicJsonResult = (data: unknown): InvokeModelResult => {
      const parsed = data as {
        error?: { message?: string };
        content?: Array<{ type?: string; text?: string; thinking?: string }>;
        stop_reason?: string;
        usage?: AnthropicRawUsage;
      };
      if (parsed?.error?.message) {
        throw new Error(redactErrorText(parsed.error.message, apiKey));
      }
      const blocks = Array.isArray(parsed?.content) ? parsed.content : [];
      const text = blocks
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('\n');
      const thinking = blocks
        .filter((b) => b.type === 'thinking' && typeof b.thinking === 'string')
        .map((b) => b.thinking)
        .join('\n');

      return {
        text,
        reasoning: thinking.trim() ? thinking : undefined,
        finishReason: parsed?.stop_reason,
        streamed: false,
        usage: buildAnthropicUsage(parsed?.usage),
        latencyMs: Date.now() - startedAt,
      };
    };

    if (!stream) {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const res = await fetchJsonWithTimeout(
          endpoint,
          { method: 'POST', headers: buildAnthropicHeaders(), body: JSON.stringify(buildAnthropicPayload()) },
          callTimeoutMs,
          apiKey,
        );
        if (res.ok) return parseAnthropicJsonResult(res.data);
        if (!handleAnthropicCompatFallback(res.status, res.rawText)) {
          throw new Error(`HTTP ${res.status}: ${res.rawText}`);
        }
      }
      throw new Error('Failed invoking Anthropic endpoint after compatibility retries.');
    }

    const executeAnthropicStream = () => {
      const textParts: string[] = [];
      const thinkingParts: string[] = [];
      let stopReason: string | undefined;
      let mergedUsage: AnthropicRawUsage | undefined;

      const mergeUsage = (next?: AnthropicRawUsage) => {
        if (!next) return;
        mergedUsage = {
          input_tokens: next.input_tokens ?? mergedUsage?.input_tokens,
          output_tokens: next.output_tokens ?? mergedUsage?.output_tokens,
          cache_read_input_tokens:
            next.cache_read_input_tokens ?? mergedUsage?.cache_read_input_tokens,
          cache_creation_input_tokens:
            next.cache_creation_input_tokens ?? mergedUsage?.cache_creation_input_tokens,
        };
      };

      const onEvent = (evt: SseEvent) => {
        let payload: {
          type?: string;
          error?: { message?: string };
          message?: { usage?: AnthropicRawUsage; stop_reason?: string };
          content_block?: { type?: string; text?: string; thinking?: string };
          delta?: {
            type?: string;
            text?: string;
            thinking?: string;
            stop_reason?: string;
          };
          usage?: AnthropicRawUsage;
        };
        try {
          payload = JSON.parse(evt.data);
        } catch {
          return;
        }
        const evType = payload.type || evt.event;
        if (evType === 'error' || payload.error?.message) {
          throw new Error(redactErrorText(payload.error?.message || evt.data, apiKey));
        }
        if (evType === 'message_start') {
          mergeUsage(payload.message?.usage);
          if (payload.message?.stop_reason) stopReason = payload.message.stop_reason;
        } else if (evType === 'content_block_start' && payload.content_block) {
          if (payload.content_block.type === 'text' && payload.content_block.text) {
            recordText(textParts, payload.content_block.text);
          } else if (payload.content_block.type === 'thinking' && payload.content_block.thinking) {
            thinkingParts.push(payload.content_block.thinking);
          }
        } else if (evType === 'content_block_delta' && payload.delta) {
          if (payload.delta.type === 'text_delta' && typeof payload.delta.text === 'string') {
            recordText(textParts, payload.delta.text);
          } else if (
            payload.delta.type === 'thinking_delta' &&
            typeof payload.delta.thinking === 'string'
          ) {
            thinkingParts.push(payload.delta.thinking);
          }
        } else if (evType === 'message_delta') {
          if (payload.delta?.stop_reason) stopReason = payload.delta.stop_reason;
          mergeUsage(payload.usage);
        }
      };

      return {
        run: () =>
          fetchSseOrJsonWithTimeout(
            endpoint,
            { method: 'POST', headers: buildAnthropicHeaders(), body: JSON.stringify(buildAnthropicPayload()) },
            callTimeoutMs,
            apiKey,
            onEvent,
          ),
        finalize: (resData?: unknown): InvokeModelResult => {
          if (resData !== undefined) return parseAnthropicJsonResult(resData);
          const thinking = thinkingParts.join('');
          return {
            text: textParts.join(''),
            reasoning: thinking.trim() ? thinking : undefined,
            finishReason: stopReason,
            streamed: true,
            usage: buildAnthropicUsage(mergedUsage),
            latencyMs: Date.now() - startedAt,
          };
        },
      };
    };

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const antAttempt = executeAnthropicStream();
      const res = await antAttempt.run();
      if (res.ok) {
        return res.mode === 'json' ? antAttempt.finalize(res.data) : antAttempt.finalize();
      }
      if (!handleAnthropicCompatFallback(res.status, res.rawText)) {
        throw new Error(`HTTP ${res.status}: ${res.rawText}`);
      }
    }
    throw new Error('Failed invoking Anthropic endpoint after compatibility retries.');
  }

  // Gemini native protocol
  const cleanModel = encodeURIComponent(modelId.replace(/^models\//, ''));
  const endpoint = buildEndpointUrl(
    provider.baseUrl,
    'gemini',
    stream ? `/models/${cleanModel}:streamGenerateContent?alt=sse` : `/models/${cleanModel}:generateContent`,
  );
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

  const attachIdx = findLastUserIndex(nonSystem);

  const contents = nonSystem.map((msg, idx) => {
    const parts: Array<Record<string, unknown>> = [{ text: msg.content }];
    if (idx === attachIdx && (images.length > 0 || audios.length > 0)) {
      for (const media of [...images, ...audios]) {
        parts.push({ inlineData: { mimeType: media.mimeType, data: media.base64 } });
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

  const parseGeminiCandidates = async (
    items: GeminiCandidateResponse[],
    wasStreamed: boolean,
  ): Promise<InvokeModelResult> => {
    const textParts: string[] = [];
    const thoughtParts: string[] = [];
    const generatedImages: GeneratedImageArtifact[] = [];
    let finishReason: string | undefined;
    let lastMeta: GeminiCandidateResponse['usageMetadata'] | undefined;

    for (const item of items) {
      if (item?.error?.message) {
        throw new Error(redactErrorText(item.error.message, apiKey));
      }
      const cand = item?.candidates?.[0];
      if (cand?.finishReason) finishReason = cand.finishReason;
      for (const p of cand?.content?.parts ?? []) {
        if (typeof p.text === 'string') {
          if (p.thought) {
            thoughtParts.push(p.text);
          } else {
            recordText(textParts, p.text);
          }
        }
        if (p.inlineData?.data) {
          const buf = Buffer.from(p.inlineData.data, 'base64');
          generatedImages.push(
            await saveGeneratedImageBuffer(buf, outputDir, p.inlineData.mimeType),
          );
        }
      }
      if (item?.usageMetadata) lastMeta = item.usageMetadata;
    }

    const imageSummary = generatedImages
      .map(
        (img, idx) =>
          `Image ${idx + 1}: ${img.path} (${img.mimeType}, ${(img.bytes / 1024).toFixed(1)} KB)`,
      )
      .join('\n');
    const combinedText = [textParts.join(''), imageSummary].filter(Boolean).join('\n\n');
    const thoughts = thoughtParts.join('');
    return {
      text: combinedText,
      reasoning: thoughts.trim() ? thoughts : undefined,
      finishReason,
      streamed: wasStreamed,
      generatedImages: generatedImages.length > 0 ? generatedImages : undefined,
      usage: buildGeminiUsage(lastMeta),
      latencyMs: Date.now() - startedAt,
    };
  };

  if (!stream) {
    const res = await fetchJsonWithTimeout(
      endpoint,
      { method: 'POST', headers, body: JSON.stringify(body) },
      callTimeoutMs,
      apiKey,
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
    return await parseGeminiCandidates([res.data as GeminiCandidateResponse], false);
  }

  const sseItems: GeminiCandidateResponse[] = [];
  const res = await fetchSseOrJsonWithTimeout(
    endpoint,
    { method: 'POST', headers, body: JSON.stringify(body) },
    callTimeoutMs,
    apiKey,
    (evt) => {
      try {
        const parsed = JSON.parse(evt.data) as GeminiCandidateResponse;
        if (parsed?.error?.message) {
          throw new Error(redactErrorText(parsed.error.message, apiKey));
        }
        sseItems.push(parsed);
      } catch (err) {
        if ((err as Error).message && !(err instanceof SyntaxError)) {
          throw err;
        }
      }
    },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.rawText}`);
  if (res.mode === 'json') {
    const arr = Array.isArray(res.data)
      ? (res.data as GeminiCandidateResponse[])
      : [res.data as GeminiCandidateResponse];
    return await parseGeminiCandidates(arr, false);
  }
  return await parseGeminiCandidates(sseItems, true);
}
