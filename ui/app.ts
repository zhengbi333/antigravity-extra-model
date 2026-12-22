import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type {
  AppProviderView,
  AppUpdateView,
  DispatchMode,
  ModalityType,
  ModelConfig,
  ProtocolType,
  ReasoningEffort,
  UiLanguage,
} from '../src/types.js';
import { getStrings, type ResolvedLang, type UiStrings } from './i18n.js';

interface AppStateResponse {
  configPath: string;
  dispatchMode: DispatchMode;
  language: UiLanguage;
  stream: boolean;
  requestTimeoutSeconds: number;
  update?: AppUpdateView;
  providers: AppProviderView[];
}

interface PresetTemplate {
  key: string;
  nameZh: string;
  nameEn: string;
  protocol: ProtocolType;
  baseUrl: string;
  apiKeyEnv?: string;
}

const PRESETS: PresetTemplate[] = [
  {
    key: 'relay',
    nameZh: '我的中转站',
    nameEn: 'My OpenAI Relay',
    protocol: 'openai',
    baseUrl: 'https://your-relay.example.com/v1',
  },
  {
    key: 'deepseek',
    nameZh: 'DeepSeek',
    nameEn: 'DeepSeek',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
  },
  {
    key: 'openrouter',
    nameZh: 'OpenRouter',
    nameEn: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
  },
  {
    key: 'openai',
    nameZh: 'OpenAI',
    nameEn: 'OpenAI',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
  },
  {
    key: 'anthropic',
    nameZh: 'Anthropic',
    nameEn: 'Anthropic',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
  },
  {
    key: 'gemini',
    nameZh: 'Custom Gemini',
    nameEn: 'Custom Gemini',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
  },
  {
    key: 'ollama',
    nameZh: 'Ollama (Local)',
    nameEn: 'Ollama (Local)',
    protocol: 'openai',
    baseUrl: 'http://localhost:11434/v1',
  },
];

const MODALITY_ORDER: readonly ModalityType[] = [
  'text',
  'vision',
  'audio',
  'reasoning',
  'tools',
  'long_context',
  'image_gen',
];

const REASONING_ORDER: readonly ReasoningEffort[] = [
  'auto',
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
];

const app = new App({ name: 'Extra Model', version: '0.9.0' }, {});

let providers: AppProviderView[] = [];
let dispatchMode: DispatchMode = 'auto';
let languagePref: UiLanguage = 'auto';
let streamEnabled = true;
let requestTimeoutSeconds = 180;
let updateState: AppUpdateView | null = null;
let updatePanelOpen = false;
let dismissedUpdateBannerVersion: string | null = null;
let checkingUpdates = false;
let autoCheckTriggeredThisBoot = false;
let hostLocale = '';
let configPath = '';
let selectedId: string | 'NEW' | null = null;
let searchQuery = '';
let onlyEnabledModels = false;
let isEditingConnection = false;
let showManualAdd = false;
let confirmDeleteId: string | null = null;
let confirmDeleteTimer: number | null = null;
let busyAction: 'save' | 'save-fetch' | 'test' | 'fetch' | 'delete' | null = null;
let toastTimer: number | null = null;
let loadingPromise: Promise<void> | null = null;

interface BannerState {
  kind: 'info' | 'success' | 'error';
  message: string;
}
const bannerByProvider = new Map<string, BannerState>();

interface ProviderDraft {
  id?: string;
  name: string;
  protocol: ProtocolType;
  baseUrl: string;
  apiKey: string;
  clearApiKey: boolean;
  apiKeyEnv: string;
  enabled: boolean;
  sendStoreFalse: boolean;
  notes: string;
  dirty: boolean;
}

function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl.trim()).hostname.toLowerCase();
    return host === 'localhost' || host === '::1' || host === '[::1]' || host.startsWith('127.');
  } catch {
    return false;
  }
}

let draft: ProviderDraft | null = null;

function resolveLang(): ResolvedLang {
  if (languagePref === 'zh' || languagePref === 'en') return languagePref;
  const candidate = (hostLocale || navigator.language || '').toLowerCase();
  return candidate.startsWith('zh') ? 'zh' : 'en';
}

function t(): UiStrings {
  return getStrings(resolveLang());
}

function esc(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message: string, kind: 'info' | 'success' | 'error' = 'info'): void {
  const el = document.getElementById('toast-bar');
  if (!el) return;
  el.textContent = message;
  el.className = `toast ${kind}`;
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.className = 'toast hidden';
  }, 3400);
}

function setBanner(key: string, banner: BannerState | null): void {
  if (banner) {
    bannerByProvider.set(key, banner);
  } else {
    bannerByProvider.delete(key);
  }
}

function extractResultPayload<T>(result: {
  isError?: boolean;
  structuredContent?: unknown;
  content?: Array<{ type?: string; text?: string }>;
}): T {
  if (result.isError) {
    const errText = result.content?.find((c) => c.type === 'text')?.text ?? 'Operation failed';
    throw new Error(errText);
  }
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent as T;
  }
  const raw = result.content?.find((c) => c.type === 'text')?.text ?? '{}';
  return JSON.parse(raw) as T;
}

async function callAppTool<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const res = await app.callServerTool({ name, arguments: args });
  return extractResultPayload<T>(res as never);
}

function createEmptyDraft(preset?: PresetTemplate): ProviderDraft {
  const lang = resolveLang();
  return {
    name: preset ? (lang === 'en' ? preset.nameEn : preset.nameZh) : t().defaultProviderName,
    protocol: preset?.protocol ?? 'openai',
    baseUrl: preset?.baseUrl ?? 'https://api.openai.com/v1',
    apiKey: '',
    clearApiKey: false,
    apiKeyEnv: preset?.apiKeyEnv ?? '',
    enabled: true,
    sendStoreFalse: false,
    notes: '',
    dirty: false,
  };
}

function syncDraftFromSelection(force = false): void {
  if (selectedId === 'NEW') {
    if (force || !draft || draft.id) {
      draft = createEmptyDraft();
    }
    isEditingConnection = true;
    return;
  }

  const found = providers.find((p) => p.id === selectedId);
  if (!found) {
    if (providers.length > 0) {
      selectedId = providers[0].id;
      syncDraftFromSelection(true);
    } else {
      selectedId = 'NEW';
      draft = createEmptyDraft();
      isEditingConnection = true;
    }
    return;
  }

  if (!force && draft && draft.id === found.id && draft.dirty) {
    return;
  }

  draft = {
    id: found.id,
    name: found.name,
    protocol: found.protocol,
    baseUrl: found.baseUrl,
    apiKey: '',
    clearApiKey: false,
    apiKeyEnv: found.apiKeyEnv,
    enabled: found.enabled,
    sendStoreFalse: Boolean(found.sendStoreFalse),
    notes: found.notes,
    dirty: false,
  };
}

async function refreshState(preferredId?: string): Promise<void> {
  if (loadingPromise) return loadingPromise;
  loadingPromise = (async () => {
    try {
      const state = await callAppTool<AppStateResponse>('app_get_state');
      providers = state.providers ?? [];
      dispatchMode = state.dispatchMode ?? 'auto';
      languagePref = state.language ?? 'auto';
      streamEnabled = typeof state.stream === 'boolean' ? state.stream : true;
      requestTimeoutSeconds =
        typeof state.requestTimeoutSeconds === 'number' && Number.isFinite(state.requestTimeoutSeconds)
          ? state.requestTimeoutSeconds
          : 180;
      updateState = state.update ?? null;
      configPath = state.configPath ?? '';
      if (preferredId) {
        selectedId = preferredId;
        isEditingConnection = false;
      } else if (!selectedId && providers.length > 0) {
        selectedId = providers[0].id;
        isEditingConnection = false;
      } else if (!selectedId) {
        selectedId = 'NEW';
        isEditingConnection = true;
      }
      syncDraftFromSelection(false);
      renderAll();
    } catch (err) {
      showToast(t().toastLoadFail((err as Error).message), 'error');
    } finally {
      loadingPromise = null;
    }
  })();
  return loadingPromise;
}

