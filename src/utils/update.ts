/**
 * Update Service
 * 检查 GitHub/Gitee 最新 Release 版本更新
 */

import i18n from '@/i18n';

const GITHUB_RELEASES_API = 'https://api.github.com/repos/Jeric-X/syncclipboard-mobile/releases';
const GITEE_RELEASES_API =
  'https://gitee.com/api/v5/repos/JericX/syncclipboard-mobile/releases?page=1&per_page=20&direction=desc';
const RELEASES_PAGE_URL = 'https://github.com/Jeric-X/syncclipboard-mobile/releases';
const GITEE_RELEASES_PAGE_URL = 'https://gitee.com/JericX/syncclipboard-mobile/releases';

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  build?: number;
  beta?: number;
}

export interface ReleaseAssetInfo {
  /** 当前平台的 APK 或 IPA 文件名 */
  name: string;
  /** GitHub 直接下载 URL */
  githubDownloadUrl: string;
  /** Gitee 直接下载 URL */
  giteeDownloadUrl: string;
  /** SHA-256 哈希值（十六进制小写），来自 GitHub API digest 字段，可能为 undefined */
  sha256?: string;
  /** 同一版本重新发布时，用附件或发行版 ID 区分同名文件。 */
  cacheId?: string;
}

export function versionToStr(v: ParsedVersion): string {
  let s = `${v.major}.${v.minor}.${v.patch}`;
  if (v.build !== undefined) s += `.${v.build}`;
  if (v.beta !== undefined) s += `-beta${v.beta}`;
  return s;
}

/**
 * 解析版本字符串，支持格式：
 *   v1.2.3, 1.2.3, v1.2.3.4, v1.2.3-beta1, 1.2.3.4-beta2
 */
export function parseVersion(versionStr: string): ParsedVersion | null {
  const match = versionStr.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(?:-beta(\d+))?$/i);
  if (!match) return null;
  return {
    major: parseInt(match[1], 10),
    minor: parseInt(match[2], 10),
    patch: parseInt(match[3], 10),
    build: match[4] !== undefined ? parseInt(match[4], 10) : undefined,
    beta: match[5] !== undefined ? parseInt(match[5], 10) : undefined,
  };
}

/**
 * 比较两个版本，返回:
 *   正数 => a > b，负数 => a < b，0 => 相等
 * 规则与 AppVersion.cs 一致：正式版 > beta 版
 */
export function compareVersions(a: ParsedVersion, b: ParsedVersion): number {
  const nums: (keyof ParsedVersion)[] = ['major', 'minor', 'patch'];
  for (const key of nums) {
    const av = (a[key] as number | undefined) ?? 0;
    const bv = (b[key] as number | undefined) ?? 0;
    if (av !== bv) return av - bv;
  }

  // build 段（第四位）
  const aBuild = a.build ?? -1;
  const bBuild = b.build ?? -1;
  if (aBuild !== bBuild) {
    // 有 build 段的字段数更多，视为更大
    if (a.build !== undefined && b.build === undefined) return 1;
    if (a.build === undefined && b.build !== undefined) return -1;
    return aBuild - bBuild;
  }

  // beta：正式版 (beta === undefined) > beta 版
  if (a.beta === undefined && b.beta === undefined) return 0;
  if (a.beta === undefined) return 1; // a 是正式版，更大
  if (b.beta === undefined) return -1; // b 是正式版，更大
  return a.beta - b.beta;
}

export interface UpdateCheckResult {
  hasUpdate: boolean;
  /** 跳过缺少可用安装包的发行版后，应允许手动刷新。 */
  isFallback?: boolean;
  latestVersion: string;
  tagName: string;
  channel: 'github' | 'gitee';
  /** 本次检查所用渠道的发行页。 */
  releaseUrl: string;
  assets: ReleaseAssetInfo[];
  releaseNotes?: string;
}

interface Release {
  id?: number;
  tag_name: string;
  name?: string;
  prerelease: boolean;
  draft: boolean;
  body?: string;
  assets: Array<{
    id?: number;
    name: string;
    browser_download_url: string;
    digest?: string;
    state?: string;
  }>;
}

/** 两个渠道共用筛选逻辑，跳过尚未上传当前平台安装包的发行版。 */
export async function checkForUpdate(
  currentVersionStr: string,
  platform: 'android' | 'ios',
  includeBeta = false,
  channel: 'github' | 'gitee' = 'github',
  abortSignal?: AbortSignal,
  canInstall?: (assets: ReleaseAssetInfo[]) => boolean
): Promise<UpdateCheckResult> {
  const github = channel === 'github';
  const releasesUrl = github ? RELEASES_PAGE_URL : GITEE_RELEASES_PAGE_URL;
  const response = await fetch(github ? GITHUB_RELEASES_API : GITEE_RELEASES_API, {
    headers: github ? { Accept: 'application/vnd.github+json' } : undefined,
    signal: abortSignal,
  });
  if (!response.ok) {
    const key = github ? 'error.githubApiFailed' : 'error.giteeApiFailed';
    throw new Error(i18n.t(key, { status: response.status }));
  }

  const releases: Release[] = await response.json();
  const extension = platform === 'ios' ? '.ipa' : '.apk';
  const matchesPlatform = (asset: Release['assets'][number]) => {
    if (github && asset.state !== 'uploaded') {
      return false;
    }
    return asset.name.toLowerCase().endsWith(extension);
  };
  const currentParsed = parseVersion(currentVersionStr);
  let isFallback = false;
  for (const release of releases) {
    if (release.draft || (!includeBeta && release.prerelease)) {
      continue;
    }
    if (!github && release.name?.startsWith('WIP:')) {
      continue;
    }
    const tag = release.tag_name;
    const version = parseVersion(tag);
    if (!version) {
      continue;
    }
    const assets = release.assets.filter(matchesPlatform).map((asset) => ({
      name: asset.name,
      // Gitee 发布流程会删除并重建发行版，缺少附件 ID 时可按发行版区分。
      cacheId: Number.isSafeInteger(asset.id)
        ? `asset-${asset.id}`
        : !github && Number.isSafeInteger(release.id)
          ? `release-${release.id}`
          : undefined,
      githubDownloadUrl: github
        ? asset.browser_download_url
        : `${RELEASES_PAGE_URL}/download/${tag}/${asset.name}`,
      giteeDownloadUrl: github
        ? `${GITEE_RELEASES_PAGE_URL}/download/${tag}/${asset.name}`
        : asset.browser_download_url,
      sha256:
        github && asset.digest?.startsWith('sha256:')
          ? asset.digest.slice(7).toLowerCase()
          : undefined,
    }));
    // 同一版本的各架构 APK 可能仍在分批上传，继续查找设备能安装的版本。
    const compatible = assets.length > 0 && (canInstall?.(assets) ?? true);
    if (!compatible) {
      isFallback = true;
      continue;
    }
    const hasUpdate = !!currentParsed && compareVersions(version, currentParsed) > 0;
    console.log(
      `[UpdateCheck] ${channel}: ${tag}, ${assets.length} ${extension}, hasUpdate=${hasUpdate}`
    );
    return {
      hasUpdate,
      isFallback,
      latestVersion: versionToStr(version),
      tagName: tag,
      channel,
      releaseUrl: `${releasesUrl}/tag/${encodeURIComponent(tag)}`,
      assets,
      releaseNotes: release.body,
    };
  }

  return {
    hasUpdate: false,
    latestVersion: currentVersionStr,
    tagName: '',
    channel,
    releaseUrl: releasesUrl,
    assets: [],
  };
}
