import type { AppUpdateView, UpdateCheckState } from './types.js';

export const PLUGIN_VERSION = '0.7.0';
export const DEFAULT_UPDATE_INTERVAL_HOURS = 12;
export const GITHUB_REPO_SLUG = 'zhengbi333/antigravity-extra-model';
export const DEFAULT_RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_REPO_SLUG}/releases/latest`;
export const DEFAULT_RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO_SLUG}/releases/latest`;

const UPDATE_FETCH_TIMEOUT_MS = 8_000;

export function createDefaultUpdateState(): UpdateCheckState {
  return {
    autoCheck: true,
    checkIntervalHours: DEFAULT_UPDATE_INTERVAL_HOURS,
  };
}

export function normalizeVersion(raw?: string): string {
  return (raw ?? '').trim().replace(/^v/i, '');
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string;
}

function parseSemver(raw?: string): ParsedSemver | null {
  const clean = normalizeVersion(raw);
  const match = clean.match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/);
  if (!match) return null;
  return {
    major: Number.parseInt(match[1], 10),
    minor: Number.parseInt(match[2], 10),
    patch: Number.parseInt(match[3], 10),
    prerelease: match[4] ?? '',
  };
}

/**
 * Returns true strictly when `candidate` is a newer semantic version than `current`.
 */
export function isNewerVersion(candidate?: string, current = PLUGIN_VERSION): boolean {
  const a = parseSemver(candidate);
  const b = parseSemver(current);
  if (!a || !b) return false;
  if (a.major !== b.major) return a.major > b.major;
  if (a.minor !== b.minor) return a.minor > b.minor;
  if (a.patch !== b.patch) return a.patch > b.patch;
  // Release beats pre-release of the same major.minor.patch
  if (!a.prerelease && b.prerelease) return true;
  if (a.prerelease && !b.prerelease) return false;
  return a.prerelease > b.prerelease;
}

/**
 * Returns true if automatic update checking is enabled and the interval (default 12h) has elapsed.
 */
export function isUpdateCheckDue(state: UpdateCheckState, nowMs = Date.now()): boolean {
  if (!state.autoCheck) return false;
  if (!state.lastCheckedAt) return true;
  const lastMs = Date.parse(state.lastCheckedAt);
  if (!Number.isFinite(lastMs)) return true;
  const intervalHours =
    Number.isFinite(state.checkIntervalHours) && state.checkIntervalHours > 0
      ? state.checkIntervalHours
      : DEFAULT_UPDATE_INTERVAL_HOURS;
  return nowMs - lastMs >= intervalHours * 3600 * 1000;
}

export function buildAgentUpdateCommands(latestVersion?: string): {
  zh: string;
  en: string;
} {
  const cleanTarget = normalizeVersion(latestVersion);
  const tagLabel = cleanTarget ? `v${cleanTarget}` : '最新版本';
  const tagLabelEn = cleanTarget ? `v${cleanTarget}` : 'the latest release';
  const releaseUrl = cleanTarget
    ? `https://github.com/${GITHUB_REPO_SLUG}/releases/tag/v${cleanTarget}`
    : DEFAULT_RELEASES_PAGE_URL;

  const zh = [
    `请帮我将本地 Antigravity 插件 extra-model 更新到 ${tagLabel}（来自 ${releaseUrl}）：`,
    `1. 优先下载该 Release 的预构建压缩包（extra-model-v*.zip），将其中的 extra-model 文件夹覆盖更新到 ~/.gemini/config/plugins/extra-model/（注意：不要删除或修改 ~/.gemini/config/extra-model-data/providers.json，保留我现有的渠道和密钥配置）。`,
    `2. 如果无法直接下载压缩包，则克隆 https://github.com/${GITHUB_REPO_SLUG}.git 到临时目录，执行 npm install && npm run build && npm run install-plugin 完成更新。`,
    `3. 更新完成后调用 RefreshMcpServers 与 GetAllPlugins，确认 extra-model 已升级到 ${tagLabel} 且 extra-model_extra_model 处于 READY 状态；全程不要修改 Antigravity 宿主程序文件。`,
  ].join('\n');

  const en = [
    `Please update my local Antigravity plugin "extra-model" to ${tagLabelEn} (from ${releaseUrl}):`,
    `1. Prefer downloading the prebuilt release zip (extra-model-v*.zip) and extracting its extra-model/ folder over ~/.gemini/config/plugins/extra-model/ (IMPORTANT: preserve my existing ~/.gemini/config/extra-model-data/providers.json so my providers and API keys stay intact).`,
    `2. If the release zip cannot be downloaded, clone https://github.com/${GITHUB_REPO_SLUG}.git into a temporary directory and run: npm install && npm run build && npm run install-plugin.`,
    `3. After updating, call RefreshMcpServers and GetAllPlugins to verify extra-model is at ${tagLabelEn} and extra-model_extra_model is READY. Do not modify any Antigravity host binaries.`,
  ].join('\n');

  return { zh, en };
}