function renderSummary(): void {
  const s = t();
  const lang = resolveLang();
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';

  const titleEl = document.getElementById('app-title');
  const policyLabelEl = document.getElementById('policy-label');
  const autoBtn = document.getElementById('btn-mode-auto');
  const manualBtn = document.getElementById('btn-mode-manual');
  const streamLabelEl = document.getElementById('stream-label');
  const streamOnBtn = document.getElementById('btn-stream-on');
  const streamOffBtn = document.getElementById('btn-stream-off');
  const timeoutLabelEl = document.getElementById('timeout-label');
  const timeoutUnitEl = document.getElementById('timeout-unit');
  const timeoutInput = document.getElementById('input-timeout-sec') as HTMLInputElement | null;
  const timeoutWrap = timeoutInput?.closest('.timeout-control') as HTMLElement | null;
  const langBtn = document.getElementById('btn-lang-toggle');
  const refreshBtn = document.getElementById('btn-refresh');
  const newBtn = document.getElementById('btn-new-provider');
  const sidebarTitle = document.getElementById('sidebar-title');

  if (titleEl) titleEl.textContent = s.appTitle;
  if (policyLabelEl) policyLabelEl.textContent = s.dispatchLabel;
  if (autoBtn) {
    autoBtn.textContent = s.modeAuto;
    autoBtn.title = s.modeAutoTitle;
    autoBtn.className = `seg-btn ${dispatchMode === 'auto' ? 'active' : ''}`;
  }
  if (manualBtn) {
    manualBtn.textContent = s.modeManual;
    manualBtn.title = s.modeManualTitle;
    manualBtn.className = `seg-btn ${dispatchMode === 'manual' ? 'active' : ''}`;
  }
  if (streamLabelEl) streamLabelEl.textContent = s.streamLabel;
  if (streamOnBtn) {
    streamOnBtn.textContent = s.streamOn;
    streamOnBtn.title = s.streamOnTitle;
    streamOnBtn.className = `seg-btn ${streamEnabled ? 'active' : ''}`;
  }
  if (streamOffBtn) {
    streamOffBtn.textContent = s.streamOff;
    streamOffBtn.title = s.streamOffTitle;
    streamOffBtn.className = `seg-btn ${!streamEnabled ? 'active' : ''}`;
  }
  if (timeoutLabelEl) timeoutLabelEl.textContent = s.timeoutLabel;
  if (timeoutUnitEl) timeoutUnitEl.textContent = s.timeoutUnit;
  if (timeoutWrap) timeoutWrap.title = s.timeoutTitle;
  if (timeoutInput && document.activeElement !== timeoutInput) {
    timeoutInput.value = String(requestTimeoutSeconds);
  }
  if (langBtn) langBtn.textContent = lang === 'en' ? '中文' : 'EN';
  const updateTriggerBtn = document.getElementById('btn-update-panel');
  const updateTriggerText = document.getElementById('update-trigger-text');
  const updateRedDot = document.getElementById('update-red-dot');
  if (updateTriggerBtn && updateTriggerText && updateRedDot) {
    const curVer = updateState?.currentVersion ?? '0.6.0';
    const hasUpdate = Boolean(updateState?.hasUpdate);
    updateTriggerText.textContent = hasUpdate && updateState?.latestVersion ? `v${curVer} → v${updateState.latestVersion}` : `v${curVer}`;
    updateTriggerBtn.title = s.updateBtnTitle(curVer, hasUpdate);
    updateTriggerBtn.className = `btn btn-secondary btn-sm update-trigger${hasUpdate ? ' has-update' : ''}`;
    updateRedDot.className = hasUpdate ? 'update-red-dot' : 'update-red-dot hidden';
  }
  if (refreshBtn) {
    refreshBtn.textContent = s.refresh;
    refreshBtn.title = s.refreshTitle;
  }
  if (newBtn) newBtn.textContent = s.newProvider;
  if (sidebarTitle) sidebarTitle.textContent = s.providersHeading;

  const pillEl = document.getElementById('summary-pill');
  const textEl = document.getElementById('summary-text');
  const countEl = document.getElementById('provider-count');
  if (countEl) countEl.textContent = String(providers.length);
  if (!textEl || !pillEl) return;

  const enabledProviders = providers.filter((p) => p.enabled);
  const enabledModels = enabledProviders.reduce(
    (sum, p) => sum + p.models.filter((m) => m.enabled).length,
    0,
  );
  pillEl.className = enabledModels > 0 ? 'status-pill active' : 'status-pill';
  textEl.textContent =
    providers.length === 0
      ? s.noProvidersSummary
      : s.summaryCounts(enabledProviders.length, enabledModels);
}

function renderSidebar(): void {
  const listEl = document.getElementById('provider-list');
  if (!listEl) return;
  const s = t();

  if (providers.length === 0) {
    listEl.innerHTML = `<div class="empty-state">${esc(s.noProvidersSide)}<br/><span class="hint">${esc(s.noProvidersSideHint)}</span></div>`;
    return;
  }

  listEl.innerHTML = providers
    .map((p) => {
      const activeClass = selectedId === p.id ? 'active' : '';
      const enabledModels = p.models.filter((m) => m.enabled).length;
      return `
        <div class="provider-item ${activeClass}" data-select-provider="${esc(p.id)}">
          <div class="provider-item-top">
            <div class="provider-name-wrap">
              <span class="dot-indicator ${p.enabled && enabledModels > 0 ? 'on' : ''}"></span>
              <span class="provider-name" title="${esc(p.name)}">${esc(p.name)}</span>
            </div>
            <label class="switch" title="${esc(s.toggleProviderTitle)}">
              <input type="checkbox" data-toggle-provider="${esc(p.id)}" ${p.enabled ? 'checked' : ''} />
              <span class="slider"></span>
            </label>
          </div>
          <div class="provider-meta">
            <span class="badge">${esc(p.protocol)}</span>
            <span>${esc(s.modelsCount(enabledModels, p.models.length))}</span>
          </div>
        </div>
      `;
    })
    .join('');

  listEl.querySelectorAll<HTMLElement>('[data-select-provider]').forEach((el) => {
    el.addEventListener('click', (ev) => {
      if ((ev.target as HTMLElement).closest('.switch')) return;
      const nextId = el.dataset.selectProvider ?? null;
      if (nextId === selectedId) return;
      selectedId = nextId;
      isEditingConnection = false;
      showManualAdd = false;
      confirmDeleteId = null;
      searchQuery = '';
      syncDraftFromSelection(true);
      renderAll();
    });
  });

  listEl.querySelectorAll<HTMLInputElement>('[data-toggle-provider]').forEach((input) => {
    input.addEventListener('change', async () => {
      const id = input.dataset.toggleProvider!;
      const enabled = input.checked;
      try {
        const res = await callAppTool<{ providers: AppProviderView[] }>('app_toggle_provider', {
          id,
          enabled,
        });
        providers = res.providers;
        if (draft?.id === id) draft.enabled = enabled;
        renderSummary();
        renderSidebar();
        if (selectedId === id) renderProviderSection();
        showToast(enabled ? t().toastProviderEnabled : t().toastProviderDisabled, 'success');
      } catch (err) {
        input.checked = !enabled;
        showToast(t().toastToggleFail((err as Error).message), 'error');
      }
    });
  });
}

function getSortedFilteredModels(provider: AppProviderView): ModelConfig[] {
  const q = searchQuery.trim().toLowerCase();
  return [...provider.models]
    .filter((m) => {
      if (onlyEnabledModels && !m.enabled) return false;
      if (!q) return true;
      return (
        m.id.toLowerCase().includes(q) ||
        m.label.toLowerCase().includes(q) ||
        m.modalities.some((mod) => mod.includes(q)) ||
        (m.reasoningEffort ?? '').includes(q)
      );
    })
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.id.localeCompare(b.id);
    });
}

