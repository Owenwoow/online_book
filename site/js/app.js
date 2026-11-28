// Main Application Entry Point

import { Store } from './store.js';
import { BookService } from './book.js';
import { ReaderEngine } from './reader.js';
import { GitHubSyncService } from './sync.js';
import { TtsController } from './tts.js';
import { UIController } from './ui.js';

async function bootstrap() {
  const store = new Store();
  const book = new BookService();

  let ui = null;
  let reader = null;
  let sync = null;
  let tts = null;

  sync = new GitHubSyncService({
    store,
    getBookId: () => book.meta?.bookId || 'gu-zhen-ren',
    onStatusChange: (state, msg) => ui?.updateSyncStatusIndicator(state, msg),
    onRemoteConflict: (remoteProgress) => ui?.showRemoteProgressConflict(remoteProgress),
    onSettingsApplied: () => ui?.applySettings(),
  });

  reader = new ReaderEngine({
    book,
    store,
    onPositionChange: (chapterIndex, paragraphIndex, offsetRatio) => {
      store.updateProgress(chapterIndex, paragraphIndex, offsetRatio);
      sync.scheduleAutoPush(15000);
    },
    onChapterLoaded: (chapter) => {
      ui?.updateChapterChrome(chapter);
      // Push soon after changing chapters so switching devices stays accurate
      sync.scheduleAutoPush(3000);
    },
    onParagraphClick: (pIdx, pEl, opts) => {
      ui?.handleParagraphClick(pIdx, pEl, opts);
    },
    onToggleChrome: (forceHidden) => {
      if (typeof forceHidden === 'boolean') ui?.setChromeHidden(forceHidden);
      else ui?.toggleChrome();
    },
  });

  tts = new TtsController({
    reader,
    onNeedNextChapter: async () => {
      const idx = reader.currentChapter?.index ?? 0;
      if (idx < (book.meta?.totalChapters || 1) - 1) {
        await reader.openChapter(idx + 1, { paragraphIndex: 0 });
        return true;
      }
      return false;
    },
    onToast: (msg) => ui?.toast(msg),
  });

  ui = new UIController({
    store,
    book,
    reader,
    sync,
    tts,
    onOpenChapter: (idx, opts) => reader.openChapter(idx, opts),
  });

  // Apply saved theme & typography immediately to prevent FOUC
  ui.applySettings();

  // Listen to OS dark/light theme changes when followSystem is enabled
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
      if (store.state.settings.followSystem) ui.applySettings();
    });
  }

  // Handle #pair=... cross-device pairing link before initial load
  let pairedJustNow = false;
  if (window.location.hash && window.location.hash.startsWith('#pair=')) {
    try {
      sync.importPairingInput(window.location.hash);
      // Immediately scrub sensitive token fragment from URL & browser history
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      pairedJustNow = true;
    } catch (err) {
      ui.toast(`配对链接无效：${err.message}`, 3600);
    }
  }

  // Load book metadata
  try {
    const meta = await book.loadMeta();
    const titleEl = document.getElementById('header-book-title');
    if (titleEl) titleEl.textContent = meta.title;

    // Optional deep link ?ch=123
    const params = new URLSearchParams(window.location.search);
    const urlCh = params.has('ch') ? Number(params.get('ch')) : null;

    if (pairedJustNow) {
      ui.toast('设备配对成功，正在从 GitHub 同步阅读进度…');
      await sync.syncNow({ silent: true, direction: 'both', applyProgressImmediately: true });
    }

    const startChapter =
      Number.isInteger(urlCh) && urlCh >= 0 && urlCh < meta.totalChapters
        ? urlCh
        : store.state.progress.chapterIndex || 0;
    const startPara = urlCh !== null ? 0 : store.state.progress.paragraphIndex || 0;
    const startOffset = urlCh !== null ? 0 : store.state.progress.paragraphOffsetRatio || 0;

    await reader.openChapter(startChapter, {
      paragraphIndex: startPara,
      offsetRatio: startOffset,
    });

    // Startup background sync (if already configured)
    if (!pairedJustNow && sync.isConfigured() && store.syncConfig.autoSync) {
      sync.syncNow({ silent: true, direction: 'both' }).catch(() => {});
    }
  } catch (err) {
    console.error('[bootstrap]', err);
    const loadEl = document.getElementById('loading-overlay');
    if (loadEl) {
      loadEl.innerHTML = `<div class="loading-seal">蛊</div><div class="loading-text">加载失败：${err.message}</div>`;
    }
    return;
  }

  // Auto-hide chrome smoothly on scroll down in scroll mode (mobile/tablet/desktop comfort)
  let lastScrollY = 0;
  reader.scrollViewport.addEventListener(
    'scroll',
    () => {
      if (reader.mode !== 'scroll' || reader.isRendering) return;
      const curY = reader.scrollViewport.scrollTop;
      if (curY <= 56) {
        ui.setChromeHidden(false);
      } else if (curY > lastScrollY + 28 && curY > 120) {
        ui.setChromeHidden(true);
      } else if (curY < lastScrollY - 56) {
        ui.setChromeHidden(false);
      }
      lastScrollY = curY;
    },
    { passive: true }
  );

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      if (e.key === 'Escape') ui.closeAllOverlays();
      return;
    }

    if (e.key === 'Escape') {
      ui.closeAllOverlays();
      return;
    }

    if (ui.activeOverlay) return;

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (reader.mode === 'paginated') reader.nextPage();
      else {
        const idx = reader.currentChapter?.index ?? 0;
        if (idx < book.meta.totalChapters - 1) reader.openChapter(idx + 1);
      }
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (reader.mode === 'paginated') reader.prevPage();
      else {
        const idx = reader.currentChapter?.index ?? 0;
        if (idx > 0) reader.openChapter(idx - 1);
      }
    } else if (e.key === ' ' && reader.mode === 'paginated') {
      e.preventDefault();
      if (e.shiftKey) reader.prevPage();
      else reader.nextPage();
    } else if (e.key === 't' || e.key === 'T') {
      e.preventDefault();
      ui.openOverlay('drawer-toc');
    } else if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      ui.openOverlay('drawer-settings');
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      ui.openOverlay('modal-search');
    } else if (e.key === 'b' || e.key === 'B') {
      e.preventDefault();
      document.getElementById('btn-bookmark')?.click();
    } else if (e.key === 'd' || e.key === 'D') {
      e.preventDefault();
      ui.toggleDarkModeQuick();
    }
  });

  // Reading duration tracker (ticks every 15s while tab is visible) & clock refresh
  setInterval(() => {
    if (document.visibilityState === 'visible') {
      store.addReadingSeconds(15);
      if (reader.currentChapter && reader.mode === 'scroll') {
        reader.updateScrollFooter();
      }
    }
  }, 15000);

  // Sync on visibility change (pull when returning to tab, push when leaving)
  document.addEventListener('visibilitychange', () => {
    if (!sync.isConfigured() || !store.syncConfig.autoSync) return;
    if (document.visibilityState === 'visible') {
      sync.syncNow({ silent: true, direction: 'both' }).catch(() => {});
    } else if (document.visibilityState === 'hidden') {
      sync.syncNow({ silent: true, direction: 'push' }).catch(() => {});
    }
  });

  // Register Service Worker for PWA & offline reading
  if ('serviceWorker' in navigator && window.location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.warn('[sw] registration skipped:', err);
    });
  }
}

bootstrap();
