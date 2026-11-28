// Local state management, persistence, and sync-safe data merging

const STORAGE_KEY = 'gzr_reader_state_v1';
const SYNC_CFG_KEY = 'gzr_reader_sync_cfg_v1';

export const FONT_FAMILIES = {
  serif: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif',
  sans: '"Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  kai: '"LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", "FangSong", serif',
  system: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
};

export const THEME_COLORS = {
  paper: '#f6f1e6',
  light: '#f8f9fb',
  sage: '#e5efe4',
  amber: '#f2e4c8',
  dark: '#17191e',
  oled: '#07080a',
};

export function detectDeviceName() {
  const ua = navigator.userAgent || '';
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/i.test(ua)) return /Mobile/i.test(ua) ? 'Android 手机' : 'Android 平板';
  if (/Windows/i.test(ua)) return 'Windows 电脑';
  if (/Mac/i.test(ua)) return 'Mac 电脑';
  if (/Linux/i.test(ua)) return 'Linux 电脑';
  return 'Web 设备';
}

export function defaultSettings() {
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
  return {
    theme: 'paper',
    followSystem: false,
    lastLightTheme: 'paper',
    lastDarkTheme: 'dark',
    mode: 'scroll', // 'scroll' | 'paginated'
    paginatedCols: 1, // 1 | 2
    fontFamily: 'serif',
    fontSize: isMobile ? 18 : 19,
    lineHeight: 1.85,
    paraSpacing: 0.85,
    maxWidth: 760,
    indent: true,
    justify: true,
    showFooter: true,
    tocPinned: false,
    updatedAt: 0,
  };
}

export function defaultState() {
  return {
    version: 1,
    progress: {
      chapterIndex: 0,
      paragraphIndex: 0,
      paragraphOffsetRatio: 0,
      updatedAt: 0,
      device: detectDeviceName(),
    },
    settings: defaultSettings(),
    bookmarks: [], // { id, chapterIndex, title, createdAt, updatedAt, deleted? }
    highlights: [], // { id, chapterIndex, paragraphIndex, color, note, textPreview, createdAt, updatedAt, deleted? }
    history: [], // { chapterIndex, title, visitedAt }
    stats: {
      readChapters: [], // sorted unique chapterIndex array
      dailySeconds: {}, // { "YYYY-MM-DD": seconds }
    },
  };
}

export function defaultSyncConfig() {
  return {
    provider: 'gist', // 'gist' | 'repo'
    token: '',
    gistId: '',
    repoOwner: '',
    repoName: '',
    repoBranch: 'main',
    repoPath: 'gu-zhen-ren-sync.json',
    deviceName: detectDeviceName(),
    autoSync: true,
    syncSettings: false,
    lastSyncAt: 0,
    lastSyncStatus: '',
    lastRemoteUrl: '',
  };
}