function renderProviderSection(): void {
  const container = document.getElementById('provider-section');
  if (!container) return;
  if (!draft) syncDraftFromSelection(true);
  if (!draft) return;

  const s = t();
  const currentProvider = draft.id ? providers.find((p) => p.id === draft!.id) : undefined;
  const isNew = !currentProvider;
  const bannerKey = currentProvider ? currentProvider.id : 'NEW';
  const banner = bannerByProvider.get(bannerKey);

  const bannerHtml = banner
    ? `
      <div class="inline-banner ${banner.kind}">
        <span>${esc(banner.message)}</span>
        <button id="btn-close-banner" type="button" class="banner-close" title="${esc(s.closeBannerTitle)}">×</button>
      </div>
    `
    : '';

  const hasClaudeModelUnderOpenAI =
    !isNew &&
    currentProvider.protocol === 'openai' &&
    currentProvider.models.some((m) => m.enabled && /claude/i.test(m.id));
  const claudeCacheTipHtml = hasClaudeModelUnderOpenAI
    ? `<div class="inline-banner info" style="margin-top:8px;"><span>${esc(s.claudeOpenaiCacheTip)}</span></div>`
    : '';
  const showLoopbackStoreTip =
    !isNew &&
    currentProvider.protocol === 'openai' &&
    !currentProvider.sendStoreFalse &&
    isLoopbackUrl(currentProvider.baseUrl) &&
    currentProvider.models.some((m) => m.enabled && !/claude/i.test(m.id));
  const loopbackStoreTipHtml = showLoopbackStoreTip
    ? `<div class="inline-banner info" style="margin-top:8px;"><span>${esc(s.loopbackStoreCacheTip)}</span></div>`
    : '';

  const summaryBarHtml = !isNew
    ? `
      <div class="provider-summary-bar">
        <div class="provider-summary-info">
          <div class="provider-title-row">
            <h2 class="card-title">${esc(currentProvider.name)}</h2>
            <span class="badge">${esc(currentProvider.protocol)}</span>
            <span class="badge ${currentProvider.hasApiKey ? 'ok' : 'warn'}">${
              currentProvider.hasApiKey ? esc(s.keySet(currentProvider.maskedApiKey)) : esc(s.keyMissing)
            }</span>
            ${draft.dirty ? `<span class="dirty-badge">${esc(s.unsavedChanges)}</span>` : ''}
          </div>
          <div class="provider-subline">
            <span>${esc(currentProvider.baseUrl)}</span>
            ${currentProvider.protocol === 'openai' && currentProvider.sendStoreFalse ? `<span>· store: false</span>` : ''}
            ${currentProvider.notes ? `<span>· ${esc(currentProvider.notes)}</span>` : ''}
          </div>
        </div>
        <div class="button-group">
          <button id="btn-quick-test" type="button" class="btn btn-secondary btn-sm" ${busyAction ? 'disabled' : ''}>
            ${esc(busyAction === 'test' ? s.testing : s.testConn)}
          </button>
          <button id="btn-quick-fetch" type="button" class="btn btn-secondary btn-sm" ${busyAction ? 'disabled' : ''}>
            ${esc(busyAction === 'fetch' ? s.fetching : s.fetchModels)}
          </button>
          <button id="btn-toggle-edit" type="button" class="btn ${isEditingConnection ? 'btn-primary' : 'btn-secondary'} btn-sm">
            ${esc(isEditingConnection ? s.collapseConn : s.editConn)}
          </button>
        </div>
      </div>
    `
    : `
      <div class="card-header" style="margin-bottom:10px;">
        <h2 class="card-title">${esc(s.addProviderTitle)}</h2>
        <span class="hint">${esc(s.localOnlyHint)}</span>
      </div>
    `;

  const showForm = isNew || isEditingConnection;
  let formHtml = '';
  if (showForm) {
    const presetHtml = isNew
      ? `
        <div class="preset-row">
          ${PRESETS.map(
            (p) =>
              `<button type="button" class="preset-btn" data-preset="${esc(p.key)}">${esc(s.presets[p.key] ?? p.key)}</button>`,
          ).join('')}
        </div>
      `
      : '';

    const keyPlaceholder = currentProvider?.hasApiKey
      ? s.keyKeepPlaceholder(currentProvider.maskedApiKey)
      : s.keyInputPlaceholder;

    const hasAdvanced = Boolean(
      draft.apiKeyEnv ||
        draft.notes ||
        draft.clearApiKey ||
        (draft.protocol === 'openai' && (draft.sendStoreFalse || isLoopbackUrl(draft.baseUrl))),
    );
    const isConfirmingDelete = currentProvider && confirmDeleteId === currentProvider.id;

    formHtml = `
      <div class="form-panel ${isNew ? 'standalone' : ''}">
        ${presetHtml}
        <div class="form-grid">
          <div class="field">
            <label for="field-name">${esc(s.fieldName)}</label>
            <input id="field-name" type="text" value="${esc(draft.name)}" placeholder="${esc(s.fieldNamePlaceholder)}" />
          </div>
          <div class="field">
            <label for="field-protocol">${esc(s.fieldProtocol)}</label>
            <select id="field-protocol">
              <option value="openai" ${draft.protocol === 'openai' ? 'selected' : ''}>${esc(s.protoOpenAI)}</option>
              <option value="anthropic" ${draft.protocol === 'anthropic' ? 'selected' : ''}>${esc(s.protoAnthropic)}</option>
              <option value="gemini" ${draft.protocol === 'gemini' ? 'selected' : ''}>${esc(s.protoGemini)}</option>
            </select>
          </div>
          <div class="field full">
            <label for="field-url">${esc(s.fieldUrl)}</label>
            <input id="field-url" type="url" value="${esc(draft.baseUrl)}" placeholder="https://api.example.com/v1" />
          </div>
          <div class="field full">
            <label for="field-key">${esc(s.fieldKey)}</label>
            <div class="key-input-row">
              <input id="field-key" type="password" value="${esc(draft.apiKey)}" placeholder="${esc(keyPlaceholder)}" autocomplete="off" />
              <button id="btn-toggle-key-vis" type="button" class="btn btn-secondary btn-sm">${esc(s.showKey)}</button>
            </div>
          </div>
        </div>

        <details class="advanced-details" ${hasAdvanced ? 'open' : ''}>
          <summary>${esc(s.advancedSummary(Boolean(currentProvider?.hasApiKey)))}</summary>
          <div class="form-grid">
            <div class="field">
              <label for="field-key-env">${esc(s.fieldKeyEnv)}</label>
              <input id="field-key-env" type="text" value="${esc(draft.apiKeyEnv)}" placeholder="${esc(s.fieldKeyEnvPlaceholder)}" />
            </div>
            <div class="field">
              <label for="field-notes">${esc(s.fieldNotes)}</label>
              <input id="field-notes" type="text" value="${esc(draft.notes)}" placeholder="${esc(s.fieldNotesPlaceholder)}" />
            </div>
            ${
              draft.protocol === 'openai'
                ? `<div class="field full">
                     <label class="checkbox-inline">
                       <input id="field-send-store-false" type="checkbox" ${draft.sendStoreFalse ? 'checked' : ''} />
                       <span>${esc(s.sendStoreFalseLabel)}</span>
                     </label>
                   </div>`
                : ''
            }
            ${
              currentProvider?.hasApiKey
                ? `<div class="field full">
                     <label class="checkbox-inline">
                       <input id="field-clear-key" type="checkbox" ${draft.clearApiKey ? 'checked' : ''} />
                       <span>${esc(s.clearSavedKey)}</span>
                     </label>
                   </div>`
                : ''
            }
          </div>
        </details>

        <div class="button-row">
          <div class="button-group">
            ${
              isNew
                ? `<button id="btn-save-and-fetch" type="button" class="btn btn-primary" ${busyAction ? 'disabled' : ''}>
                     ${esc(busyAction === 'save-fetch' ? s.savingAndFetching : s.saveAndFetch)}
                   </button>
                   <button id="btn-save-provider" type="button" class="btn btn-secondary" ${busyAction ? 'disabled' : ''}>
                     ${esc(busyAction === 'save' ? s.saving : s.saveOnly)}
                   </button>
                   <button id="btn-form-test" type="button" class="btn btn-ghost" ${busyAction ? 'disabled' : ''}>
                     ${esc(busyAction === 'test' ? s.testing : s.testConn)}
                   </button>`
                : `<button id="btn-save-provider" type="button" class="btn btn-primary" ${busyAction ? 'disabled' : ''}>
                     ${esc(busyAction === 'save' ? s.saving : s.saveChanges)}
                   </button>
                   <button id="btn-cancel-edit" type="button" class="btn btn-ghost" ${busyAction ? 'disabled' : ''}>${esc(s.cancel)}</button>`
            }
          </div>

          ${
            !isNew
              ? isConfirmingDelete
                ? `<div class="button-group">
                     <button id="btn-confirm-delete" type="button" class="btn btn-danger-solid btn-sm" ${busyAction ? 'disabled' : ''}>
                       ${esc(busyAction === 'delete' ? s.deleting : s.confirmDelete)}
                     </button>
                     <button id="btn-cancel-delete" type="button" class="btn btn-ghost btn-sm">${esc(s.cancel)}</button>
                   </div>`
                : `<button id="btn-ask-delete" type="button" class="btn btn-danger btn-sm" ${busyAction ? 'disabled' : ''}>${esc(s.deleteProvider)}</button>`
              : ''
          }
        </div>
        ${
          configPath
            ? `<div class="config-footer">${esc(s.localConfigPath(configPath))}</div>`
            : ''
        }
      </div>
    `;
  }

  container.innerHTML = `<div class="card">${summaryBarHtml}${bannerHtml}${claudeCacheTipHtml}${loopbackStoreTipHtml}${formHtml}</div>`;
  bindProviderSectionEvents(currentProvider, bannerKey);
}

