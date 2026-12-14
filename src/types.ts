/**
 * Supported upstream API protocols for third-party model providers.
 */
export type ProtocolType = 'openai' | 'anthropic' | 'gemini';

/**
 * Capability / modality tags configurable per model.
 */
export type ModalityType =
  | 'text'
  | 'vision'
  | 'audio'
  | 'reasoning'
  | 'tools'
  | 'long_context'
  | 'image_gen';

export const ALL_MODALITIES: readonly ModalityType[] = [
  'text',
  'vision',
  'audio',
  'reasoning',
  'tools',
  'long_context',
  'image_gen',
] as const;

/**
 * Configurable default reasoning / thinking tier per model.
 * - 'auto': do not force a reasoning parameter; follow upstream model defaults
 * - 'none': disable reasoning/thinking when supported
 * - 'low' | 'medium' | 'high' | 'xhigh': reasoning depth tiers
 */
export type ReasoningEffort = 'auto' | 'none' | 'low' | 'medium' | 'high' | 'xhigh';

export const ALL_REASONING_EFFORTS: readonly ReasoningEffort[] = [
  'auto',
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
] as const;

export interface ModelConfig {
  id: string;
  label: string;
  enabled: boolean;
  modalities: ModalityType[];
  reasoningEffort?: ReasoningEffort;
  contextWindow?: number;
  notes?: string;
}

export interface ProviderConfig {
  id: string;
  name: string;
  protocol: ProtocolType;
  baseUrl: string;
  apiKey?: string;
  apiKeyEnv?: string;
  enabled: boolean;
  sendStoreFalse?: boolean;
  notes?: string;
  models: ModelConfig[];
  lastFetchedAt?: string;
  updatedAt: string;
}

export type DispatchMode = 'auto' | 'manual';

export const ALL_DISPATCH_MODES: readonly DispatchMode[] = ['auto', 'manual'] as const;

export type UiLanguage = 'auto' | 'zh' | 'en';

export const ALL_UI_LANGUAGES: readonly UiLanguage[] = ['auto', 'zh', 'en'] as const;

export interface UpdateCheckState {
  autoCheck: boolean;
  checkIntervalHours: number;
  lastCheckedAt?: string;
  latestVersion?: string;
  latestReleaseName?: string;
  latestReleaseNotes?: string;
  latestReleaseUrl?: string;
  latestPublishedAt?: string;
  lastError?: string;
}

export interface AppUpdateView extends UpdateCheckState {
  currentVersion: string;
  hasUpdate: boolean;
  agentUpdateCommandZh: string;
  agentUpdateCommandEn: string;
}

export const DEFAULT_CALL_TIMEOUT_SECONDS = 180;
export const MIN_CALL_TIMEOUT_SECONDS = 5;
export const MAX_CALL_TIMEOUT_SECONDS = 3600;

export interface StoreData {
  version: 1;
  dispatchMode: DispatchMode;
  language: UiLanguage;
  stream: boolean;
  requestTimeoutSeconds: number;
  update: UpdateCheckState;
  providers: ProviderConfig[];
}

export interface AppModelView extends ModelConfig {}

export interface AppProviderView {
  id: string;
  name: string;
  protocol: ProtocolType;
  baseUrl: string;
  hasApiKey: boolean;
  maskedApiKey: string;
  apiKeyEnv: string;
  enabled: boolean;
  sendStoreFalse: boolean;
  notes: string;
  models: AppModelView[];
  lastFetchedAt?: string;
  updatedAt: string;
}

export interface SanitizedModelView {
  id: string;
  label: string;
  enabled: boolean;
  modalities: ModalityType[];
  reasoningEffort?: ReasoningEffort;
  contextWindow?: number;
  notes?: string;
}

export interface SanitizedProviderView {
  id: string;
  name: string;
  protocol: ProtocolType;
  baseUrl: string;
  enabled: boolean;
  models: SanitizedModelView[];
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface GeneratedImageArtifact {
  path: string;
  mimeType: string;
  bytes: number;
  revisedPrompt?: string;
}

export interface CallExtraModelParams {
  prompt?: string;
  messages?: ChatMessage[];
  systemPrompt?: string;
  filePaths?: string[];
  blockedDataDir?: string;
  imagePaths?: string[];
  audioPaths?: string[];
  imageSize?: string;
  imageQuality?: string;
  imageCount?: number;
  imageOutputDir?: string;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: ReasoningEffort;
  cacheKey?: string;
  stream?: boolean;
  timeoutSeconds?: number;
  allowImageGenEndpoint?: boolean;
}

export interface InvokeModelResult {
  text: string;
  reasoning?: string;
  finishReason?: string;
  streamed?: boolean;
  generatedImages?: GeneratedImageArtifact[];
  usage?: {
    promptTokens?: number;
    completionTokens?: number;
    totalTokens?: number;
    cachedTokens?: number;
    cacheCreationTokens?: number;
  };
  latencyMs: number;
}