export function todayKey() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export class Store {
  constructor() {
    this.state = this.loadState();
    this.syncConfig = this.loadSyncConfig();
    this.listeners = new Set();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event, detail) {
    for (const fn of this.listeners) {
      try {
        fn(event, detail);
      } catch (err) {
        console.error('[store listener error]', err);
      }
    }
  }

  loadState() {
    const base = defaultState();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return base;
      const parsed = JSON.parse(raw);
      return {
        ...base,
        ...parsed,
        progress: { ...base.progress, ...(parsed.progress || {}) },
        settings: { ...base.settings, ...(parsed.settings || {}) },
        bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
        highlights: Array.isArray(parsed.highlights) ? parsed.highlights : [],
        history: Array.isArray(parsed.history) ? parsed.history : [],
        stats: {
          readChapters: Array.isArray(parsed.stats?.readChapters) ? parsed.stats.readChapters : [],
          dailySeconds: parsed.stats?.dailySeconds && typeof parsed.stats.dailySeconds === 'object'
            ? parsed.stats.dailySeconds
            : {},
        },
      };
    } catch {
      return base;
    }
  }

  saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch (err) {
      console.warn('[store] failed to persist state:', err);
    }
  }

  loadSyncConfig() {
    const base = defaultSyncConfig();
    try {
      const raw = localStorage.getItem(SYNC_CFG_KEY);
      if (!raw) return base;
      return { ...base, ...JSON.parse(raw) };
    } catch {
      return base;
    }
  }

  saveSyncConfig(patch) {
    this.syncConfig = { ...this.syncConfig, ...patch };
    try {
      localStorage.setItem(SYNC_CFG_KEY, JSON.stringify(this.syncConfig));
    } catch (err) {
      console.warn('[store] failed to persist syncConfig:', err);
    }
    this.emit('syncConfig', this.syncConfig);
  }

  clearSyncConfig() {
    this.syncConfig = defaultSyncConfig();
    localStorage.removeItem(SYNC_CFG_KEY);
    this.emit('syncConfig', this.syncConfig);
  }

  updateProgress(chapterIndex, paragraphIndex = 0, paragraphOffsetRatio = 0, { silentSync = false } = {}) {
    const now = Date.now();
    const prev = this.state.progress;
    const changed =
      prev.chapterIndex !== chapterIndex ||
      prev.paragraphIndex !== paragraphIndex ||
      Math.abs((prev.paragraphOffsetRatio || 0) - paragraphOffsetRatio) > 0.04;

    this.state.progress = {
      chapterIndex,
      paragraphIndex,
      paragraphOffsetRatio: Number(paragraphOffsetRatio.toFixed(3)),
      updatedAt: now,
      device: this.syncConfig.deviceName || detectDeviceName(),
    };

    if (!this.state.stats.readChapters.includes(chapterIndex)) {
      this.state.stats.readChapters.push(chapterIndex);
    }

    this.saveState();
    if (changed && !silentSync) {
      this.emit('progress', this.state.progress);
    }
  }

  recordHistory(chapterIndex, title) {
    const now = Date.now();
    const list = this.state.history.filter((item) => item.chapterIndex !== chapterIndex);
    list.unshift({ chapterIndex, title, visitedAt: now });
    this.state.history = list.slice(0, 60);
    this.saveState();
    this.emit('history', this.state.history);
  }

  addReadingSeconds(sec) {
    if (!sec || sec <= 0) return;
    const key = todayKey();
    this.state.stats.dailySeconds[key] = (this.state.stats.dailySeconds[key] || 0) + sec;
    this.saveState();
  }

  getTotalReadingSeconds() {
    return Object.values(this.state.stats.dailySeconds || {}).reduce((a, b) => a + (Number(b) || 0), 0);
  }

  updateSettings(patch) {
    this.state.settings = {
      ...this.state.settings,
      ...patch,
      updatedAt: Date.now(),
    };
    this.saveState();
    this.emit('settings', this.state.settings);
  }

  resetSettings() {
    this.state.settings = { ...defaultSettings(), updatedAt: Date.now() };
    this.saveState();
    this.emit('settings', this.state.settings);
  }

  // Bookmarks (soft-deleted via tombstone for clean multi-device sync)
  getActiveBookmarks() {
    return this.state.bookmarks
      .filter((b) => !b.deleted)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  isChapterBookmarked(chapterIndex) {
    return this.state.bookmarks.some((b) => !b.deleted && b.chapterIndex === chapterIndex);
  }

  toggleBookmark(chapterIndex, title) {
    const id = `bm-${chapterIndex}`;
    const now = Date.now();
    const existing = this.state.bookmarks.find((b) => b.id === id);
    let added = false;

    if (existing) {
      existing.deleted = !existing.deleted;
      existing.title = title;
      existing.updatedAt = now;
      added = !existing.deleted;
    } else {
      this.state.bookmarks.push({
        id,
        chapterIndex,
        title,
        createdAt: now,
        updatedAt: now,
        deleted: false,
      });
      added = true;
    }

    this.saveState();
    this.emit('bookmarks', this.getActiveBookmarks());
    return added;
  }

  removeBookmark(id) {
    const item = this.state.bookmarks.find((b) => b.id === id);
    if (item) {
      item.deleted = true;
      item.updatedAt = Date.now();
      this.saveState();
      this.emit('bookmarks', this.getActiveBookmarks());
    }
  }

  // Highlights & Notes
  getActiveHighlights() {
    return this.state.highlights
      .filter((h) => !h.deleted && (h.color || h.note))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  getChapterHighlights(chapterIndex) {
    const map = new Map();
    for (const h of this.state.highlights) {
      if (!h.deleted && h.chapterIndex === chapterIndex && (h.color || h.note)) {
        map.set(h.paragraphIndex, h);
      }
    }
    return map;
  }

  upsertHighlight(chapterIndex, paragraphIndex, { color, note, textPreview }) {
    const id = `hl-${chapterIndex}-${paragraphIndex}`;
    const now = Date.now();
    let item = this.state.highlights.find((h) => h.id === id);

    if (!item) {
      item = {
        id,
        chapterIndex,
        paragraphIndex,
        color: color === undefined ? '' : color,
        note: note === undefined ? '' : note,
        textPreview: (textPreview || '').slice(0, 120),
        createdAt: now,
        updatedAt: now,
        deleted: false,
      };
      this.state.highlights.push(item);
    } else {
      if (color !== undefined) item.color = color;
      if (note !== undefined) item.note = note;
      if (textPreview) item.textPreview = textPreview.slice(0, 120);
      item.updatedAt = now;
      item.deleted = !item.color && !item.note;
    }

    this.saveState();
    this.emit('highlights', this.getActiveHighlights());
    return item;
  }

  removeHighlight(id) {
    const item = this.state.highlights.find((h) => h.id === id);
    if (item) {
      item.color = '';
      item.note = '';
      item.deleted = true;
      item.updatedAt = Date.now();
      this.saveState();
      this.emit('highlights', this.getActiveHighlights());
    }
  }

  // Build payload for GitHub sync or local JSON export
  exportSyncPayload(bookId) {
    return {
      schemaVersion: 1,
      bookId: bookId || 'gu-zhen-ren',
      exportedAt: Date.now(),
      device: this.syncConfig.deviceName || detectDeviceName(),
      progress: this.state.progress,
      bookmarks: this.state.bookmarks,
      highlights: this.state.highlights,
      history: this.state.history,
      stats: this.state.stats,
      settings: this.syncConfig.syncSettings ? this.state.settings : undefined,
    };
  }

  /**
   * Merge remote payload into local state using last-write-wins per entity
   * Returns { remoteProgressNewer, remoteProgress, settingsUpdated }
   */
  mergeRemotePayload(remote, { applyProgressImmediately = false } = {}) {
    if (!remote || typeof remote !== 'object') {
      return { remoteProgressNewer: false, remoteProgress: null, settingsUpdated: false };
    }

    // 1. Merge bookmarks by id (latest updatedAt wins)
    this.state.bookmarks = mergeById(this.state.bookmarks, remote.bookmarks || []);

    // 2. Merge highlights by id (latest updatedAt wins)
    this.state.highlights = mergeById(this.state.highlights, remote.highlights || []);

    // 3. Merge history by chapterIndex (latest visitedAt wins)
    const histMap = new Map();
    for (const h of [...(this.state.history || []), ...(remote.history || [])]) {
      if (typeof h?.chapterIndex !== 'number') continue;
      const prev = histMap.get(h.chapterIndex);
      if (!prev || (h.visitedAt || 0) > (prev.visitedAt || 0)) {
        histMap.set(h.chapterIndex, h);
      }
    }
    this.state.history = [...histMap.values()]
      .sort((a, b) => (b.visitedAt || 0) - (a.visitedAt || 0))
      .slice(0, 60);

    // 4. Merge stats (union of readChapters, max per day for dailySeconds)
    const readSet = new Set([
      ...(this.state.stats.readChapters || []),
      ...(remote.stats?.readChapters || []),
    ]);
    this.state.stats.readChapters = [...readSet].sort((a, b) => a - b);

    const mergedDaily = { ...(this.state.stats.dailySeconds || {}) };
    for (const [day, secs] of Object.entries(remote.stats?.dailySeconds || {})) {
      mergedDaily[day] = Math.max(Number(mergedDaily[day]) || 0, Number(secs) || 0);
    }
    this.state.stats.dailySeconds = mergedDaily;

    // 5. Optional settings merge
    let settingsUpdated = false;
    if (this.syncConfig.syncSettings && remote.settings) {
      if ((remote.settings.updatedAt || 0) > (this.state.settings.updatedAt || 0)) {
        this.state.settings = { ...this.state.settings, ...remote.settings };
        settingsUpdated = true;
      }
    }

    // 6. Compare reading progress
    const localP = this.state.progress;
    const remoteP = remote.progress;
    let remoteProgressNewer = false;

    if (remoteP && typeof remoteP.chapterIndex === 'number') {
      const sameSpot =
        remoteP.chapterIndex === localP.chapterIndex &&
        Math.abs((remoteP.paragraphIndex || 0) - (localP.paragraphIndex || 0)) <= 2;

      if ((remoteP.updatedAt || 0) > (localP.updatedAt || 0) && !sameSpot) {
        remoteProgressNewer = true;
        if (applyProgressImmediately || (localP.updatedAt || 0) === 0) {
          this.state.progress = { ...remoteP };
          remoteProgressNewer = false; // already applied
        }
      }
    }

    this.saveState();
    this.emit('merged', { settingsUpdated });
    return {
      remoteProgressNewer,
      remoteProgress: remoteP || null,
      settingsUpdated,
      appliedImmediately: applyProgressImmediately && !!remoteP,
    };
  }
}

function mergeById(localArr, remoteArr) {
  const map = new Map();
  for (const item of [...localArr, ...remoteArr]) {
    if (!item || !item.id) continue;
    const prev = map.get(item.id);
    if (!prev || (item.updatedAt || 0) >= (prev.updatedAt || 0)) {
      map.set(item.id, item);
    }
  }
  return [...map.values()];
}
