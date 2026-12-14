import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import type {
  AppProviderView,
  DispatchMode,
  ModalityType,
  ModelConfig,
  ProtocolType,
  ProviderConfig,
  ReasoningEffort,
  SanitizedProviderView,
  StoreData,
  UiLanguage,
  UpdateCheckState,
} from './types.js';
import {
  ALL_DISPATCH_MODES,
  ALL_MODALITIES,
  ALL_REASONING_EFFORTS,
  ALL_UI_LANGUAGES,
  DEFAULT_CALL_TIMEOUT_SECONDS,
  MAX_CALL_TIMEOUT_SECONDS,
  MIN_CALL_TIMEOUT_SECONDS,
} from './types.js';
import { createDefaultUpdateState, DEFAULT_UPDATE_INTERVAL_HOURS } from './updater.js';

/**
 * Clamps and normalizes request max timeout seconds into a safe integer range.
 */
export function normalizeTimeoutSeconds(raw?: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return DEFAULT_CALL_TIMEOUT_SECONDS;
  }
  const rounded = Math.round(raw);
  return Math.max(MIN_CALL_TIMEOUT_SECONDS, Math.min(MAX_CALL_TIMEOUT_SECONDS, rounded));
}

const VALID_PROTOCOLS = new Set<ProtocolType>(['openai', 'anthropic', 'gemini']);
const VALID_MODALITIES = new Set<ModalityType>(ALL_MODALITIES);
const VALID_REASONING_EFFORTS = new Set<ReasoningEffort>(ALL_REASONING_EFFORTS);
const VALID_DISPATCH_MODES = new Set<DispatchMode>(ALL_DISPATCH_MODES);
const VALID_LANGUAGES = new Set<UiLanguage>(ALL_UI_LANGUAGES);

/**
 * Resolves the default persistent data directory if --data-dir is not passed.
 */
export function resolveDefaultDataDir(): string {
  return path.join(os.homedir(), '.gemini', 'config', 'extra-model-data');
}

/**
 * Masks an API key so the UI shows only a non-sensitive prefix/suffix preview.
 */
export function maskApiKey(apiKey?: string): string {
  const trimmed = (apiKey ?? '').trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) return '••••';
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

/**
 * Strips credentials, query params, and fragments from a URL before exposing it to the LLM.
 */
export function sanitizeUrlForModel(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return '(invalid-url)';
  }
}

/**
 * Returns true when a model ID matches known dedicated image-generation model families.
 */
export function isDedicatedImageGenModelId(modelId: string): boolean {
  const id = modelId.toLowerCase();
  return (
    id.includes('gpt-image') ||
    id.includes('dall-e') ||
    id.includes('imagen') ||
    id.includes('flux') ||
    id.includes('midjourney') ||
    id.includes('stable-diffusion') ||
    id.includes('seedream') ||
    id.includes('ideogram') ||
    id.includes('recraft') ||
    id.includes('kolors') ||
    id.includes('wanx') ||
    id.includes('qwen-image') ||
    id.includes('nano-banana') ||
    /(^|[-_])sd(xl|3|1\.5)?([-_.]|$)/.test(id)
  );
}

/**
 * Heuristically infers likely model modalities from a model ID during auto-discovery.
 */