export function toAppUpdateView(
  state: UpdateCheckState,
  currentVersion = PLUGIN_VERSION,
): AppUpdateView {
  const hasUpdate = isNewerVersion(state.latestVersion, currentVersion);
  const commands = buildAgentUpdateCommands(hasUpdate ? state.latestVersion : undefined);
  return {
    autoCheck: state.autoCheck,
    checkIntervalHours: state.checkIntervalHours,
    lastCheckedAt: state.lastCheckedAt,
    latestVersion: state.latestVersion,
    latestReleaseName: state.latestReleaseName,
    latestReleaseNotes: state.latestReleaseNotes,
    latestReleaseUrl: state.latestReleaseUrl,
    latestPublishedAt: state.latestPublishedAt,
    lastError: state.lastError,
    currentVersion,
    hasUpdate,
    agentUpdateCommandZh: commands.zh,
    agentUpdateCommandEn: commands.en,
  };
}

export interface LatestReleaseInfo {
  version: string;
  releaseName?: string;
  releaseNotes?: string;
  releaseUrl: string;
  publishedAt?: string;
}

const MAX_RELEASE_NOTES_CHARS = 4000;

/**
 * Pure read-only check against GitHub's public Releases API.
 * Sends ZERO local config, ZERO API keys, and ZERO user/device identifiers.
 */
export async function fetchLatestRelease(
  releasesApiUrl = DEFAULT_RELEASES_API_URL,
): Promise<LatestReleaseInfo> {
  const response = await fetch(releasesApiUrl, {
    method: 'GET',
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'antigravity-extra-model-update-check',
    },
    signal: AbortSignal.timeout(UPDATE_FETCH_TIMEOUT_MS),
  });

  if (response.status === 404) {
    throw new Error('No published GitHub release found yet.');
  }
  if (response.status === 403) {
    throw new Error('GitHub API rate limit reached; please try again later.');
  }
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
  }

  const data = (await response.json()) as {
    tag_name?: string;
    name?: string;
    body?: string;
    html_url?: string;
    published_at?: string;
  };

  const version = normalizeVersion(data.tag_name || data.name);
  if (!version) {
    throw new Error('GitHub release response did not contain a valid version tag.');
  }

  const rawNotes = typeof data.body === 'string' ? data.body.trim() : '';
  const releaseNotes =
    rawNotes.length > MAX_RELEASE_NOTES_CHARS
      ? `${rawNotes.slice(0, MAX_RELEASE_NOTES_CHARS)}\n...`
      : rawNotes || undefined;

  return {
    version,
    releaseName: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : undefined,
    releaseNotes,
    releaseUrl:
      typeof data.html_url === 'string' && data.html_url.startsWith('https://')
        ? data.html_url
        : DEFAULT_RELEASES_PAGE_URL,
    publishedAt: typeof data.published_at === 'string' ? data.published_at : undefined,
  };
}