function bindProviderSectionEvents(currentProvider: AppProviderView | undefined, bannerKey: string): void {
  document.getElementById('btn-close-banner')?.addEventListener('click', () => {
    setBanner(bannerKey, null);
    renderProviderSection();
  });

  document.getElementById('btn-toggle-edit')?.addEventListener('click', () => {
    isEditingConnection = !isEditingConnection;
    confirmDeleteId = null;
    renderProviderSection();
  });

  const markDirty = () => {
    if (draft && !draft.dirty) draft.dirty = true;
  };

  const nameEl = document.getElementById('field-name') as HTMLInputElement | null;
  const protoEl = document.getElementById('field-protocol') as HTMLSelectElement | null;
  const urlEl = document.getElementById('field-url') as HTMLInputElement | null;
  const keyEl = document.getElementById('field-key') as HTMLInputElement | null;
  const clearKeyEl = document.getElementById('field-clear-key') as HTMLInputElement | null;
  const sendStoreFalseEl = document.getElementById('field-send-store-false') as HTMLInputElement | null;
  const envEl = document.getElementById('field-key-env') as HTMLInputElement | null;
  const notesEl = document.getElementById('field-notes') as HTMLInputElement | null;

  nameEl?.addEventListener('input', () => {
    if (draft) { draft.name = nameEl.value; markDirty(); }
  });
  protoEl?.addEventListener('change', () => {
    if (draft) {
      draft.protocol = protoEl.value as ProtocolType;
      markDirty();
      renderProviderSection();
    }
  });
  urlEl?.addEventListener('input', () => {
    if (draft) { draft.baseUrl = urlEl.value; markDirty(); }
  });
  keyEl?.addEventListener('input', () => {
    if (draft) { draft.apiKey = keyEl.value; markDirty(); }
  });
  clearKeyEl?.addEventListener('change', () => {
    if (draft) { draft.clearApiKey = clearKeyEl.checked; markDirty(); }
  });
  sendStoreFalseEl?.addEventListener('change', () => {
    if (draft) { draft.sendStoreFalse = sendStoreFalseEl.checked; markDirty(); }
  });
  envEl?.addEventListener('input', () => {
    if (draft) { draft.apiKeyEnv = envEl.value; markDirty(); }
  });
  notesEl?.addEventListener('input', () => {
    if (draft) { draft.notes = notesEl.value; markDirty(); }
  });

  document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = PRESETS.find((p) => p.key === btn.dataset.preset);
      if (preset) {
        draft = createEmptyDraft(preset);
        renderProviderSection();
      }
    });
  });

  const toggleVisBtn = document.getElementById('btn-toggle-key-vis');
  toggleVisBtn?.addEventListener('click', () => {
    if (!keyEl) return;
    const nextIsText = keyEl.type === 'password';
    keyEl.type = nextIsText ? 'text' : 'password';
    toggleVisBtn.textContent = nextIsText ? t().hideKey : t().showKey;
  });

  const runSave = async (autoFetchAfter: boolean) => {
    if (!draft || busyAction) return;
    if (!draft.name.trim() || !draft.baseUrl.trim()) {
      setBanner(bannerKey, { kind: 'error', message: t().toastFillNameUrl });
      renderProviderSection();
      return;
    }
    busyAction = autoFetchAfter ? 'save-fetch' : 'save';
    renderProviderSection();
    try {
      const res = await callAppTool<{ savedProviderId: string; providers: AppProviderView[] }>(
        'app_save_provider',
        {
          id: draft.id,
          name: draft.name,
          protocol: draft.protocol,
          baseUrl: draft.baseUrl,
          apiKey: draft.apiKey,
          clearApiKey: draft.clearApiKey,
          apiKeyEnv: draft.apiKeyEnv,
          enabled: draft.enabled,
          sendStoreFalse: draft.protocol === 'openai' ? draft.sendStoreFalse : false,
          notes: draft.notes,
        },
      );
      providers = res.providers;
      selectedId = res.savedProviderId;
      isEditingConnection = false;
      syncDraftFromSelection(true);

      if (autoFetchAfter) {
        try {
          const fetched = await callAppTool<{
            added: number;
            fetchedCount: number;
            latencyMs: number;
            providers: AppProviderView[];
          }>('app_fetch_models', { id: res.savedProviderId });
          providers = fetched.providers;
          syncDraftFromSelection(true);
          setBanner(res.savedProviderId, {
            kind: 'success',
            message: t().toastSavedAndFetched(fetched.fetchedCount, fetched.added, fetched.latencyMs),
          });
        } catch (fetchErr) {
          setBanner(res.savedProviderId, {
            kind: 'error',
            message: t().toastSavedFetchFail((fetchErr as Error).message),
          });
        }
      } else {
        setBanner(res.savedProviderId, { kind: 'success', message: t().toastSaved });
      }
    } catch (err) {
      setBanner(bannerKey, { kind: 'error', message: t().toastSaveFail((err as Error).message) });
    } finally {
      busyAction = null;
      renderAll();
    }
  };

  document.getElementById('btn-save-provider')?.addEventListener('click', () => void runSave(false));
  document.getElementById('btn-save-and-fetch')?.addEventListener('click', () => void runSave(true));

  document.getElementById('btn-cancel-edit')?.addEventListener('click', () => {
    isEditingConnection = false;
    confirmDeleteId = null;
    syncDraftFromSelection(true);
    renderProviderSection();
  });

  const runTest = async () => {
    if (!draft || busyAction) return;
    busyAction = 'test';
    renderProviderSection();
    try {
      const res = await callAppTool<{
        ok: boolean;
        latencyMs: number;
        modelCount: number;
        message: string;
      }>('app_test_provider', {
        id: draft.id,
        protocol: draft.protocol,
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey,
        apiKeyEnv: draft.apiKeyEnv,
      });
      setBanner(bannerKey, {
        kind: res.ok ? 'success' : 'error',
        message: res.ok ? t().toastTestOk(res.latencyMs, res.modelCount) : t().toastTestFail(res.message),
      });
    } catch (err) {
      setBanner(bannerKey, { kind: 'error', message: t().toastTestFail((err as Error).message) });
    } finally {
      busyAction = null;
      renderProviderSection();
    }
  };

  document.getElementById('btn-quick-test')?.addEventListener('click', () => void runTest());
  document.getElementById('btn-form-test')?.addEventListener('click', () => void runTest());

  document.getElementById('btn-quick-fetch')?.addEventListener('click', async () => {
    if (!currentProvider || busyAction) return;
    busyAction = 'fetch';
    renderProviderSection();
    try {
      const res = await callAppTool<{
        added: number;
        fetchedCount: number;
        latencyMs: number;
        providers: AppProviderView[];
      }>('app_fetch_models', { id: currentProvider.id });
      providers = res.providers;
      syncDraftFromSelection(false);
      setBanner(currentProvider.id, {
        kind: 'success',
        message: t().toastFetchOk(res.fetchedCount, res.added, res.latencyMs),
      });
    } catch (err) {
      setBanner(currentProvider.id, { kind: 'error', message: (err as Error).message });
    } finally {
      busyAction = null;
      renderSummary();
      renderSidebar();
      renderProviderSection();
      renderModelsSection();
    }
  });

  document.getElementById('btn-ask-delete')?.addEventListener('click', () => {
    if (!currentProvider) return;
    confirmDeleteId = currentProvider.id;
    if (confirmDeleteTimer !== null) window.clearTimeout(confirmDeleteTimer);
    confirmDeleteTimer = window.setTimeout(() => {
      if (confirmDeleteId === currentProvider.id) {
        confirmDeleteId = null;
        renderProviderSection();
      }
    }, 4000);
    renderProviderSection();
  });

  document.getElementById('btn-cancel-delete')?.addEventListener('click', () => {
    confirmDeleteId = null;
    renderProviderSection();
  });

  document.getElementById('btn-confirm-delete')?.addEventListener('click', async () => {
    if (!currentProvider || busyAction) return;
    busyAction = 'delete';
    renderProviderSection();
    try {
      const res = await callAppTool<{ providers: AppProviderView[] }>('app_delete_provider', {
        id: currentProvider.id,
      });
      providers = res.providers;
      bannerByProvider.delete(currentProvider.id);
      confirmDeleteId = null;
      selectedId = providers.length > 0 ? providers[0].id : 'NEW';
      isEditingConnection = selectedId === 'NEW';
      syncDraftFromSelection(true);
      showToast(t().toastDeleted(currentProvider.name), 'success');
    } catch (err) {
      setBanner(currentProvider.id, { kind: 'error', message: t().toastDeleteFail((err as Error).message) });
    } finally {
      busyAction = null;
      renderAll();
    }
  });
}