export function inferModalitiesFromModelId(
  modelId: string,
  protocol?: ProtocolType,
): ModalityType[] {
  const id = modelId.toLowerCase();
  const modalities = new Set<ModalityType>();

  if (protocol !== 'anthropic' && isDedicatedImageGenModelId(id)) {
    modalities.add('image_gen');
    return Array.from(modalities);
  }

  modalities.add('text');

  const isExcludedAudioVariant =
    /(?:^|[-_/])(?:tts|transcribe|transcription|whisper|realtime|embedding|image|imagen|live|native-audio)(?:$|[-_/])/.test(
      id,
    );
  const isOpenAIAudioOnly = /(?:^|[/_-])gpt-(?:4o-(?:mini-)?)?audio(?:$|[-_/])/.test(id);
  const isOpenAIAudioChat =
    isOpenAIAudioOnly || /(?:^|[/_-])gpt-6\.3-astra(?:$|[-_/])/.test(id);
  const isGeminiAudioChat =
    /(?:^|[/_-])gemini-(?:2|3|4)(?:\.\d+)?(?:$|[-_/])/.test(id);
  const isQwenAudioChat =
    /(?:^|[/_-])qwen(?:-?\d+(?:\.\d+)?)?-(?:omni|audio)(?:$|[-_/])/.test(id);

  if (
    id.includes('vision') ||
    id.includes('-vl') ||
    id.includes('vl-') ||
    (id.includes('gpt-4o') && !isOpenAIAudioOnly) ||
    id.includes('gpt-4.1') ||
    id.includes('gpt-4.5') ||
    id.includes('gpt-5') ||
    id.includes('gpt-6') ||
    id.includes('claude-3') ||
    id.includes('claude-4') ||
    id.includes('claude-5') ||
    id.includes('claude-sonnet') ||
    id.includes('claude-opus') ||
    id.includes('claude-haiku') ||
    id.includes('gemini') ||
    id.includes('pixtral') ||
    id.includes('qvq')
  ) {
    modalities.add('vision');
  }

  if (
    protocol !== 'anthropic' &&
    !isExcludedAudioVariant &&
    (isOpenAIAudioChat || isGeminiAudioChat || isQwenAudioChat)
  ) {
    modalities.add('audio');
  }

  if (
    id.includes('reasoner') ||
    id.includes('thinking') ||
    id.includes('r1') ||
    id.includes('qwq') ||
    id.includes('qvq') ||
    /(^|[-_/])o[134]($|[-_.])/.test(id) ||
    id.includes('opus') ||
    id.includes('sonnet-4') ||
    id.includes('sonnet-5') ||
    id.includes('gpt-5') ||
    id.includes('gpt-6') ||
    id.includes('gemini-2.5') ||
    id.includes('gemini-3') ||
    id.includes('gemini-4')
  ) {
    modalities.add('reasoning');
  }

  if (
    id.includes('gpt-') ||
    id.includes('claude') ||
    id.includes('gemini') ||
    id.includes('deepseek') ||
    id.includes('qwen') ||
    id.includes('glm') ||
    id.includes('kimi') ||
    id.includes('mistral') ||
    id.includes('llama-3.3') ||
    id.includes('coder')
  ) {
    modalities.add('tools');
  }

  if (
    id.includes('gemini') ||
    id.includes('claude') ||
    id.includes('kimi') ||
    id.includes('128k') ||
    id.includes('200k') ||
    id.includes('1m')
  ) {
    modalities.add('long_context');
  }

  return Array.from(modalities);
}

function normalizeModalities(input?: unknown): ModalityType[] {
  if (!Array.isArray(input)) return ['text'];
  const filtered = input.filter(
    (item): item is ModalityType => typeof item === 'string' && VALID_MODALITIES.has(item as ModalityType),
  );
  return filtered.length > 0 ? Array.from(new Set(filtered)) : ['text'];
}

function normalizeReasoningEffort(input?: unknown): ReasoningEffort | undefined {
  if (typeof input !== 'string') return undefined;
  return VALID_REASONING_EFFORTS.has(input as ReasoningEffort)
    ? (input as ReasoningEffort)
    : undefined;
}

function normalizeModel(raw: Partial<ModelConfig>): ModelConfig | null {
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  return {
    id,
    label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : id,
    enabled: Boolean(raw.enabled),
    modalities: normalizeModalities(raw.modalities),
    reasoningEffort: normalizeReasoningEffort(raw.reasoningEffort),
    contextWindow:
      typeof raw.contextWindow === 'number' && Number.isFinite(raw.contextWindow) && raw.contextWindow > 0
        ? Math.floor(raw.contextWindow)
        : undefined,
    notes: typeof raw.notes === 'string' ? raw.notes.trim() : undefined,
  };
}

