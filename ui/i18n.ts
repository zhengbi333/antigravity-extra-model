import type { ModalityType, ReasoningEffort } from '../src/types.js';

export type ResolvedLang = 'zh' | 'en';

export interface UiStrings {
  appTitle: string;
  loadingConfig: string;
  dispatchLabel: string;
  modeAuto: string;
  modeAutoTitle: string;
  modeManual: string;
  modeManualTitle: string;
  streamLabel: string;
  streamOn: string;
  streamOnTitle: string;
  streamOff: string;
  streamOffTitle: string;
  timeoutLabel: string;
  timeoutUnit: string;
  timeoutTitle: string;
  toastStreamOn: string;
  toastStreamOff: string;
  toastTimeoutSaved: (sec: number) => string;
  toastCallSettingsFail: (msg: string) => string;
  jobs: {
    title: string; hint: string; empty: string; failed: string; loading: string;
    snapshot: (time: string) => string;
    elapsed: string; events: string; bytes: string; first: string; idle: string;
    chars: string; cached: string; finish: string;
  };
  refresh: string;
  refreshTitle: string;
  newProvider: string;
  providersHeading: string;
  noProvidersSide: string;
  noProvidersSideHint: string;
  noProvidersSummary: string;
  summaryCounts: (providers: number, models: number) => string;
  modelsCount: (enabled: number, total: number) => string;
  toggleProviderTitle: string;
  keySet: (masked: string) => string;
  keyMissing: string;
  unsavedChanges: string;
  testConn: string;
  testing: string;
  fetchModels: string;
  fetching: string;
  editConn: string;
  collapseConn: string;
  addProviderTitle: string;
  localOnlyHint: string;
  fieldName: string;
  fieldNamePlaceholder: string;
  fieldProtocol: string;
  protoOpenAI: string;
  protoAnthropic: string;
  protoGemini: string;
  fieldUrl: string;
  fieldKey: string;
  keyKeepPlaceholder: (masked: string) => string;
  keyInputPlaceholder: string;
  showKey: string;
  hideKey: string;
  advancedSummary: (hasKey: boolean) => string;
  fieldKeyEnv: string;
  fieldKeyEnvPlaceholder: string;
  fieldNotes: string;
  fieldNotesPlaceholder: string;
  clearSavedKey: string;
  sendStoreFalseLabel: string;
  loopbackStoreCacheTip: string;
  saveAndFetch: string;
  savingAndFetching: string;
  saveOnly: string;
  saveChanges: string;
  saving: string;
  cancel: string;
  deleteProvider: string;
  confirmDelete: string;
  deleting: string;
  localConfigPath: (path: string) => string;
  modelsCardTitle: string;
  modelsHint: (enabled: number, total: number) => string;
  manualAdd: string;
  collapseManualAdd: string;
  enableAll: string;
  disableAll: string;
  searchPlaceholder: string;
  tabAll: (n: number) => string;
  tabEnabled: (n: number) => string;
  manualIdPlaceholder: string;
  manualLabelPlaceholder: string;
  addAndEnable: string;
  emptyModels: string;
  toggleModelTitle: string;
  removeModelTitle: string;
  reasoningLabel: string;
  reasoningBarTitle: string;
  closeBannerTitle: string;
  toastLoadFail: (msg: string) => string;
  toastProviderEnabled: string;
  toastProviderDisabled: string;
  toastToggleFail: (msg: string) => string;
  toastFillNameUrl: string;
  toastSavedAndFetched: (total: number, added: number, ms: number) => string;
  toastSavedFetchFail: (msg: string) => string;
  toastSaved: string;
  toastSaveFail: (msg: string) => string;
  toastTestOk: (ms: number, count: number) => string;
  toastTestFail: (msg: string) => string;
  toastFetchOk: (total: number, added: number, ms: number) => string;
  toastDeleted: (name: string) => string;
  toastDeleteFail: (msg: string) => string;
  toastEnterModelId: string;
  toastModelAdded: (id: string) => string;
  toastAddFail: (msg: string) => string;
  toastBatchUpdated: (enabled: boolean, count: number) => string;
  toastBatchFail: (msg: string) => string;
  toastUpdateFail: (msg: string) => string;
  toastTierUpdated: (id: string, tierLabel: string) => string;
  toastTierFail: (msg: string) => string;
  toastModelRemoved: (id: string) => string;
  toastRemoveFail: (msg: string) => string;
  toastModeAuto: string;
  toastModeManual: string;
  toastModeFail: (msg: string) => string;
  claudeOpenaiCacheTip: string;
  updateBtnTitle: (ver: string, hasUpdate: boolean) => string;
  updateBannerTitle: (latest: string, current: string) => string;
  updateBannerView: string;
  updatePanelTitle: string;
  updateStatusLatest: (ver: string) => string;
  updateStatusAvailable: (latest: string) => string;
  updateStatusUnchecked: string;
  updateStatusError: (msg: string) => string;
  updateAutoLabel: (hours: number) => string;
  updateCheckNow: string;
  updateChecking: string;
  updateLastChecked: (when: string) => string;
  updateNeverChecked: string;
  updatePrivacyHint: string;
  updateNotesHeading: (title?: string) => string;
  updatePublishedAt: (when: string) => string;
  updateCmdHeading: string;
  updateCmdCopy: string;
  updateCmdCopied: string;
  updateCmdCopyManual: string;
  updateReleaseUrlLabel: (url: string) => string;
  toastUpdateFound: (latest: string) => string;
  toastUpdateUpToDate: (current: string) => string;
  toastUpdateCheckFail: (msg: string) => string;
  toastUpdateAutoOn: (hours: number) => string;
  toastUpdateAutoOff: string;
  defaultProviderName: string;
  presets: Record<string, string>;
  modalities: Record<ModalityType, { label: string; title: string }>;
  tiers: Record<ReasoningEffort, { label: string; title: string }>;
}