function renderModelsSection(): void {
  const container = document.getElementById('models-section');
  if (!container) return;

  const currentProvider =
    selectedId && selectedId !== 'NEW' ? providers.find((p) => p.id === selectedId) : undefined;
  if (!currentProvider) {
    container.innerHTML = '';
    return;
  }

  const s = t();
  const prevScrollTop = container.querySelector<HTMLElement>('.model-list')?.scrollTop ?? 0;
  const filteredModels = getSortedFilteredModels(currentProvider);
  const enabledCount = currentProvider.models.filter((m) => m.enabled).length;

  container.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">${esc(s.modelsCardTitle)}</h2>
          <span id="models-hint-text" class="hint">${esc(s.modelsHint(enabledCount, currentProvider.models.length))}</span>
        </div>
        <div class="button-group">
          <button id="btn-toggle-manual" type="button" class="btn btn-secondary btn-sm">
            ${esc(showManualAdd ? s.collapseManualAdd : s.manualAdd)}
          </button>
          <button id="btn-enable-visible" type="button" class="btn btn-ghost btn-sm" ${filteredModels.length === 0 ? 'disabled' : ''}>${esc(s.enableAll)}</button>
          <button id="btn-disable-visible" type="button" class="btn btn-ghost btn-sm" ${filteredModels.length === 0 ? 'disabled' : ''}>${esc(s.disableAll)}</button>
        </div>
      </div>

      <div class="models-toolbar">
        <input id="model-search" class="search-input" type="search" value="${esc(searchQuery)}" placeholder="${esc(s.searchPlaceholder)}" />
        <div class="filter-tabs" role="tablist">
          <button id="tab-all-models" type="button" class="filter-tab ${!onlyEnabledModels ? 'active' : ''}">${esc(s.tabAll(currentProvider.models.length))}</button>
          <button id="tab-enabled-models" type="button" class="filter-tab ${onlyEnabledModels ? 'active' : ''}">${esc(s.tabEnabled(enabledCount))}</button>
        </div>
      </div>

      ${
        showManualAdd
          ? `<div class="manual-add-row">
               <input id="manual-model-id" type="text" placeholder="${esc(s.manualIdPlaceholder)}" />
               <input id="manual-model-label" type="text" placeholder="${esc(s.manualLabelPlaceholder)}" />
               <button id="btn-add-model" type="button" class="btn btn-primary btn-sm">${esc(s.addAndEnable)}</button>
             </div>`
          : ''
      }

      <div id="model-list-scroll" class="model-list">
        ${renderModelRowsHtml(filteredModels)}
      </div>
    </div>
  `;

  bindModelsSectionEvents(currentProvider);

  const listEl = container.querySelector<HTMLElement>('.model-list');
  if (listEl && prevScrollTop > 0) {
    listEl.scrollTop = prevScrollTop;
  }
}

function renderModelRowsHtml(models: ModelConfig[]): string {
  const s = t();
  if (models.length === 0) {
    return `<div class="empty-state">${esc(s.emptyModels)}</div>`;
  }

  return models
    .map((m) => {
      const rowClass = m.enabled ? 'enabled-model' : 'disabled-model';
      const modChips = MODALITY_ORDER.map((modId) => {
        const meta = s.modalities[modId];
        const active = m.modalities.includes(modId);
        return `<button type="button" class="modality-chip mod-${modId} ${active ? 'active' : ''}" title="${esc(meta.title)}" data-model-id="${esc(m.id)}" data-modality="${esc(modId)}">${esc(meta.label)}</button>`;
      }).join('');

      const hasReasoning = m.modalities.includes('reasoning');
      const activeTier: ReasoningEffort = m.reasoningEffort ?? 'auto';
      const reasoningHtml = hasReasoning
        ? `
          <div class="reasoning-bar" title="${esc(s.reasoningBarTitle)}">
            <span class="reasoning-label">${esc(s.reasoningLabel)}</span>
            <div class="segmented">
              ${REASONING_ORDER.map((tierId) => {
                const meta = s.tiers[tierId];
                return `<button type="button" class="seg-btn ${activeTier === tierId ? 'active' : ''}" title="${esc(meta.title)}" data-reasoning-model="${esc(m.id)}" data-reasoning-tier="${esc(tierId)}">${esc(meta.label)}</button>`;
              }).join('')}
            </div>
          </div>
        `
        : '';

      return `
        <div class="model-row ${rowClass}">
          <div class="model-row-top">
            <div class="model-title-wrap">
              <label class="switch" title="${esc(s.toggleModelTitle)}">
                <input type="checkbox" data-toggle-model="${esc(m.id)}" ${m.enabled ? 'checked' : ''} />
                <span class="slider"></span>
              </label>
              <div>
                <div class="model-id-text">${esc(m.id)}</div>
                ${
                  m.label && m.label !== m.id
                    ? `<div class="model-label-sub">${esc(m.label)}</div>`
                    : ''
                }
              </div>
            </div>
            <button type="button" class="btn-icon" data-delete-model="${esc(m.id)}" title="${esc(s.removeModelTitle)}">×</button>
          </div>
          <div class="model-controls-row">
            <div class="modality-row">${modChips}</div>
            ${reasoningHtml}
          </div>
        </div>
      `;
    })
    .join('');
}

function updateModelListOnly(currentProvider: AppProviderView): void {
  const listEl = document.getElementById('model-list-scroll');
  if (!listEl) {
    renderModelsSection();
    return;
  }
  const s = t();
  const prevScrollTop = listEl.scrollTop;
  const filteredModels = getSortedFilteredModels(currentProvider);
  listEl.innerHTML = renderModelRowsHtml(filteredModels);
  bindModelRowEvents(currentProvider);
  listEl.scrollTop = prevScrollTop;

  const allTab = document.getElementById('tab-all-models');
  const enTab = document.getElementById('tab-enabled-models');
  const hintEl = document.getElementById('models-hint-text');
  const enabledCount = currentProvider.models.filter((m) => m.enabled).length;
  if (allTab) allTab.textContent = s.tabAll(currentProvider.models.length);
  if (enTab) enTab.textContent = s.tabEnabled(enabledCount);
  if (hintEl) hintEl.textContent = s.modelsHint(enabledCount, currentProvider.models.length);
}

function bindModelsSectionEvents(currentProvider: AppProviderView): void {
  document.getElementById('btn-toggle-manual')?.addEventListener('click', () => {
    showManualAdd = !showManualAdd;
    renderModelsSection();
    if (showManualAdd) {
      document.getElementById('manual-model-id')?.focus();
    }
  });

  const searchInput = document.getElementById('model-search') as HTMLInputElement | null;
  searchInput?.addEventListener('input', () => {
    searchQuery = searchInput.value;
    updateModelListOnly(currentProvider);
  });

  document.getElementById('tab-all-models')?.addEventListener('click', () => {
    if (!onlyEnabledModels) return;
    onlyEnabledModels = false;
    renderModelsSection();
  });

  document.getElementById('tab-enabled-models')?.addEventListener('click', () => {
    if (onlyEnabledModels) return;
    onlyEnabledModels = true;
    renderModelsSection();
  });

  const submitManualModel = async () => {
    const idEl = document.getElementById('manual-model-id') as HTMLInputElement | null;
    const labelEl = document.getElementById('manual-model-label') as HTMLInputElement | null;
    const modelId = idEl?.value.trim() ?? '';
    if (!modelId) {
      showToast(t().toastEnterModelId, 'error');
      return;
    }
    try {
      const res = await callAppTool<{ providers: AppProviderView[] }>('app_upsert_model', {
        providerId: currentProvider.id,
        model: {
          id: modelId,
          label: labelEl?.value.trim() || modelId,
          enabled: true,
          modalities: ['text'],
          reasoningEffort: 'auto',
        },
      });
      providers = res.providers;
      showManualAdd = false;
      renderSummary();
      renderSidebar();
      renderModelsSection();
      showToast(t().toastModelAdded(modelId), 'success');
    } catch (err) {
      showToast(t().toastAddFail((err as Error).message), 'error');
    }
  };

  document.getElementById('btn-add-model')?.addEventListener('click', () => void submitManualModel());
  document.getElementById('manual-model-id')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void submitManualModel();
  });

  const batchToggle = async (enabled: boolean) => {
    const latest = providers.find((p) => p.id === currentProvider.id) ?? currentProvider;
    const ids = getSortedFilteredModels(latest).map((m) => m.id);
    if (ids.length === 0) return;
    try {
      const res = await callAppTool<{ providers: AppProviderView[] }>('app_batch_toggle_models', {
        providerId: currentProvider.id,
        modelIds: ids,
        enabled,
      });
      providers = res.providers;
      const refreshed = providers.find((p) => p.id === currentProvider.id);
      renderSummary();
      renderSidebar();
      if (refreshed) updateModelListOnly(refreshed);
      showToast(t().toastBatchUpdated(enabled, ids.length), 'success');
    } catch (err) {
      showToast(t().toastBatchFail((err as Error).message), 'error');
    }
  };

  document.getElementById('btn-enable-visible')?.addEventListener('click', () => void batchToggle(true));
  document.getElementById('btn-disable-visible')?.addEventListener('click', () => void batchToggle(false));

  bindModelRowEvents(currentProvider);
}

function bindModelRowEvents(currentProvider: AppProviderView): void {
  const listEl = document.getElementById('model-list-scroll');
  if (!listEl) return;

  const persistModel = async (updatedModel: ModelConfig, toastMsg?: string) => {
    const res = await callAppTool<{ providers: AppProviderView[] }>('app_upsert_model', {
      providerId: currentProvider.id,
      model: {
        id: updatedModel.id,
        label: updatedModel.label,
        enabled: updatedModel.enabled,
        modalities: updatedModel.modalities,
        reasoningEffort: updatedModel.reasoningEffort ?? 'auto',
        contextWindow: updatedModel.contextWindow ?? null,
        notes: updatedModel.notes ?? '',
      },
    });
    providers = res.providers;
    const refreshed = providers.find((p) => p.id === currentProvider.id);
    renderSummary();
    renderSidebar();
    if (refreshed) updateModelListOnly(refreshed);
    if (toastMsg) showToast(toastMsg, 'success');
  };

  listEl.querySelectorAll<HTMLInputElement>('[data-toggle-model]').forEach((checkbox) => {
    checkbox.addEventListener('change', async () => {
      const modelId = checkbox.dataset.toggleModel!;
      const latest = providers.find((p) => p.id === currentProvider.id) ?? currentProvider;
      const model = latest.models.find((m) => m.id === modelId);
      if (!model) return;
      try {
        await persistModel({ ...model, enabled: checkbox.checked });
      } catch (err) {
        checkbox.checked = !checkbox.checked;
        showToast(t().toastUpdateFail((err as Error).message), 'error');
      }
    });
  });

  listEl.querySelectorAll<HTMLButtonElement>('[data-modality]').forEach((chip) => {
    chip.addEventListener('click', async () => {
      const modelId = chip.dataset.modelId!;
      const mod = chip.dataset.modality as ModalityType;
      const latest = providers.find((p) => p.id === currentProvider.id) ?? currentProvider;
      const model = latest.models.find((m) => m.id === modelId);
      if (!model) return;

      const has = model.modalities.includes(mod);
      let nextMods = has ? model.modalities.filter((x) => x !== mod) : [...model.modalities, mod];
      if (nextMods.length === 0) nextMods = ['text'];

      try {
        await persistModel({ ...model, modalities: nextMods });
      } catch (err) {
        showToast(t().toastUpdateFail((err as Error).message), 'error');
      }
    });
  });

  listEl.querySelectorAll<HTMLButtonElement>('[data-reasoning-tier]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const modelId = btn.dataset.reasoningModel!;
      const tier = btn.dataset.reasoningTier as ReasoningEffort;
      const latest = providers.find((p) => p.id === currentProvider.id) ?? currentProvider;
      const model = latest.models.find((m) => m.id === modelId);
      if (!model) return;
      if ((model.reasoningEffort ?? 'auto') === tier) return;

      const tierLabel = t().tiers[tier]?.label ?? tier;
      try {
        await persistModel(
          { ...model, reasoningEffort: tier },
          t().toastTierUpdated(model.id, tierLabel),
        );
      } catch (err) {
        showToast(t().toastTierFail((err as Error).message), 'error');
      }
    });
  });

  listEl.querySelectorAll<HTMLButtonElement>('[data-delete-model]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const modelId = btn.dataset.deleteModel!;
      try {
        const res = await callAppTool<{ providers: AppProviderView[] }>('app_delete_model', {
          providerId: currentProvider.id,
          modelId,
        });
        providers = res.providers;
        const refreshed = providers.find((p) => p.id === currentProvider.id);
        renderSummary();
        renderSidebar();
        if (refreshed) updateModelListOnly(refreshed);
        showToast(t().toastModelRemoved(modelId), 'success');
      } catch (err) {
        showToast(t().toastRemoveFail((err as Error).message), 'error');
      }
    });
  });
}

function formatTimestamp(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return d.toLocaleString(resolveLang() === 'en' ? 'en-US' : 'zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
}

function getActiveAgentUpdateCommand(): string {
  if (!updateState) return '';
  return resolveLang() === 'en'
    ? updateState.agentUpdateCommandEn
    : updateState.agentUpdateCommandZh;
}

async function copyTextWithFallback(text: string, textareaEl?: HTMLTextAreaElement | null): Promise<void> {
  const s = t();
  if (!text) return;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      showToast(s.updateCmdCopied, 'success');
      return;
    }
  } catch {
    // Fall back to execCommand below inside sandboxed iframe
  }

  let tempArea: HTMLTextAreaElement | null = null;
  const target = textareaEl ?? (() => {
    tempArea = document.createElement('textarea');
    tempArea.value = text;
    tempArea.setAttribute('readonly', 'true');
    tempArea.style.position = 'fixed';
    tempArea.style.opacity = '0';
    document.body.appendChild(tempArea);
    return tempArea;
  })();

  target.focus();
  target.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  if (tempArea) document.body.removeChild(tempArea);
  showToast(copied ? s.updateCmdCopied : s.updateCmdCopyManual, copied ? 'success' : 'info');
}

async function runUpdateCheck(force: boolean): Promise<void> {
  if (checkingUpdates) return;
  checkingUpdates = true;
  renderUpdateStrip();
  try {
    const res = await callAppTool<{
      checked: boolean;
      error?: string;
      update: AppUpdateView;
    }>('app_check_updates', { force });
    updateState = res.update;
    if (res.update.hasUpdate) {
      dismissedUpdateBannerVersion = null;
    }
    renderSummary();
    renderUpdateStrip();
    if (force) {
      if (res.error) {
        showToast(t().toastUpdateCheckFail(res.error), 'error');
      } else if (res.update.hasUpdate && res.update.latestVersion) {
        updatePanelOpen = true;
        renderUpdateStrip();
        showToast(t().toastUpdateFound(res.update.latestVersion), 'info');
      } else {
        showToast(t().toastUpdateUpToDate(res.update.currentVersion), 'success');
      }
    }
  } catch (err) {
    if (force) {
      showToast(t().toastUpdateCheckFail((err as Error).message), 'error');
    }
  } finally {
    checkingUpdates = false;
    renderSummary();
    renderUpdateStrip();
  }
}

function renderUpdateStrip(): void {
  const container = document.getElementById('update-strip');
  if (!container) return;
  if (!updateState) {
    container.innerHTML = '';
    return;
  }

  const s = t();
  const u = updateState;
  const agentCmd = getActiveAgentUpdateCommand();

  if (!updatePanelOpen) {
    if (!u.hasUpdate || !u.latestVersion || dismissedUpdateBannerVersion === u.latestVersion) {
      container.innerHTML = '';
      return;
    }

    container.innerHTML = `
      <div class="update-banner" role="region" aria-label="Update available">
        <div class="update-banner-left">
          <span class="update-dot-inline"></span>
          <span class="update-banner-title">${esc(s.updateBannerTitle(u.latestVersion, u.currentVersion))}</span>
          ${u.latestReleaseName ? `<span class="update-banner-sub">${esc(u.latestReleaseName)}</span>` : ''}
        </div>
        <div class="update-banner-actions">
          <button id="btn-banner-open-update" type="button" class="btn btn-secondary btn-sm">${esc(s.updateBannerView)}</button>
          <button id="btn-banner-copy-cmd" type="button" class="btn btn-primary btn-sm">${esc(s.updateCmdCopy)}</button>
          <button id="btn-banner-dismiss" type="button" class="btn btn-ghost btn-sm" title="${esc(s.closeBannerTitle)}">✕</button>
        </div>
      </div>
    `;

    container.querySelector('#btn-banner-open-update')?.addEventListener('click', () => {
      updatePanelOpen = true;
      renderUpdateStrip();
    });
    container.querySelector('#btn-banner-copy-cmd')?.addEventListener('click', () => {
      void copyTextWithFallback(agentCmd);
    });
    container.querySelector('#btn-banner-dismiss')?.addEventListener('click', () => {
      dismissedUpdateBannerVersion = u.latestVersion ?? null;
      renderUpdateStrip();
    });
    return;
  }

  let badgeClass = 'update-badge';
  let badgeHtml = esc(s.updateStatusUnchecked);
  if (u.hasUpdate && u.latestVersion) {
    badgeClass = 'update-badge available';
    badgeHtml = `<span class="update-dot-inline"></span>${esc(s.updateStatusAvailable(u.latestVersion))}`;
  } else if (u.lastError) {
    badgeClass = 'update-badge error';
    badgeHtml = esc(s.updateStatusError(u.lastError));
  } else if (u.lastCheckedAt) {
    badgeClass = 'update-badge latest';
    badgeHtml = esc(s.updateStatusLatest(u.currentVersion));
  }

  const lastCheckedText = u.lastCheckedAt
    ? s.updateLastChecked(formatTimestamp(u.lastCheckedAt))
    : s.updateNeverChecked;

  const hasNotes = Boolean(u.latestReleaseNotes || u.latestReleaseName);

  container.innerHTML = `
    <div class="update-panel${u.hasUpdate ? ' has-update' : ''}" role="region" aria-label="${esc(s.updatePanelTitle)}">
      <div class="update-panel-head">
        <div class="update-panel-title-wrap">
          <span class="update-panel-title">${esc(s.updatePanelTitle)}</span>
          <span class="${badgeClass}">${badgeHtml}</span>
          <span class="update-meta-line">${esc(lastCheckedText)}</span>
        </div>
        <button id="btn-close-update-panel" type="button" class="btn btn-ghost btn-sm" title="${esc(s.closeBannerTitle)}">✕</button>
      </div>

      <div class="update-controls">
        <div class="update-controls-left">
          <label class="update-toggle-label">
            <span class="switch">
              <input id="chk-auto-update" type="checkbox" ${u.autoCheck ? 'checked' : ''} />
              <span class="slider"></span>
            </span>
            <span>${esc(s.updateAutoLabel(u.checkIntervalHours))}</span>
          </label>
          <span class="update-meta-line">${esc(s.updatePrivacyHint)}</span>
        </div>
        <button id="btn-check-update-now" type="button" class="btn btn-secondary btn-sm" ${checkingUpdates ? 'disabled' : ''}>
          ${esc(checkingUpdates ? s.updateChecking : s.updateCheckNow)}
        </button>
      </div>

      ${
        hasNotes
          ? `
        <div class="update-notes-box">
          <div class="update-subhead">
            <span>${esc(s.updateNotesHeading(u.latestReleaseName))}</span>
            ${u.latestPublishedAt ? `<span class="update-meta-line">${esc(s.updatePublishedAt(formatTimestamp(u.latestPublishedAt)))}</span>` : ''}
          </div>
          ${u.latestReleaseNotes ? `<pre class="update-notes-body">${esc(u.latestReleaseNotes)}</pre>` : ''}
          ${u.latestReleaseUrl ? `<div class="update-url-hint">${esc(s.updateReleaseUrlLabel(u.latestReleaseUrl))}</div>` : ''}
        </div>
      `
          : ''
      }

      <div class="update-cmd-box">
        <div class="update-subhead">
          <span>${esc(s.updateCmdHeading)}</span>
          <button id="btn-copy-agent-update" type="button" class="btn btn-primary btn-sm">${esc(s.updateCmdCopy)}</button>
        </div>
        <textarea id="txt-agent-update-cmd" class="update-cmd-text" readonly>${esc(agentCmd)}</textarea>
      </div>
    </div>
  `;

  container.querySelector('#btn-close-update-panel')?.addEventListener('click', () => {
    updatePanelOpen = false;
    renderUpdateStrip();
  });

  container.querySelector('#btn-check-update-now')?.addEventListener('click', () => {
    void runUpdateCheck(true);
  });

  container.querySelector('#btn-copy-agent-update')?.addEventListener('click', () => {
    const area = container.querySelector<HTMLTextAreaElement>('#txt-agent-update-cmd');
    void copyTextWithFallback(agentCmd, area);
  });

  container.querySelector<HTMLInputElement>('#chk-auto-update')?.addEventListener('change', async (ev) => {
    const checkbox = ev.currentTarget as HTMLInputElement;
    const nextVal = checkbox.checked;
    try {
      const res = await callAppTool<{ update: AppUpdateView }>('app_set_update_settings', {
        autoCheck: nextVal,
      });
      updateState = res.update;
      renderSummary();
      renderUpdateStrip();
      showToast(
        nextVal ? t().toastUpdateAutoOn(res.update.checkIntervalHours) : t().toastUpdateAutoOff,
        'success',
      );
    } catch (err) {
      checkbox.checked = !nextVal;
      showToast(t().toastUpdateCheckFail((err as Error).message), 'error');
    }
  });
}

interface TaskActivity {
  model: string;
  status: string;
  elapsedMs: number;
  events: number;
  bytes: number;
  firstEventMs?: number;
  lastEventAgeMs?: number;
  outputChars: number;
  cachedTokens?: number;
  finishReason?: string;
}

let activity: { jobs: TaskActivity[]; time: Date } | 'loading' | 'failed' | undefined;

function renderJobs(): void {
  const s = t().jobs;
  document.getElementById('jobs-title')!.textContent = s.title;
  const button = document.getElementById('jobs-refresh') as HTMLButtonElement;
  button.textContent = t().refresh;
  button.disabled = activity === 'loading';
  const message = document.getElementById('jobs-message')!;
  const list = document.getElementById('jobs-list')!;
  list.replaceChildren();
  if (typeof activity !== 'object') {
    message.textContent = activity ? s[activity] : s.hint;
    return;
  }
  message.textContent = activity.jobs.length ? s.snapshot(activity.time.toLocaleTimeString()) : s.empty;
  for (const job of activity.jobs) {
    const row = document.createElement('div');
    const heading = document.createElement('strong');
    heading.textContent = `${job.model} · ${job.status}`;
    const metrics = [
      `${s.elapsed}: ${job.elapsedMs} ms`, `${s.events}: ${job.events}`, `${s.bytes}: ${job.bytes}`,
      job.firstEventMs != null && `${s.first}: ${job.firstEventMs} ms`,
      job.lastEventAgeMs != null && `${s.idle}: ${job.lastEventAgeMs} ms`,
      `${s.chars}: ${job.outputChars}`,
      job.cachedTokens != null && `${s.cached}: ${job.cachedTokens}`,
      job.finishReason && `${s.finish}: ${job.finishReason}`,
    ];
    row.append(heading, metrics.filter(Boolean).join(' · '));
    list.append(row);
  }
}

async function refreshJobs(): Promise<void> {
  if (activity === 'loading') return;
  activity = 'loading';
  renderJobs();
  try {
    const { jobs } = await callAppTool<{ jobs: TaskActivity[] }>('app_get_jobs', {});
    activity = Array.isArray(jobs) ? { jobs, time: new Date() } : 'failed';
  } catch {
    activity = 'failed';
  }
  renderJobs();
}

function renderAll(): void {
  renderJobs();
  renderSummary();
  renderUpdateStrip();
  renderSidebar();
  renderProviderSection();
  renderModelsSection();
}

async function boot(): Promise<void> {
  document.getElementById('btn-new-provider')?.addEventListener('click', () => {
    selectedId = 'NEW';
    isEditingConnection = true;
    showManualAdd = false;
    confirmDeleteId = null;
    draft = createEmptyDraft();
    renderAll();
  });

  document.getElementById('btn-update-panel')?.addEventListener('click', () => {
    updatePanelOpen = !updatePanelOpen;
    renderUpdateStrip();
  });

  document.getElementById('btn-refresh')?.addEventListener('click', () => {
    void refreshState(selectedId === 'NEW' ? undefined : selectedId ?? undefined);
  });

  const setMode = async (mode: DispatchMode) => {
    if (dispatchMode === mode) return;
    const prev = dispatchMode;
    dispatchMode = mode;
    renderSummary();
    try {
      await callAppTool<{ dispatchMode: DispatchMode }>('app_set_dispatch_mode', {
        dispatchMode: mode,
      });
      showToast(mode === 'auto' ? t().toastModeAuto : t().toastModeManual, 'success');
    } catch (err) {
      dispatchMode = prev;
      renderSummary();
      showToast(t().toastModeFail((err as Error).message), 'error');
    }
  };

  document.getElementById('btn-mode-auto')?.addEventListener('click', () => void setMode('auto'));
  document.getElementById('btn-mode-manual')?.addEventListener('click', () => void setMode('manual'));

  const setStream = async (nextStream: boolean) => {
    if (streamEnabled === nextStream) return;
    const prev = streamEnabled;
    streamEnabled = nextStream;
    renderSummary();
    try {
      const res = await callAppTool<{ stream: boolean; requestTimeoutSeconds: number }>(
        'app_set_call_settings',
        { stream: nextStream },
      );
      streamEnabled = res.stream;
      requestTimeoutSeconds = res.requestTimeoutSeconds;
      renderSummary();
      showToast(nextStream ? t().toastStreamOn : t().toastStreamOff, 'success');
    } catch (err) {
      streamEnabled = prev;
      renderSummary();
      showToast(t().toastCallSettingsFail((err as Error).message), 'error');
    }
  };

  document.getElementById('btn-stream-on')?.addEventListener('click', () => void setStream(true));
  document.getElementById('btn-stream-off')?.addEventListener('click', () => void setStream(false));

  const commitTimeoutInput = async () => {
    const input = document.getElementById('input-timeout-sec') as HTMLInputElement | null;
    if (!input) return;
    const parsed = Number(input.value);
    const clamped = Number.isFinite(parsed) ? Math.max(5, Math.min(3600, Math.round(parsed))) : 180;
    input.value = String(clamped);
    if (clamped === requestTimeoutSeconds) return;
    const prev = requestTimeoutSeconds;
    requestTimeoutSeconds = clamped;
    try {
      const res = await callAppTool<{ stream: boolean; requestTimeoutSeconds: number }>(
        'app_set_call_settings',
        { requestTimeoutSeconds: clamped },
      );
      streamEnabled = res.stream;
      requestTimeoutSeconds = res.requestTimeoutSeconds;
      input.value = String(res.requestTimeoutSeconds);
      showToast(t().toastTimeoutSaved(res.requestTimeoutSeconds), 'success');
    } catch (err) {
      requestTimeoutSeconds = prev;
      input.value = String(prev);
      showToast(t().toastCallSettingsFail((err as Error).message), 'error');
    }
  };

  const timeoutInputEl = document.getElementById('input-timeout-sec') as HTMLInputElement | null;
  timeoutInputEl?.addEventListener('change', () => void commitTimeoutInput());
  timeoutInputEl?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      timeoutInputEl.blur();
    }
  });

  document.getElementById('btn-lang-toggle')?.addEventListener('click', async () => {
    const nextLang: ResolvedLang = resolveLang() === 'en' ? 'zh' : 'en';
    const prev = languagePref;
    languagePref = nextLang;
    renderAll();
    try {
      await callAppTool<{ language: UiLanguage }>('app_set_language', { language: nextLang });
    } catch {
      languagePref = prev;
      renderAll();
    }
  });

  app.ontoolinput = ({ arguments: args }) => {
    const pid = (args as { providerId?: string } | undefined)?.providerId;
    if (pid) selectedId = pid;
  };

  app.ontoolresult = (result) => {
    const sc = result.structuredContent as { selectedProviderId?: string | null } | undefined;
    if (sc?.selectedProviderId) {
      selectedId = sc.selectedProviderId;
    }
    void refreshState(selectedId === 'NEW' ? undefined : selectedId ?? undefined);
  };

  app.onhostcontextchanged = (ctx) => {
    if (ctx.theme) applyDocumentTheme(ctx.theme);
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    if (ctx.locale && ctx.locale !== hostLocale) {
      hostLocale = ctx.locale;
      if (languagePref === 'auto') renderAll();
    }
  };

  await app.connect();
  if (app.getHostCapabilities()?.serverTools) {
    document.getElementById('jobs-panel')!.hidden = false;
    document.getElementById('jobs-refresh')!.addEventListener('click', refreshJobs);
    renderJobs();
  }
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx?.locale) hostLocale = ctx.locale;

  await refreshState();
  if (!autoCheckTriggeredThisBoot && updateState?.autoCheck) {
    autoCheckTriggeredThisBoot = true;
    void runUpdateCheck(false);
  }
}

void boot();