function normalizeProvider(raw: Partial<ProviderConfig>): ProviderConfig | null {
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim() : '';
  if (!name || !baseUrl) return null;

  const protocol: ProtocolType =
    typeof raw.protocol === 'string' && VALID_PROTOCOLS.has(raw.protocol as ProtocolType)
      ? (raw.protocol as ProtocolType)
      : 'openai';

  const modelsMap = new Map<string, ModelConfig>();
  if (Array.isArray(raw.models)) {
    for (const item of raw.models) {
      const normalized = normalizeModel(item);
      if (normalized) {
        modelsMap.set(normalized.id, normalized);
      }
    }
  }

  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `prov_${crypto.randomBytes(5).toString('hex')}`,
    name,
    protocol,
    baseUrl,
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    apiKeyEnv: typeof raw.apiKeyEnv === 'string' ? raw.apiKeyEnv.trim() : '',
    enabled: raw.enabled !== false,
    sendStoreFalse: Boolean(raw.sendStoreFalse),
    notes: typeof raw.notes === 'string' ? raw.notes.trim() : '',
    models: Array.from(modelsMap.values()),
    lastFetchedAt: typeof raw.lastFetchedAt === 'string' ? raw.lastFetchedAt : undefined,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}

function normalizeUpdateState(raw?: Partial<UpdateCheckState>): UpdateCheckState {
  const defaults = createDefaultUpdateState();
  if (!raw || typeof raw !== 'object') return defaults;
  const interval =
    typeof raw.checkIntervalHours === 'number' &&
    Number.isFinite(raw.checkIntervalHours) &&
    raw.checkIntervalHours >= 1 &&
    raw.checkIntervalHours <= 168
      ? Math.floor(raw.checkIntervalHours)
      : DEFAULT_UPDATE_INTERVAL_HOURS;
  return {
    autoCheck: raw.autoCheck !== false,
    checkIntervalHours: interval,
    lastCheckedAt: typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : undefined,
    latestVersion: typeof raw.latestVersion === 'string' ? raw.latestVersion : undefined,
    latestReleaseName:
      typeof raw.latestReleaseName === 'string' ? raw.latestReleaseName : undefined,
    latestReleaseNotes:
      typeof raw.latestReleaseNotes === 'string' ? raw.latestReleaseNotes : undefined,
    latestReleaseUrl: typeof raw.latestReleaseUrl === 'string' ? raw.latestReleaseUrl : undefined,
    latestPublishedAt: typeof raw.latestPublishedAt === 'string' ? raw.latestPublishedAt : undefined,
    lastError: typeof raw.lastError === 'string' ? raw.lastError : undefined,
  };
}

/**
 * Persistent local JSON store for extra model providers and models.
 * Writes are serialized in-process and flushed atomically to prevent corruption.
 */