const ZH: UiStrings = {
  appTitle: '额外模型',
  loadingConfig: '正在加载配置...',
  dispatchLabel: '调度',
  modeAuto: '智能协同',
  modeAutoTitle: '大型任务与 /swarm 主动派发子代理，auto 档位按难度自适应',
  modeManual: '仅手动',
  modeManualTitle: '仅当你明确点名时才调用第三方 API',
  streamLabel: '响应',
  streamOn: '流式',
  streamOnTitle: '默认开启：SSE 流式向第三方拉取响应并内部无损拼接，防止长推理/大输出超时断连',
  streamOff: '非流式',
  streamOffTitle: '关闭流式：以单次完整 JSON 等待响应（适合不支持 SSE 的特殊代理）',
  timeoutLabel: '超时',
  timeoutUnit: '秒',
  timeoutTitle: '单次调用第三方模型的最大超时等待时间（5–3600 秒）',
  toastStreamOn: '已切至「流式响应」（默认）：防止长文本与深度推理断连超时',
  toastStreamOff: '已切至「非流式（同步）响应」',
  toastTimeoutSaved: (sec) => `最大超时等待时间已设为 ${sec} 秒`,
  toastCallSettingsFail: (m) => `保存响应/超时配置失败：${m}`,
  jobs: {
    title: '任务活动', hint: '点击刷新查看任务快照，不会自动更新。', empty: '暂无任务',
    failed: '无法读取任务，请重试。', loading: '读取中…', snapshot: (time) => `快照时间：${time}`,
    elapsed: '耗时', events: '事件数', bytes: '字节数', first: '首个事件耗时', idle: '距上次事件',
    chars: '输出字符数', cached: '缓存命中 token 数', finish: '结束原因',
  },
  refresh: '刷新',
  refreshTitle: '重新加载本地配置',
  newProvider: '+ 新增渠道',
  providersHeading: '模型渠道',
  noProvidersSide: '暂无渠道',
  noProvidersSideHint: '在右侧填写 URL 与 Key',
  noProvidersSummary: '未配置渠道',
  summaryCounts: (p, m) => `${p} 个渠道 · ${m} 个模型已启用`,
  modelsCount: (en, total) => `${en}/${total} 模型`,
  toggleProviderTitle: '启停该渠道',
  keySet: (masked) => `Key ${masked}`,
  keyMissing: '未配置 Key',
  unsavedChanges: '● 有未保存修改',
  testConn: '测试连接',
  testing: '测试中...',
  fetchModels: '拉取模型',
  fetching: '拉取中...',
  editConn: '编辑连接',
  collapseConn: '收起配置',
  addProviderTitle: '新增第三方模型渠道',
  localOnlyHint: '密钥仅存本地，永远不发给 Gemini',
  fieldName: '渠道名称',
  fieldNamePlaceholder: '例如：我的中转站 / DeepSeek',
  fieldProtocol: '接口协议',
  protoOpenAI: 'OpenAI 兼容 (/v1/chat/completions)',
  protoAnthropic: 'Anthropic 原生 (/v1/messages)',
  protoGemini: 'Gemini 原生 (/v1beta/models)',
  fieldUrl: 'Base URL',
  fieldKey: 'API Key',
  keyKeepPlaceholder: (masked) => `已保存 (${masked})，留空保持不变`,
  keyInputPlaceholder: '输入 API Key',
  showKey: '显示',
  hideKey: '隐藏',
  advancedSummary: (hasKey) => `高级选项（环境变量 Key / 备注${hasKey ? ' / 清空密钥' : ''}）`,
  fieldKeyEnv: '环境变量名（可选）',
  fieldKeyEnvPlaceholder: '如 DEEPSEEK_API_KEY',
  fieldNotes: '备注（可选）',
  fieldNotesPlaceholder: '用途或额度说明',
  clearSavedKey: '保存时清空当前已保存的 API Key',
  sendStoreFalseLabel:
    '显式发送 store: false（提升 Codex / Cockpit Tools 本地反代提示词缓存命中，不兼容时自动回退）',
  loopbackStoreCacheTip:
    '提示：检测到本机回环 OpenAI 代理。若此渠道为 Cockpit Tools / Codex 反代且提示词缓存命中为 0，请点击「编辑连接 -> 高级选项」勾选「显式发送 store: false」（对 Ollama 与其他远程中转完全零影响）。',
  saveAndFetch: '保存并拉取模型',
  savingAndFetching: '保存并拉取中...',
  saveOnly: '仅保存',
  saveChanges: '保存更改',
  saving: '保存中...',
  cancel: '取消',
  deleteProvider: '删除渠道',
  confirmDelete: '确认删除渠道',
  deleting: '删除中...',
  localConfigPath: (p) => `本地配置：${p}`,
  modelsCardTitle: '可用模型与能力设置',
  modelsHint: (en, total) =>
    `已启用 ${en} / 共 ${total} 个（已启用模型自动置顶，点亮「推理」可配置思考档位）`,
  manualAdd: '+ 手动添加',
  collapseManualAdd: '收起添加',
  enableAll: '全启用',
  disableAll: '全停用',
  searchPlaceholder: '搜索模型 ID、名称、模态或档位...',
  tabAll: (n) => `全部 (${n})`,
  tabEnabled: (n) => `已启用 (${n})`,
  manualIdPlaceholder: '模型 ID（如 gpt-4o / claude-sonnet-4-5 / deepseek-reasoner）',
  manualLabelPlaceholder: '显示备注（可选）',
  addAndEnable: '添加并启用',
  emptyModels: '暂无匹配模型。可以点击上方「拉取模型」自动同步，或点击「+ 手动添加」。',
  toggleModelTitle: '启停此模型（启用后 Gemini 才可见并调度）',
  removeModelTitle: '移除此模型',
  reasoningLabel: '推理档位',
  reasoningBarTitle: '为该模型设置默认推理档位（调用时自动生效）',
  closeBannerTitle: '关闭提示',
  toastLoadFail: (m) => `加载配置失败：${m}`,
  toastProviderEnabled: '已启用渠道',
  toastProviderDisabled: '已停用渠道',
  toastToggleFail: (m) => `切换失败：${m}`,
  toastFillNameUrl: '请填写渠道名称和 Base URL',
  toastSavedAndFetched: (total, added, ms) =>
    `渠道已保存，已自动拉取 ${total} 个模型（新增 ${added} 个，耗时 ${ms}ms）。请在下方开启需要调用的模型。`,
  toastSavedFetchFail: (m) => `渠道已保存，但自动拉取模型失败：${m}（可手动添加模型或检查 URL/Key）`,
  toastSaved: '渠道配置已保存到本地',
  toastSaveFail: (m) => `保存失败：${m}`,
  toastTestOk: (ms, count) => `连接成功 (${ms}ms)，远端返回 ${count} 个模型`,
  toastTestFail: (m) => `连接测试失败：${m}`,
  toastFetchOk: (total, added, ms) => `拉取成功：远端共 ${total} 个模型（新增 ${added} 个，耗时 ${ms}ms）`,
  toastDeleted: (name) => `已删除渠道「${name}」`,
  toastDeleteFail: (m) => `删除失败：${m}`,
  toastEnterModelId: '请输入模型 ID',
  toastModelAdded: (id) => `已添加并启用 ${id}`,
  toastAddFail: (m) => `添加失败：${m}`,
  toastBatchUpdated: (en, count) => `已${en ? '启用' : '停用'} ${count} 个模型`,
  toastBatchFail: (m) => `批量操作失败：${m}`,
  toastUpdateFail: (m) => `更新失败：${m}`,
  toastTierUpdated: (id, label) => `${id} 推理档位已设为「${label}」`,
  toastTierFail: (m) => `更新推理档位失败：${m}`,
  toastModelRemoved: (id) => `已移除模型 ${id}`,
  toastRemoveFail: (m) => `移除失败：${m}`,
  toastModeAuto: '已切至「智能协同」：大型任务与 /swarm 将自动协同已启用模型并自适应思考强度',
  toastModeManual: '已切至「仅手动」：仅在你明确指定时才调用第三方 API',
  toastModeFail: (m) => `切换调度策略失败：${m}`,
  claudeOpenaiCacheTip:
    '提示：若你的中转站支持 Anthropic 原生接口 (/v1/messages)，将 Claude 渠道的「协议」从 OpenAI 切换为 Anthropic 原生可启用粘性会话与 99%+ Prompt Cache 命中。',
  updateBtnTitle: (ver, hasUpdate) =>
    hasUpdate ? `发现新版本（当前 v${ver}），点击查看更新内容与命令` : `当前版本 v${ver}，点击检查更新`,
  updateBannerTitle: (latest, current) => `发现新版本 v${latest}（当前 v${current}）`,
  updateBannerView: '查看更新内容',
  updatePanelTitle: '插件更新检查',
  updateStatusLatest: (ver) => `已是最新 v${ver}`,
  updateStatusAvailable: (latest) => `有新版本 v${latest}`,
  updateStatusUnchecked: '尚未检查',
  updateStatusError: (m) => `检查失败：${m}`,
  updateAutoLabel: (h) => `每 ${h} 小时自动检查新 Release`,
  updateCheckNow: '一键自检',
  updateChecking: '检查中...',
  updateLastChecked: (w) => `上次检查：${w}`,
  updateNeverChecked: '尚未检查过',
  updatePrivacyHint: '仅纯只读查询 GitHub 公开 Release 版本，绝不上传任何本地配置或密钥',
  updateNotesHeading: (title) => (title ? `更新内容 · ${title}` : '本次更新内容'),
  updatePublishedAt: (w) => `发布时间：${w}`,
  updateCmdHeading: '复制下方指令发给 Antigravity Agent 即可自动更新（保留你的配置与密钥）',
  updateCmdCopy: '一键复制给 Agent',
  updateCmdCopied: '已复制更新指令，直接粘贴发给 Antigravity Agent 即可升级',
  updateCmdCopyManual: '已选中指令文本，请按 Ctrl+C 复制后发给 Agent',
  updateReleaseUrlLabel: (url) => `Release 页面：${url}`,
  toastUpdateFound: (latest) => `发现新 Release v${latest}！可展开查看更新内容并复制升级指令给 Agent`,
  toastUpdateUpToDate: (current) => `当前已是最新版本 v${current}`,
  toastUpdateCheckFail: (m) => `检查更新失败：${m}`,
  toastUpdateAutoOn: (h) => `已开启每 ${h} 小时自动检查更新`,
  toastUpdateAutoOff: '已关闭自动检查更新（仍可随时点「一键自检」手动检查）',
  defaultProviderName: '我的中转站',
  presets: {
    relay: 'OpenAI 中转站',
    deepseek: 'DeepSeek',
    openrouter: 'OpenRouter',
    openai: 'OpenAI',
    anthropic: 'Anthropic',
    gemini: 'Gemini 原生',
    ollama: 'Ollama',
  },
  modalities: {
    text: { label: '文本', title: '文本对话与代码生成' },
    vision: { label: '视觉', title: '支持识图（可向模型传入本地图片）' },
    audio: { label: '音频', title: '支持音频识别（可向模型传入本地音频文件）' },
    reasoning: { label: '推理', title: '支持深度思考 / 可配置推理档位' },
    tools: { label: '工具', title: '支持 Function Calling 能力标注' },
    long_context: { label: '长文本', title: '128K+ 长上下文' },
    image_gen: { label: '生图', title: '图像生成能力标注' },
  },
  tiers: {
    auto: { label: '智能/默认', title: '智能协同模式下按任务复杂度自动选档；仅手动模式下跟随上游默认' },
    none: { label: '关', title: '锁定关闭深度思考（极速模式）' },
    low: { label: '低', title: '锁定轻度推理（较低思考预算）' },
    medium: { label: '中', title: '锁定均衡推理' },
    high: { label: '高', title: '锁定深度推理' },
    xhigh: { label: '超高', title: '锁定最高思考档位 / 最大预算' },
  },
};

