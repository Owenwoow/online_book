// Pure-Static GitHub Cloud Sync (Private Gist API + Repository Contents API)

const GIST_FILENAME = 'gu-zhen-ren-reader-sync.json';
const GIST_DESCRIPTION = '《蛊真人》静态阅读器云同步数据（自动管理，请勿手动修改结构）';
const PAIR_PREFIX = 'GZR-SYNC-';

export class GitHubSyncService {
  constructor({ store, getBookId, onStatusChange, onRemoteConflict, onSettingsApplied }) {
    this.store = store;
    this.getBookId = getBookId;
    this.onStatusChange = onStatusChange;
    this.onRemoteConflict = onRemoteConflict;
    this.onSettingsApplied = onSettingsApplied;

    this.isSyncing = false;
    this.autoPushTimer = null;
    this.lastRepoSha = null;
  }

  get config() {
    return this.store.syncConfig;
  }

  isConfigured() {
    const c = this.config;
    if (!c.token || !c.token.trim()) return false;
    if (c.provider === 'repo') {
      return Boolean(c.repoOwner?.trim() && c.repoName?.trim() && c.repoPath?.trim());
    }
    return true;
  }

  headers() {
    return {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${this.config.token.trim()}`,
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }

  scheduleAutoPush(delayMs = 12000) {
    if (!this.isConfigured() || !this.config.autoSync) return;
    clearTimeout(this.autoPushTimer);
    this.autoPushTimer = setTimeout(() => {
      this.syncNow({ silent: true, direction: 'push' }).catch(() => {});
    }, delayMs);
  }

  async syncNow({ silent = false, direction = 'both', applyProgressImmediately = false } = {}) {
    if (!this.isConfigured()) {
      if (!silent) throw new Error('请先配置 GitHub Token');
      return null;
    }
    if (this.isSyncing) return null;

    this.isSyncing = true;
    this.onStatusChange?.('syncing', '正在连接 GitHub 同步…');

    try {
      let remoteResult = null;
      let mergeOutcome = { remoteProgressNewer: false, remoteProgress: null, settingsUpdated: false };

      if (direction === 'both' || direction === 'pull') {
        remoteResult = await this.pullRemote();
        if (remoteResult?.payload) {
          mergeOutcome = this.store.mergeRemotePayload(remoteResult.payload, {
            applyProgressImmediately,
          });
          if (mergeOutcome.settingsUpdated) {
            this.onSettingsApplied?.();
          }
        }
      }

      let remoteUrl = remoteResult?.htmlUrl || this.config.lastRemoteUrl || '';

      if (direction === 'both' || direction === 'push') {
        const payload = this.store.exportSyncPayload(this.getBookId?.());
        const pushRes = await this.pushRemote(payload);
        if (pushRes?.htmlUrl) remoteUrl = pushRes.htmlUrl;
      }

      const now = Date.now();
      const statusText =
        direction === 'pull'
          ? remoteResult?.payload
            ? '已从 GitHub 拉取并合并云端数据'
            : '云端尚无历史记录'
          : direction === 'push'
            ? '已推送当前进度至 GitHub'
            : '双向云同步成功';

      this.store.saveSyncConfig({
        lastSyncAt: now,
        lastSyncStatus: statusText,
        lastRemoteUrl: remoteUrl,
      });

      this.onStatusChange?.('ok', statusText);

      if (mergeOutcome.remoteProgressNewer && mergeOutcome.remoteProgress) {
        this.onRemoteConflict?.(mergeOutcome.remoteProgress);
      }

      return { ok: true, statusText, remoteUrl, mergeOutcome };
    } catch (err) {
      const msg = formatGitHubError(err);
      this.store.saveSyncConfig({ lastSyncStatus: `同步失败：${msg}` });
      this.onStatusChange?.('error', msg);
      if (!silent) throw new Error(msg);
      return null;
    } finally {
      this.isSyncing = false;
    }
  }

  // --- Provider Dispatch ---
  async pullRemote() {
    if (this.config.provider === 'repo') {
      return this.pullFromRepo();
    }
    return this.pullFromGist();
  }

  async pushRemote(payload) {
    if (this.config.provider === 'repo') {
      return this.pushToRepo(payload);
    }
    return this.pushToGist(payload);
  }

  // --- Private Gist Implementation ---
  async findOrResolveGistId() {
    if (this.config.gistId?.trim()) {
      return this.config.gistId.trim();
    }
    const res = await fetch('https://api.github.com/gists?per_page=100', {
      headers: this.headers(),
      cache: 'no-store',
    });
    await assertOk(res, '列出 Gist 失败');
    const gists = await res.json();
    const match = gists.find((g) => g.files && Object.prototype.hasOwnProperty.call(g.files, GIST_FILENAME));
    if (match) {
      this.store.saveSyncConfig({ gistId: match.id, lastRemoteUrl: match.html_url || '' });
      return match.id;
    }
    return '';
  }

  async pullFromGist() {
    const gistId = await this.findOrResolveGistId();
    if (!gistId) return { payload: null, htmlUrl: '' };

    const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
      headers: this.headers(),
      cache: 'no-store',
    });
    if (res.status === 404) {
      // Saved Gist was deleted; clear ID so next push creates a fresh one
      this.store.saveSyncConfig({ gistId: '' });
      return { payload: null, htmlUrl: '' };
    }
    await assertOk(res, '读取 Gist 失败');
    const gist = await res.json();
    const file = gist.files?.[GIST_FILENAME] || Object.values(gist.files || {})[0];
    if (!file) return { payload: null, htmlUrl: gist.html_url || '' };

    let rawText = file.content || '';
    if (file.truncated && file.raw_url) {
      const rawRes = await fetch(file.raw_url, { cache: 'no-store' });
      if (rawRes.ok) rawText = await rawRes.text();
    }

    let payload = null;
    try {
      payload = rawText ? JSON.parse(rawText) : null;
    } catch {
      payload = null;
    }
    return { payload, htmlUrl: gist.html_url || '' };
  }

  async pushToGist(payload) {
    let gistId = await this.findOrResolveGistId();
    const content = JSON.stringify(payload, null, 2);

    if (!gistId) {
      const res = await fetch('https://api.github.com/gists', {
        method: 'POST',
        headers: { ...this.headers(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          description: GIST_DESCRIPTION,
          public: false,
          files: {
            [GIST_FILENAME]: { content },
          },
        }),
      });
      await assertOk(res, '创建私有 Gist 失败');
      const created = await res.json();
      this.store.saveSyncConfig({ gistId: created.id, lastRemoteUrl: created.html_url || '' });
      return { htmlUrl: created.html_url || '' };
    }

    const res = await fetch(`https://api.github.com/gists/${encodeURIComponent(gistId)}`, {
      method: 'PATCH',
      headers: { ...this.headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        description: GIST_DESCRIPTION,
        files: {
          [GIST_FILENAME]: { content },
        },
      }),
    });
    await assertOk(res, '更新 Gist 失败');
    const updated = await res.json();
    return { htmlUrl: updated.html_url || '' };
  }

  // --- Repository Contents API Implementation ---
  getRepoApiUrl() {
    const owner = encodeURIComponent(this.config.repoOwner.trim());
    const repo = encodeURIComponent(this.config.repoName.trim());
    const filePath = this.config.repoPath
      .trim()
      .replace(/^\/+/, '')
      .split('/')
      .map(encodeURIComponent)
      .join('/');
    return `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`;
  }

  async pullFromRepo() {
    const branch = (this.config.repoBranch || 'main').trim();
    const url = `${this.getRepoApiUrl()}?ref=${encodeURIComponent(branch)}`;
    const res = await fetch(url, { headers: this.headers(), cache: 'no-store' });
    if (res.status === 404) {
      this.lastRepoSha = null;
      return { payload: null, htmlUrl: '' };
    }
    await assertOk(res, '读取仓库同步文件失败');
    const data = await res.json();
    this.lastRepoSha = data.sha || null;
    const rawText = data.content ? base64ToUtf8(data.content.replace(/\n/g, '')) : '';
    let payload = null;
    try {
      payload = rawText ? JSON.parse(rawText) : null;
    } catch {
      payload = null;
    }
    return { payload, htmlUrl: data.html_url || '' };
  }

  async pushToRepo(payload, retry = 0) {
    const branch = (this.config.repoBranch || 'main').trim();
    const url = this.getRepoApiUrl();

    if (!this.lastRepoSha) {
      const checkRes = await fetch(`${url}?ref=${encodeURIComponent(branch)}`, {
        headers: this.headers(),
        cache: 'no-store',
      });
      if (checkRes.ok) {
        const existing = await checkRes.json();
        this.lastRepoSha = existing.sha || null;
      }
    }

    const contentStr = JSON.stringify(payload, null, 2);
    const body = {
      message: `sync: update reading progress (${payload.device || 'web'})`,
      content: utf8ToBase64(contentStr),
      branch,
    };
    if (this.lastRepoSha) body.sha = this.lastRepoSha;

    const res = await fetch(url, {
      method: 'PUT',
      headers: { ...this.headers(), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (res.status === 409 && retry < 1) {
      // SHA conflict: re-fetch sha and retry once
      this.lastRepoSha = null;
      return this.pushToRepo(payload, retry + 1);
    }

    await assertOk(res, '写入仓库同步文件失败');
    const result = await res.json();
    this.lastRepoSha = result.content?.sha || this.lastRepoSha;
    return { htmlUrl: result.content?.html_url || '' };
  }

  // --- Cross-Device Pairing Code / URL ---
  buildPairingCode() {
    if (!this.isConfigured()) return '';
    const c = this.config;
    const compact = {
      p: c.provider,
      t: c.token.trim(),
      g: c.provider === 'gist' ? c.gistId || '' : undefined,
      o: c.provider === 'repo' ? c.repoOwner : undefined,
      r: c.provider === 'repo' ? c.repoName : undefined,
      b: c.provider === 'repo' ? c.repoBranch : undefined,
      f: c.provider === 'repo' ? c.repoPath : undefined,
      a: c.autoSync ? 1 : 0,
      s: c.syncSettings ? 1 : 0,
    };
    const encoded = utf8ToBase64Url(JSON.stringify(compact));
    return PAIR_PREFIX + encoded;
  }

  buildPairingUrl() {
    const code = this.buildPairingCode();
    if (!code) return '';
    const base = `${window.location.origin}${window.location.pathname}`;
    return `${base}#pair=${encodeURIComponent(code)}`;
  }

  importPairingInput(rawInput) {
    let text = String(rawInput || '').trim();
    if (!text) throw new Error('配对码为空');

    // Allow pasting full URL with #pair=...
    const hashMatch = text.match(/#pair=([^&\s]+)/);
    if (hashMatch) {
      text = decodeURIComponent(hashMatch[1]);
    }

    if (!text.startsWith(PAIR_PREFIX)) {
      throw new Error('无效的配对码格式（应以 GZR-SYNC- 开头）');
    }

    const jsonStr = base64UrlToUtf8(text.slice(PAIR_PREFIX.length));
    const data = JSON.parse(jsonStr);
    if (!data || !data.t) {
      throw new Error('配对码缺少有效的 GitHub Token');
    }

    this.store.saveSyncConfig({
      provider: data.p === 'repo' ? 'repo' : 'gist',
      token: data.t,
      gistId: data.g || '',
      repoOwner: data.o || '',
      repoName: data.r || '',
      repoBranch: data.b || 'main',
      repoPath: data.f || 'gu-zhen-ren-sync.json',
      autoSync: data.a !== 0,
      syncSettings: data.s === 1,
    });
    return true;
  }
}

async function assertOk(res, fallbackMsg) {
  if (res.ok) return;
  let detail = '';
  try {
    const body = await res.json();
    detail = body.message || '';
  } catch {
    detail = res.statusText || '';
  }
  if (res.status === 401) {
    throw new Error('Token 无效或已过期 (401)，请检查 GitHub PAT');
  }
  if (res.status === 403) {
    throw new Error(`权限不足或触发速率限制 (403)：${detail}`);
  }
  throw new Error(`${fallbackMsg} (${res.status})${detail ? `：${detail}` : ''}`);
}

function formatGitHubError(err) {
  if (!err) return '未知网络错误';
  if (err.name === 'TypeError' && /fetch/i.test(err.message)) {
    return '无法连接 api.github.com，请检查网络环境';
  }
  return err.message || String(err);
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUtf8(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function utf8ToBase64Url(str) {
  return utf8ToBase64(str).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function base64UrlToUtf8(b64url) {
  let b64 = b64url.replaceAll('-', '+').replaceAll('_', '/');
  while (b64.length % 4) b64 += '=';
  return base64ToUtf8(b64);
}