export class ProviderStore {
  public readonly filePath: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.filePath = path.join(dataDir, 'providers.json');
  }

  async load(): Promise<StoreData> {
    try {
      const content = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(content) as Partial<StoreData>;
      const providers: ProviderConfig[] = [];
      if (Array.isArray(parsed.providers)) {
        for (const item of parsed.providers) {
          const normalized = normalizeProvider(item);
          if (normalized) providers.push(normalized);
        }
      }
      const dispatchMode: DispatchMode =
        typeof parsed.dispatchMode === 'string' &&
        VALID_DISPATCH_MODES.has(parsed.dispatchMode as DispatchMode)
          ? (parsed.dispatchMode as DispatchMode)
          : 'auto';
      const language: UiLanguage =
        typeof parsed.language === 'string' && VALID_LANGUAGES.has(parsed.language as UiLanguage)
          ? (parsed.language as UiLanguage)
          : 'auto';
      const stream = typeof parsed.stream === 'boolean' ? parsed.stream : true;
      const requestTimeoutSeconds = normalizeTimeoutSeconds(parsed.requestTimeoutSeconds);
      const update = normalizeUpdateState(parsed.update);
      return {
        version: 1,
        dispatchMode,
        language,
        stream,
        requestTimeoutSeconds,
        update,
        providers,
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ENOENT') {
        return {
          version: 1,
          dispatchMode: 'auto',
          language: 'auto',
          stream: true,
          requestTimeoutSeconds: DEFAULT_CALL_TIMEOUT_SECONDS,
          update: createDefaultUpdateState(),
          providers: [],
        };
      }
      throw new Error(`Failed to read provider config at ${this.filePath}: ${(err as Error).message}`);
    }
  }

  async save(data: StoreData): Promise<void> {
    await this.mutate(async () => data);
  }

  /**
   * Serializes read-modify-write mutations so concurrent UI actions cannot clobber state.
   */
  async mutate<T>(updater: (current: StoreData) => Promise<StoreData | { data: StoreData; result: T }> | StoreData | { data: StoreData; result: T }): Promise<T> {
    let outcome!: T;
    const task = this.writeQueue.then(async () => {
      const current = await this.load();
      const updated = await updater(current);
      const nextData = 'providers' in updated ? updated : updated.data;
      if (!('providers' in updated)) {
        outcome = updated.result;
      }
      await this.writeAtomic(nextData);
    });
    // Keep queue alive even if a single mutation rejects.
    this.writeQueue = task.catch(() => {});
    await task;
    return outcome;
  }

  private async writeAtomic(data: StoreData): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fs.mkdir(dir, { recursive: true });
    const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    const payload = JSON.stringify(data, null, 2);
    await fs.writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    try {
      await fs.rename(tmpPath, this.filePath);
    } catch {
      // Windows fallback when destination is briefly locked by an AV/indexer.
      await fs.copyFile(tmpPath, this.filePath);
      await fs.unlink(tmpPath).catch(() => {});
    }
    await fs.chmod(this.filePath, 0o600).catch(() => {});
  }

  /**
   * Converts providers into UI-safe views with masked API keys.
   */
  toAppViews(providers: ProviderConfig[]): AppProviderView[] {
    return providers.map((p) => {
      const hasRawKey = Boolean(p.apiKey && p.apiKey.trim());
      const envValue = p.apiKeyEnv ? process.env[p.apiKeyEnv] : undefined;
      return {
        id: p.id,
        name: p.name,
        protocol: p.protocol,
        baseUrl: p.baseUrl,
        hasApiKey: hasRawKey || Boolean(envValue && envValue.trim()),
        maskedApiKey: hasRawKey
          ? maskApiKey(p.apiKey)
          : envValue
            ? `env:${p.apiKeyEnv} (${maskApiKey(envValue)})`
            : '',
        apiKeyEnv: p.apiKeyEnv ?? '',
        enabled: p.enabled,
        sendStoreFalse: Boolean(p.sendStoreFalse),
        notes: p.notes ?? '',
        models: p.models.map((m) => ({ ...m })),
        lastFetchedAt: p.lastFetchedAt,
        updatedAt: p.updatedAt,
      };
    });
  }

  /**
   * Converts providers into LLM-safe views with zero API key material and sanitized URLs.
   */
  toSanitizedViews(providers: ProviderConfig[], includeDisabled = false): SanitizedProviderView[] {
    return providers
      .filter((p) => includeDisabled || p.enabled)
      .map((p) => ({
        id: p.id,
        name: p.name,
        protocol: p.protocol,
        baseUrl: sanitizeUrlForModel(p.baseUrl),
        enabled: p.enabled,
        models: p.models
          .filter((m) => includeDisabled || m.enabled)
          .map((m) => ({
            id: m.id,
            label: m.label,
            enabled: m.enabled,
            modalities: m.modalities,
            reasoningEffort: m.reasoningEffort,
            contextWindow: m.contextWindow,
            notes: m.notes,
          })),
      }))
      .filter((p) => includeDisabled || p.models.length > 0);
  }
}

/**
 * Resolves the effective API key from direct config or named environment variable.
 */
export function resolveProviderApiKey(provider: Pick<ProviderConfig, 'apiKey' | 'apiKeyEnv'>): string {
  const direct = (provider.apiKey ?? '').trim();
  if (direct) return direct;
  const envName = (provider.apiKeyEnv ?? '').trim();
  if (envName) {
    return (process.env[envName] ?? '').trim();
  }
  return '';
}

/**
 * Finds a provider by exact ID or case-insensitive name.
 */
export function findProvider(providers: ProviderConfig[], identifier: string): ProviderConfig | undefined {
  const needle = identifier.trim();
  const byId = providers.find((p) => p.id === needle);
  if (byId) return byId;
  const lower = needle.toLowerCase();
  return providers.find((p) => p.name.toLowerCase() === lower);
}