const EN: UiStrings = {
  appTitle: 'Extra Model',
  loadingConfig: 'Loading configuration...',
  dispatchLabel: 'Dispatch',
  modeAuto: 'Auto',
  modeAutoTitle: 'Auto-collaborate on complex tasks & /swarm; adaptive reasoning effort on auto tier',
  modeManual: 'Manual',
  modeManualTitle: 'Invoke third-party models only when explicitly requested',
  streamLabel: 'Mode',
  streamOn: 'Stream',
  streamOnTitle: 'Default: upstream SSE streaming assembled internally to avoid 504/idle timeouts on long reasoning',
  streamOff: 'Sync',
  streamOffTitle: 'Non-streaming single JSON response (useful for strict proxies without SSE support)',
  timeoutLabel: 'Timeout',
  timeoutUnit: 's',
  timeoutTitle: 'Maximum wait timeout per third-party model request (5–3600 seconds)',
  toastStreamOn: 'Switched to Stream (default): upstream SSE avoids long-response timeouts',
  toastStreamOff: 'Switched to Sync (non-streaming) mode',
  toastTimeoutSaved: (sec) => `Max request timeout set to ${sec}s`,
  toastCallSettingsFail: (m) => `Failed to save transport/timeout setting: ${m}`,
  jobs: {
    title: 'Task activity', hint: 'Refresh to view a snapshot. No automatic updates.', empty: 'No tasks',
    failed: 'Could not load tasks. Try again.', loading: 'Loading…', snapshot: (time) => `Snapshot: ${time}`,
    elapsed: 'Elapsed', events: 'Events', bytes: 'Bytes', first: 'First event', idle: 'Since last event',
    chars: 'Output chars', cached: 'Cached tokens', finish: 'Finish reason',
  },
  refresh: 'Refresh',
  refreshTitle: 'Reload local configuration',
  newProvider: '+ Add Provider',
  providersHeading: 'Providers',
  noProvidersSide: 'No providers yet',
  noProvidersSideHint: 'Add a Base URL & API key on the right',
  noProvidersSummary: 'No providers configured',
  summaryCounts: (p, m) => `${p} provider${p === 1 ? '' : 's'} · ${m} model${m === 1 ? '' : 's'} enabled`,
  modelsCount: (en, total) => `${en}/${total} models`,
  toggleProviderTitle: 'Enable or disable this provider',
  keySet: (masked) => `Key ${masked}`,
  keyMissing: 'No Key',
  unsavedChanges: '● Unsaved changes',
  testConn: 'Test',
  testing: 'Testing...',
  fetchModels: 'Fetch Models',
  fetching: 'Fetching...',
  editConn: 'Edit',
  collapseConn: 'Collapse',
  addProviderTitle: 'Add Third-Party Provider',
  localOnlyHint: 'Keys stay local and are never exposed to Gemini',
  fieldName: 'Provider Name',
  fieldNamePlaceholder: 'e.g. My Relay / DeepSeek / OpenRouter',
  fieldProtocol: 'Protocol',
  protoOpenAI: 'OpenAI Compatible (/v1/chat/completions)',
  protoAnthropic: 'Anthropic Native (/v1/messages)',
  protoGemini: 'Gemini Native (/v1beta/models)',
  fieldUrl: 'Base URL',
  fieldKey: 'API Key',
  keyKeepPlaceholder: (masked) => `Saved (${masked}) — leave blank to keep`,
  keyInputPlaceholder: 'Enter API Key',
  showKey: 'Show',
  hideKey: 'Hide',
  advancedSummary: (hasKey) => `Advanced (Env Var Key / Notes${hasKey ? ' / Clear Key' : ''})`,
  fieldKeyEnv: 'Environment Variable Name (optional)',
  fieldKeyEnvPlaceholder: 'e.g. DEEPSEEK_API_KEY',
  fieldNotes: 'Notes (optional)',
  fieldNotesPlaceholder: 'Purpose or quota notes',
  clearSavedKey: 'Clear saved API key on save',
  sendStoreFalseLabel:
    'Send store: false (improves Codex / Cockpit Tools local proxy prompt caching; auto-fallbacks if unsupported)',
  loopbackStoreCacheTip:
    'Tip: Loopback OpenAI proxy detected. If this is a Cockpit Tools / Codex relay showing 0% cached tokens, open Edit -> Advanced and enable "Send store: false" (remote relays and Ollama remain untouched).',
  saveAndFetch: 'Save & Fetch Models',
  savingAndFetching: 'Saving & Fetching...',
  saveOnly: 'Save Only',
  saveChanges: 'Save Changes',
  saving: 'Saving...',
  cancel: 'Cancel',
  deleteProvider: 'Delete Provider',
  confirmDelete: 'Confirm Delete',
  deleting: 'Deleting...',
  localConfigPath: (p) => `Local config: ${p}`,
  modelsCardTitle: 'Models & Capabilities',
  modelsHint: (en, total) =>
    `${en} enabled / ${total} total (enabled models pinned to top; enable Reasoning to set thinking tier)`,
  manualAdd: '+ Add Model',
  collapseManualAdd: 'Hide Form',
  enableAll: 'Enable All',
  disableAll: 'Disable All',
  searchPlaceholder: 'Search model ID, label, modality, or tier...',
  tabAll: (n) => `All (${n})`,
  tabEnabled: (n) => `Enabled (${n})`,
  manualIdPlaceholder: 'Model ID (e.g. gpt-4o / claude-sonnet-4-5 / deepseek-reasoner)',
  manualLabelPlaceholder: 'Display label (optional)',
  addAndEnable: 'Add & Enable',
  emptyModels: 'No matching models. Click "Fetch Models" above or "+ Add Model" manually.',
  toggleModelTitle: 'Toggle availability for Gemini',
  removeModelTitle: 'Remove this model',
  reasoningLabel: 'Reasoning',
  reasoningBarTitle: 'Default reasoning tier for this model',
  closeBannerTitle: 'Dismiss',
  toastLoadFail: (m) => `Failed to load config: ${m}`,
  toastProviderEnabled: 'Provider enabled',
  toastProviderDisabled: 'Provider disabled',
  toastToggleFail: (m) => `Toggle failed: ${m}`,
  toastFillNameUrl: 'Please enter a Provider Name and Base URL',
  toastSavedAndFetched: (total, added, ms) =>
    `Saved and fetched ${total} models (${added} new, ${ms}ms). Toggle models below to expose them to Gemini.`,
  toastSavedFetchFail: (m) => `Saved provider, but fetching models failed: ${m}`,
  toastSaved: 'Provider saved locally',
  toastSaveFail: (m) => `Save failed: ${m}`,
  toastTestOk: (ms, count) => `Connected (${ms}ms) — ${count} remote models available`,
  toastTestFail: (m) => `Connection test failed: ${m}`,
  toastFetchOk: (total, added, ms) => `Fetched ${total} models (${added} new, ${ms}ms)`,
  toastDeleted: (name) => `Deleted provider "${name}"`,
  toastDeleteFail: (m) => `Delete failed: ${m}`,
  toastEnterModelId: 'Please enter a model ID',
  toastModelAdded: (id) => `Added and enabled ${id}`,
  toastAddFail: (m) => `Add failed: ${m}`,
  toastBatchUpdated: (en, count) => `${en ? 'Enabled' : 'Disabled'} ${count} model${count === 1 ? '' : 's'}`,
  toastBatchFail: (m) => `Batch update failed: ${m}`,
  toastUpdateFail: (m) => `Update failed: ${m}`,
  toastTierUpdated: (id, label) => `${id} reasoning tier set to "${label}"`,
  toastTierFail: (m) => `Failed to update reasoning tier: ${m}`,
  toastModelRemoved: (id) => `Removed model ${id}`,
  toastRemoveFail: (m) => `Remove failed: ${m}`,
  toastModeAuto: 'Switched to Auto: complex tasks & /swarm may dispatch enabled models with adaptive effort',
  toastModeManual: 'Switched to Manual: third-party APIs are called only when explicitly requested',
  toastModeFail: (m) => `Failed to switch dispatch mode: ${m}`,
  claudeOpenaiCacheTip:
    'Tip: If your relay supports native Anthropic (/v1/messages), switching this Claude provider Protocol from OpenAI to Anthropic enables sticky-session prompt caching.',
  updateBtnTitle: (ver, hasUpdate) =>
    hasUpdate
      ? `New release available (current v${ver}) — click to view release notes & update command`
      : `Current version v${ver} — click to check for updates`,
  updateBannerTitle: (latest, current) => `New release v${latest} available (current v${current})`,
  updateBannerView: 'Release Notes & Command',
  updatePanelTitle: 'Plugin Update Check',
  updateStatusLatest: (ver) => `Up to date (v${ver})`,
  updateStatusAvailable: (latest) => `Update v${latest} available`,
  updateStatusUnchecked: 'Not checked yet',
  updateStatusError: (m) => `Check failed: ${m}`,
  updateAutoLabel: (h) => `Auto-check new releases every ${h}h`,
  updateCheckNow: 'Check Now',
  updateChecking: 'Checking...',
  updateLastChecked: (w) => `Last checked: ${w}`,
  updateNeverChecked: 'Never checked yet',
  updatePrivacyHint: 'Read-only GitHub public Release lookup — zero local config or API keys uploaded',
  updateNotesHeading: (title) => (title ? `Release Notes · ${title}` : 'Release Notes'),
  updatePublishedAt: (w) => `Published: ${w}`,
  updateCmdHeading: 'Copy this prompt and send it to Antigravity Agent to upgrade safely (preserves your keys)',
  updateCmdCopy: 'Copy for Agent',
  updateCmdCopied: 'Update prompt copied — paste it into Antigravity chat to upgrade',
  updateCmdCopyManual: 'Prompt selected — press Ctrl+C / Cmd+C to copy for Agent',
  updateReleaseUrlLabel: (url) => `Release page: ${url}`,
  toastUpdateFound: (latest) => `New release v${latest} found! Open the update panel to view notes & copy the Agent prompt`,
  toastUpdateUpToDate: (current) => `You are already on the latest version (v${current})`,
  toastUpdateCheckFail: (m) => `Update check failed: ${m}`,
  toastUpdateAutoOn: (h) => `Enabled automatic update check every ${h}h`,
  toastUpdateAutoOff: 'Disabled automatic update checks (you can still click "Check Now" anytime)',
  defaultProviderName: 'My OpenAI Relay',
  presets: {
    relay: 'OpenAI Relay',
    deepseek: 'DeepSeek',
    openrouter: 'OpenRouter',
    openai: 'OpenAI',
    anthropic: 'Anthropic',
    gemini: 'Gemini Native',
    ollama: 'Ollama',
  },
  modalities: {
    text: { label: 'Text', title: 'Text generation & coding' },
    vision: { label: 'Vision', title: 'Image / multimodal input' },
    audio: { label: 'Audio', title: 'Audio recognition input (pass local audio files)' },
    reasoning: { label: 'Reasoning', title: 'Extended thinking / configurable effort tiers' },
    tools: { label: 'Tools', title: 'Function calling capability tag' },
    long_context: { label: 'Long Ctx', title: '128K+ context window' },
    image_gen: { label: 'Image Gen', title: 'Image generation capability tag' },
  },
  tiers: {
    auto: { label: 'Auto', title: 'Adaptive by task complexity in Auto mode; upstream default in Manual mode' },
    none: { label: 'Off', title: 'Lock thinking off (fastest)' },
    low: { label: 'Low', title: 'Lock low reasoning effort' },
    medium: { label: 'Med', title: 'Lock medium reasoning effort' },
    high: { label: 'High', title: 'Lock high reasoning effort' },
    xhigh: { label: 'Max', title: 'Lock maximum reasoning effort (xhigh)' },
  },
};

export function getStrings(lang: ResolvedLang): UiStrings {
  return lang === 'en' ? EN : ZH;
}
