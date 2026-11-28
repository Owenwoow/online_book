// UI Drawers, Modals, TOC, Bookmarks/Notes, Search, Settings, Sync Panel & Book Info

import { FONT_FAMILIES, THEME_COLORS } from './store.js';
import { renderQrSvg } from './qrcode.js';

export class UIController {
  constructor({ store, book, reader, sync, tts, onOpenChapter }) {
    this.store = store;
    this.book = book;
    this.reader = reader;
    this.sync = sync;
    this.tts = tts;
    this.onOpenChapter = onOpenChapter;

    this.appEl = document.getElementById('app');
    this.backdrop = document.getElementById('backdrop');
    this.activeOverlay = null;
    this.tocReversed = false;
    this.tocFilter = '';
    this.bmFilter = 'all';
    this.collapsedVolumes = new Set();
    this.tocInitialized = false;

    // Active paragraph for popover / note editor
    this.selectedParaIdx = null;
    this.selectedParaEl = null;

    // AbortControllers for cancelable search & offline cache
    this.searchAbort = null;
    this.cacheAbort = null;
    this.pendingConflictProgress = null;

    this.bindCoreUI();
    this.bindTocUI();
    this.bindSettingsUI();
    this.bindSearchUI();
    this.bindSyncUI();
    this.bindInfoAndOfflineUI();
    this.bindParaPopoverAndNoteUI();
  }

  // --- Toast ---
  toast(message, duration = 2600) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, duration);
  }

  // --- Chrome visibility (immersive mode) ---
  setChromeHidden(hidden) {
    this.appEl.classList.toggle('chrome-hidden', hidden);
    if (hidden) this.hideParaPopover();
  }

  toggleChrome() {
    this.setChromeHidden(!this.appEl.classList.contains('chrome-hidden'));
  }

  // --- Drawers & Modals ---
  openOverlay(id) {
    this.hideParaPopover();
    const isPinnedToc = id === 'drawer-toc' && this.isTocPinned();
    if (!isPinnedToc && this.activeOverlay && this.activeOverlay !== id) {
      this.closeOverlay(this.activeOverlay, { keepBackdrop: true });
    }

    const el = document.getElementById(id);
    if (!el) return;
    el.hidden = false;

    if (!isPinnedToc) {
      this.activeOverlay = id;
      this.backdrop.hidden = false;
    }

    if (id === 'drawer-toc') {
      const curVol = this.reader.currentChapter?.volumeIndex;
      if (curVol !== undefined) this.collapsedVolumes.delete(curVol);
      this.renderToc({ preserveScroll: false });
      this.renderBookmarksAndNotes();
      this.renderHistory();
      requestAnimationFrame(() => this.scrollTocToCurrent());
    } else if (id === 'drawer-settings') {
      this.syncSettingsControls();
    } else if (id === 'modal-sync') {
      this.populateSyncForm();
    } else if (id === 'modal-info') {
      this.renderBookInfoModal();
    } else if (id === 'modal-search') {
      setTimeout(() => document.getElementById('search-query-input')?.focus(), 40);
    }
  }

  closeOverlay(id = this.activeOverlay, { keepBackdrop = false } = {}) {
    if (!id) return;
    if (id === 'drawer-toc' && this.isTocPinned()) return;
    const el = document.getElementById(id);
    if (el) el.hidden = true;
    if (this.activeOverlay === id) this.activeOverlay = null;
    if (!keepBackdrop && !this.activeOverlay) {
      this.backdrop.hidden = true;
    }
  }

  closeAllOverlays() {
    this.hideParaPopover();
    for (const id of ['drawer-toc', 'drawer-settings', 'modal-search', 'modal-sync', 'modal-info', 'modal-note']) {
      if (id === 'drawer-toc' && this.isTocPinned()) continue;
      const el = document.getElementById(id);
      if (el) el.hidden = true;
    }
    this.activeOverlay = null;
    this.backdrop.hidden = true;
  }

  isTocPinned() {
    return window.innerWidth >= 1200 && this.store.state.settings.tocPinned;
  }

  applyTocPinnedState() {
    const pinned = this.isTocPinned();
    this.appEl.classList.toggle('toc-pinned', pinned);
    const tocEl = document.getElementById('drawer-toc');
    const pinBtn = document.getElementById('btn-pin-toc');
    if (pinBtn) pinBtn.classList.toggle('active', pinned);
    if (pinned) {
      tocEl.hidden = false;
      this.renderToc();
      if (this.activeOverlay === 'drawer-toc') {
        this.activeOverlay = null;
        this.backdrop.hidden = true;
      }
    } else if (this.activeOverlay !== 'drawer-toc') {
      tocEl.hidden = true;
    }
  }

  // --- Apply Typography & Theme to DOM ---
  applySettings() {
    const s = this.store.state.settings;
    const html = document.documentElement;

    // Resolve effective theme
    let theme = s.theme;
    if (s.followSystem && window.matchMedia) {
      const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      theme = dark ? (s.lastDarkTheme || 'dark') : (s.lastLightTheme || 'paper');
    }
    html.dataset.theme = theme;
    html.dataset.mode = s.mode;
    html.dataset.cols = String(s.paginatedCols || 1);

    const themeColorMeta = document.getElementById('meta-theme-color');
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', THEME_COLORS[theme] || '#f6f1e6');
    }

    const rootStyle = html.style;
    rootStyle.setProperty('--reader-font-family', FONT_FAMILIES[s.fontFamily] || FONT_FAMILIES.serif);
    rootStyle.setProperty('--reader-font-size', `${s.fontSize}px`);
    rootStyle.setProperty('--reader-line-height', String(s.lineHeight));
    rootStyle.setProperty('--reader-para-spacing', `${s.paraSpacing}em`);
    rootStyle.setProperty('--reader-max-width', `${s.maxWidth}px`);
    rootStyle.setProperty('--reader-indent', s.indent ? '2em' : '0');
    rootStyle.setProperty('--reader-text-align', s.justify ? 'justify' : 'left');

    const footer = document.getElementById('reading-footer');
    if (footer) footer.hidden = !s.showFooter;

    const dockModeLabel = document.getElementById('dock-mode-label');
    if (dockModeLabel) dockModeLabel.textContent = s.mode === 'paginated' ? '翻页' : '滚动';

    const isDark = theme === 'dark' || theme === 'oled';
    const quickIcon = document.getElementById('icon-theme-quick');
    if (quickIcon) {
      quickIcon.innerHTML = isDark
        ? '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>'
        : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
    }

    this.applyTocPinnedState();
    this.syncSettingsControls();
    this.reader.refreshTypography();
  }

  updateChapterChrome(chapter) {
    const meta = this.book.meta;
    document.title = `${chapter.title} - ${meta.title}`;
    const subEl = document.getElementById('header-chapter-title');
    if (subEl) subEl.textContent = `${chapter.volumeTitle} · ${chapter.title}`;

    // Chapter slider
    const slider = document.getElementById('chapter-slider');
    if (slider) {
      slider.max = String(meta.totalChapters - 1);
      slider.value = String(chapter.index);
    }

    // End navigation cards
    const prevBtn = document.getElementById('btn-prev-chapter-end');
    const nextBtn = document.getElementById('btn-next-chapter-end');
    const prevLbl = document.getElementById('prev-chapter-label');
    const nextLbl = document.getElementById('next-chapter-label');

    if (chapter.index > 0) {
      prevBtn.disabled = false;
      prevLbl.textContent = meta.toc[chapter.index - 1][0];
    } else {
      prevBtn.disabled = true;
      prevLbl.textContent = '已是第一章';
    }

    if (chapter.index < meta.totalChapters - 1) {
      nextBtn.disabled = false;
      nextLbl.textContent = meta.toc[chapter.index + 1][0];
    } else {
      nextBtn.disabled = true;
      nextLbl.textContent = '已是最新章';
    }

    this.updateBookmarkIcon(chapter.index);
    if (!document.getElementById('drawer-toc').hidden) {
      this.renderToc();
    }
  }

  updateBookmarkIcon(chapterIndex) {
    const btn = document.getElementById('btn-bookmark');
    const svg = document.getElementById('icon-bookmark');
    const marked = this.store.isChapterBookmarked(chapterIndex);
    btn?.classList.toggle('active', marked);
    if (svg) svg.setAttribute('fill', marked ? 'currentColor' : 'none');
  }

  // --- Core Navigation & Buttons ---
  bindCoreUI() {
    this.backdrop.addEventListener('click', () => this.closeAllOverlays());
    document.querySelectorAll('.drawer-close').forEach((btn) => {
      btn.addEventListener('click', () => this.closeOverlay(btn.dataset.close));
    });

    document.getElementById('btn-toc')?.addEventListener('click', () => {
      if (this.isTocPinned()) {
        this.store.updateSettings({ tocPinned: false });
        this.applyTocPinnedState();
      } else {
        this.openOverlay('drawer-toc');
      }
    });

    document.getElementById('btn-pin-toc')?.addEventListener('click', () => {
      this.store.updateSettings({ tocPinned: !this.store.state.settings.tocPinned });
      this.applyTocPinnedState();
      this.reader.refreshTypography();
    });

    document.getElementById('btn-book-info')?.addEventListener('click', () => this.openOverlay('modal-info'));
    document.getElementById('btn-search')?.addEventListener('click', () => this.openOverlay('modal-search'));
    document.getElementById('btn-sync')?.addEventListener('click', () => this.openOverlay('modal-sync'));
    document.getElementById('btn-settings')?.addEventListener('click', () => this.openOverlay('drawer-settings'));

    document.getElementById('btn-bookmark')?.addEventListener('click', () => {
      const ch = this.reader.currentChapter;
      if (!ch) return;
      const added = this.store.toggleBookmark(ch.index, ch.title);
      this.updateBookmarkIcon(ch.index);
      this.toast(added ? '已添加本章书签' : '已移除本章书签');
      this.sync.scheduleAutoPush(2000);
    });

    document.getElementById('btn-tts')?.addEventListener('click', () => {
      if (this.tts.active) this.tts.stop();
      else this.tts.start();
    });

    document.getElementById('btn-theme-quick')?.addEventListener('click', () => this.toggleDarkModeQuick());

    // Chapter prev/next buttons
    const goPrev = () => {
      const idx = this.reader.currentChapter?.index ?? 0;
      if (idx > 0) this.onOpenChapter(idx - 1);
      else this.toast('已经是第一章了');
    };
    const goNext = () => {
      const idx = this.reader.currentChapter?.index ?? 0;
      if (idx < (this.book.meta?.totalChapters || 1) - 1) this.onOpenChapter(idx + 1);
      else this.toast('已经是最后一章了');
    };

    document.getElementById('btn-prev-ch')?.addEventListener('click', goPrev);
    document.getElementById('btn-next-ch')?.addEventListener('click', goNext);
    document.getElementById('btn-prev-chapter-end')?.addEventListener('click', goPrev);
    document.getElementById('btn-next-chapter-end')?.addEventListener('click', goNext);

    // Chapter slider with live preview tooltip
    const slider = document.getElementById('chapter-slider');
    const tooltip = document.getElementById('slider-tooltip');
    if (slider) {
      slider.addEventListener('input', () => {
        const idx = Number(slider.value);
        const info = this.book.getChapterInfo(idx);
        if (info && tooltip) {
          tooltip.hidden = false;
          tooltip.textContent = `${info.volumeTitle} · ${info.title}`;
        }
      });
      slider.addEventListener('change', () => {
        if (tooltip) tooltip.hidden = true;
        this.onOpenChapter(Number(slider.value));
      });
    }

    // Bottom dock & desktop rail actions
    document.querySelectorAll('.dock-btn, .rail-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.action;
        if (act === 'toc') this.openOverlay('drawer-toc');
        else if (act === 'settings') this.openOverlay('drawer-settings');
        else if (act === 'sync') this.openOverlay('modal-sync');
        else if (act === 'tts') {
          if (this.tts.active) this.tts.stop();
          else this.tts.start();
        } else if (act === 'mode') {
          const nextMode = this.reader.mode === 'scroll' ? 'paginated' : 'scroll';
          this.reader.switchMode(nextMode);
          this.applySettings();
          this.toast(nextMode === 'paginated' ? '已切换至左右翻页模式' : '已切换至上下滚动模式');
        } else if (act === 'prev') {
          if (this.reader.mode === 'paginated') this.reader.prevPage();
          else goPrev();
        } else if (act === 'next') {
          if (this.reader.mode === 'paginated') this.reader.nextPage();
          else goNext();
        } else if (act === 'top') {
          if (this.reader.mode === 'paginated') this.reader.goToPage(0);
          else this.reader.scrollViewport.scrollTo({ top: 0, behavior: 'smooth' });
        }
      });
    });

    // Conflict banner buttons
    document.getElementById('btn-conflict-accept')?.addEventListener('click', () => {
      const p = this.pendingConflictProgress;
      document.getElementById('sync-conflict-banner').hidden = true;
      this.pendingConflictProgress = null;
      if (p) {
        this.store.updateProgress(p.chapterIndex, p.paragraphIndex || 0, p.paragraphOffsetRatio || 0, {
          silentSync: true,
        });
        this.onOpenChapter(p.chapterIndex, {
          paragraphIndex: p.paragraphIndex || 0,
          offsetRatio: p.paragraphOffsetRatio || 0,
        });
        this.toast('已跳转至云端最新进度');
      }
    });

    document.getElementById('btn-conflict-dismiss')?.addEventListener('click', () => {
      document.getElementById('sync-conflict-banner').hidden = true;
      this.pendingConflictProgress = null;
      // Push local progress as authoritative
      const ch = this.reader.currentChapter;
      if (ch) {
        const pos = this.reader.mode === 'paginated'
          ? { paragraphIndex: this.reader.measurePaginatedParagraph(), offsetRatio: 0 }
          : this.reader.measureScrollParagraph();
        this.store.updateProgress(ch.index, pos.paragraphIndex, pos.offsetRatio);
        this.sync.scheduleAutoPush(1500);
      }
    });
  }

  toggleDarkModeQuick() {
    const cur = document.documentElement.dataset.theme;
    const isDark = cur === 'dark' || cur === 'oled';
    const s = this.store.state.settings;
    const nextTheme = isDark ? (s.lastLightTheme || 'paper') : (s.lastDarkTheme || 'dark');
    this.store.updateSettings({ theme: nextTheme, followSystem: false });
    this.applySettings();
  }

  showRemoteProgressConflict(remoteProgress) {
    const info = this.book.getChapterInfo(remoteProgress.chapterIndex);
    if (!info) return;
    this.pendingConflictProgress = remoteProgress;
    const banner = document.getElementById('sync-conflict-banner');
    const desc = document.getElementById('conflict-desc');
    const fromDev = remoteProgress.device ? `来自 ${remoteProgress.device}` : '来自云端';
    desc.textContent = `${fromDev}：${info.volumeTitle} · ${info.title}`;
    banner.hidden = false;
  }

  // --- TOC, Bookmarks & History ---
  bindTocUI() {
    document.querySelectorAll('[data-toc-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.tocTab;
        document.querySelectorAll('[data-toc-tab]').forEach((t) => {
          t.classList.toggle('active', t === tab);
          t.setAttribute('aria-selected', String(t === tab));
        });
        ['chapters', 'bookmarks', 'history'].forEach((name) => {
          const panel = document.getElementById(`toc-panel-${name}`);
          if (panel) panel.hidden = name !== target;
        });
        if (target === 'bookmarks') this.renderBookmarksAndNotes();
        if (target === 'history') this.renderHistory();
      });
    });

    const filterInput = document.getElementById('toc-filter-input');
    filterInput?.addEventListener('input', () => {
      this.tocFilter = filterInput.value.trim().toLowerCase();
      this.renderToc();
    });

    document.getElementById('btn-toc-locate')?.addEventListener('click', () => {
      if (this.tocFilter) {
        this.tocFilter = '';
        if (filterInput) filterInput.value = '';
        this.renderToc();
      }
      const curVol = this.reader.currentChapter?.volumeIndex;
      if (curVol !== undefined) this.collapsedVolumes.delete(curVol);
      this.renderToc();
      requestAnimationFrame(() => this.scrollTocToCurrent());
    });

    const revBtn = document.getElementById('btn-toc-reverse');
    revBtn?.addEventListener('click', () => {
      this.tocReversed = !this.tocReversed;
      revBtn.textContent = this.tocReversed ? '倒序' : '正序';
      this.renderToc({ preserveScroll: false });
    });

    document.getElementById('btn-toc-toggle-all')?.addEventListener('click', () => {
      const meta = this.book.meta;
      if (!meta) return;
      const anyCollapsed = meta.volumes.some((v) => this.collapsedVolumes.has(v.index));
      if (anyCollapsed) {
        this.collapsedVolumes.clear();
      } else {
        const curVol = this.reader.currentChapter?.volumeIndex ?? 0;
        meta.volumes.forEach((v) => {
          if (v.index !== curVol) this.collapsedVolumes.add(v.index);
        });
      }
      this.renderToc({ preserveScroll: true });
    });

    document.getElementById('toc-vol-pills')?.addEventListener('click', (e) => {
      const pill = e.target.closest('.toc-vol-pill');
      if (!pill) return;
      const vIdx = Number(pill.dataset.vidx);
      if (this.tocFilter) {
        this.tocFilter = '';
        if (filterInput) filterInput.value = '';
      }
      // Expand target volume and scroll cleanly to its header (shows 第1节 right below)
      this.collapsedVolumes.delete(vIdx);
      this.renderToc({ preserveScroll: false });
      requestAnimationFrame(() => {
        const header = document.querySelector(`#toc-list .toc-volume-header[data-vidx="${vIdx}"]`);
        const listEl = document.getElementById('toc-list');
        if (header && listEl) {
          const group = header.closest('.toc-volume-group');
          if (group) listEl.scrollTo({ top: group.offsetTop, behavior: 'smooth' });
        }
      });
    });

    document.querySelectorAll('[data-bm-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.bmFilter = btn.dataset.bmFilter;
        document.querySelectorAll('[data-bm-filter]').forEach((b) => b.classList.toggle('active', b === btn));
        this.renderBookmarksAndNotes();
      });
    });

    // Event delegation for TOC clicks
    document.getElementById('toc-list')?.addEventListener('click', (e) => {
      const volBtn = e.target.closest('.toc-volume-header');
      if (volBtn) {
        const vIdx = Number(volBtn.dataset.vidx);
        const wasCollapsed = this.collapsedVolumes.has(vIdx);
        if (wasCollapsed) this.collapsedVolumes.delete(vIdx);
        else this.collapsedVolumes.add(vIdx);
        this.renderToc({ preserveScroll: !wasCollapsed });
        if (wasCollapsed) {
          requestAnimationFrame(() => {
            const listEl = document.getElementById('toc-list');
            const group = document.querySelector(`#toc-list .toc-volume-group[data-vidx="${vIdx}"]`);
            if (group && listEl) listEl.scrollTo({ top: group.offsetTop, behavior: 'smooth' });
          });
        }
        return;
      }

      const chBtn = e.target.closest('.toc-chapter-item');
      if (chBtn) {
        const chIdx = Number(chBtn.dataset.cidx);
        this.onOpenChapter(chIdx);
        if (!this.isTocPinned()) this.closeOverlay('drawer-toc');
      }
    });
  }

  renderToc({ preserveScroll = true } = {}) {
    const meta = this.book.meta;
    if (!meta) return;

    const listEl = document.getElementById('toc-list');
    const prevScrollTop = preserveScroll ? listEl.scrollTop : 0;
    const statsTextEl = document.getElementById('toc-stats-text');
    const toggleAllBtn = document.getElementById('btn-toc-toggle-all');
    const pillsEl = document.getElementById('toc-vol-pills');

    const currentIdx = this.reader.currentChapter?.index ?? this.store.state.progress.chapterIndex ?? 0;
    const currentVolIdx = meta.toc[currentIdx]?.[1] ?? 0;
    const readSet = new Set(this.store.state.stats.readChapters || []);

    // On first open, expand only the current volume so TOC is clean, scannable, and snappy
    if (!this.tocInitialized) {
      this.tocInitialized = true;
      meta.volumes.forEach((v) => {
        if (v.index !== currentVolIdx) this.collapsedVolumes.add(v.index);
      });
    }

    if (statsTextEl) {
      statsTextEl.textContent = `共 ${meta.volumes.length} 卷 · ${meta.totalChapters} 节 · 已读 ${readSet.size} 节`;
    }

    const anyCollapsed = meta.volumes.some((v) => this.collapsedVolumes.has(v.index));
    if (toggleAllBtn) {
      toggleAllBtn.textContent = anyCollapsed ? '展开全部' : '仅展当前卷';
    }

    // Quick-jump volume pills
    if (pillsEl) {
      pillsEl.innerHTML = meta.volumes
        .map((v) => {
          const shortLabel = v.title.split(/[：:]/)[0];
          const isCur = v.index === currentVolIdx;
          return `<button class="toc-vol-pill${isCur ? ' active' : ''}" data-vidx="${v.index}" title="${escapeHtml(v.title)}">${escapeHtml(shortLabel)}</button>`;
        })
        .join('');
    }

    const q = this.tocFilter;
    const vols = this.tocReversed ? [...meta.volumes].reverse() : meta.volumes;
    const frag = document.createDocumentFragment();

    for (const vol of vols) {
      const start = vol.startChapter;
      const end = start + vol.chapterCount - 1;

      const indices = [];
      for (let i = start; i <= end; i++) {
        if (!q || meta.toc[i][0].toLowerCase().includes(q) || String(i + 1) === q) {
          indices.push(i);
        }
      }
      if (q && indices.length === 0) continue;
      if (this.tocReversed) indices.reverse();

      const group = document.createElement('div');
      group.className = 'toc-volume-group';
      group.dataset.vidx = String(vol.index);

      const collapsed = !q && this.collapsedVolumes.has(vol.index);
      const isCurVol = vol.index === currentVolIdx;
      const header = document.createElement('button');
      header.className = `toc-volume-header${collapsed ? ' collapsed' : ''}`;
      header.dataset.vidx = String(vol.index);
      header.innerHTML = `
        <span class="toc-vol-title-wrap">
          <span class="toc-vol-arrow">${collapsed ? '▸' : '▾'}</span>
          <span class="toc-vol-name">${escapeHtml(vol.title)}</span>
          ${isCurVol ? '<span class="toc-vol-badge">当前</span>' : ''}
        </span>
        <span class="toc-vol-meta">${indices.length} 节</span>
      `;
      group.appendChild(header);

      if (!collapsed) {
        const inner = document.createDocumentFragment();
        for (const idx of indices) {
          const [title, , words] = meta.toc[idx];
          const btn = document.createElement('button');
          btn.className = 'toc-chapter-item';
          if (idx === currentIdx) btn.classList.add('current');
          else if (readSet.has(idx)) btn.classList.add('read');
          btn.dataset.cidx = String(idx);
          btn.innerHTML = `<span class="toc-ch-title">${escapeHtml(title)}</span><span class="toc-ch-words">${words}字</span>`;
          inner.appendChild(btn);
        }
        group.appendChild(inner);
      }

      frag.appendChild(group);
    }

    listEl.innerHTML = '';
    if (!frag.childNodes.length) {
      listEl.innerHTML = '<div class="empty-state">没有匹配的章节</div>';
    } else {
      listEl.appendChild(frag);
      if (preserveScroll) {
        listEl.scrollTop = prevScrollTop;
      }
    }
  }

  scrollTocToCurrent() {
    const active = document.querySelector('#toc-list .toc-chapter-item.current');
    if (active) active.scrollIntoView({ block: 'center', behavior: 'instant' });
  }

  renderBookmarksAndNotes() {
    const container = document.getElementById('bookmarks-list');
    if (!container) return;

    const items = [];
    if (this.bmFilter === 'all' || this.bmFilter === 'bookmark') {
      for (const b of this.store.getActiveBookmarks()) {
        items.push({ kind: 'bookmark', updatedAt: b.updatedAt || b.createdAt || 0, data: b });
      }
    }
    if (this.bmFilter === 'all' || this.bmFilter === 'highlight') {
      for (const h of this.store.getActiveHighlights()) {
        items.push({ kind: 'highlight', updatedAt: h.updatedAt || h.createdAt || 0, data: h });
      }
    }
    items.sort((a, b) => b.updatedAt - a.updatedAt);

    if (!items.length) {
      container.innerHTML =
        '<div class="empty-state">暂无书签或划线笔记。<br/>阅读时点击任意段落即可划线、记笔记，或点击顶部书签图标收藏章节。</div>';
      return;
    }

    container.innerHTML = '';
    for (const item of items) {
      const card = document.createElement('div');
      card.className = 'bm-card';

      if (item.kind === 'bookmark') {
        const b = item.data;
        card.innerHTML = `
          <div class="bm-card-top">
            <span class="bm-chapter-title">🔖 ${escapeHtml(b.title)}</span>
            <button class="text-btn danger" data-del-bm="${b.id}">删除</button>
          </div>
          <div class="bm-meta"><span>章节书签</span><span>${formatTime(b.updatedAt)}</span></div>
        `;
        card.addEventListener('click', (e) => {
          if (e.target.closest('[data-del-bm]')) {
            e.stopPropagation();
            this.store.removeBookmark(b.id);
            this.updateBookmarkIcon(this.reader.currentChapter?.index ?? 0);
            this.renderBookmarksAndNotes();
            this.sync.scheduleAutoPush(2000);
            return;
          }
          this.onOpenChapter(b.chapterIndex);
          if (!this.isTocPinned()) this.closeOverlay('drawer-toc');
        });
      } else {
        const h = item.data;
        const info = this.book.getChapterInfo(h.chapterIndex);
        card.innerHTML = `
          <div class="bm-card-top">
            <span class="bm-chapter-title">✎ ${escapeHtml(info?.title || `第 ${h.chapterIndex + 1} 节`)}</span>
            <button class="text-btn danger" data-del-hl="${h.id}">删除</button>
          </div>
          <div class="bm-snippet">${escapeHtml(h.textPreview || '')}</div>
          ${h.note ? `<div class="bm-note">${escapeHtml(h.note)}</div>` : ''}
          <div class="bm-meta"><span>第 ${(h.paragraphIndex || 0) + 1} 段</span><span>${formatTime(h.updatedAt)}</span></div>
        `;
        card.addEventListener('click', (e) => {
          if (e.target.closest('[data-del-hl]')) {
            e.stopPropagation();
            this.store.removeHighlight(h.id);
            this.reader.refreshHighlightsInDOM();
            this.renderBookmarksAndNotes();
            this.sync.scheduleAutoPush(2000);
            return;
          }
          this.onOpenChapter(h.chapterIndex, { paragraphIndex: h.paragraphIndex || 0, flashParagraph: true });
          if (!this.isTocPinned()) this.closeOverlay('drawer-toc');
        });
      }
      container.appendChild(card);
    }
  }

  renderHistory() {
    const container = document.getElementById('history-list');
    if (!container) return;
    const list = this.store.state.history || [];
    if (!list.length) {
      container.innerHTML = '<div class="empty-state">暂无阅读历史</div>';
      return;
    }
    container.innerHTML = '';
    for (const h of list) {
      const info = this.book.getChapterInfo(h.chapterIndex);
      const card = document.createElement('div');
      card.className = 'bm-card';
      card.innerHTML = `
        <div class="bm-card-top">
          <span class="bm-chapter-title">${escapeHtml(h.title || info?.title || '')}</span>
        </div>
        <div class="bm-meta">
          <span>${escapeHtml(info?.volumeTitle || '')}</span>
          <span>${formatTime(h.visitedAt)}</span>
        </div>
      `;
      card.addEventListener('click', () => {
        this.onOpenChapter(h.chapterIndex);
        if (!this.isTocPinned()) this.closeOverlay('drawer-toc');
      });
      container.appendChild(card);
    }
  }

  // --- Paragraph Popover & Note Modal ---
  bindParaPopoverAndNoteUI() {
    const pop = document.getElementById('para-popover');
    if (!pop) return;

    pop.querySelectorAll('[data-hl-color]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.selectedParaIdx === null || !this.reader.currentChapter) return;
        const color = btn.dataset.hlColor === 'none' ? '' : btn.dataset.hlColor;
        const text = this.reader.currentChapter.paragraphs[this.selectedParaIdx] || '';
        this.store.upsertHighlight(this.reader.currentChapter.index, this.selectedParaIdx, {
          color,
          textPreview: text,
        });
        this.reader.refreshHighlightsInDOM();
        this.hideParaPopover();
        this.sync.scheduleAutoPush(2000);
      });
    });

    pop.querySelectorAll('[data-para-action]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (this.selectedParaIdx === null || !this.reader.currentChapter) return;
        const act = btn.dataset.paraAction;
        const text = this.reader.currentChapter.paragraphs[this.selectedParaIdx] || '';
        if (act === 'copy') {
          try {
            await navigator.clipboard.writeText(text);
            this.toast('已复制段落内容');
          } catch {
            this.toast('复制失败，请手动选择复制');
          }
          this.hideParaPopover();
        } else if (act === 'tts') {
          const pIdx = this.selectedParaIdx;
          this.hideParaPopover();
          this.tts.start(pIdx);
        } else if (act === 'note') {
          const pIdx = this.selectedParaIdx;
          this.hideParaPopover();
          this.openNoteModal(pIdx);
        }
      });
    });

    document.getElementById('btn-save-note')?.addEventListener('click', () => {
      if (this.selectedParaIdx === null || !this.reader.currentChapter) return;
      const note = document.getElementById('note-textarea').value.trim();
      const text = this.reader.currentChapter.paragraphs[this.selectedParaIdx] || '';
      const existing = this.store.getChapterHighlights(this.reader.currentChapter.index).get(this.selectedParaIdx);
      this.store.upsertHighlight(this.reader.currentChapter.index, this.selectedParaIdx, {
        color: existing?.color || (note ? 'gold' : ''),
        note,
        textPreview: text,
      });
      this.reader.refreshHighlightsInDOM();
      this.closeOverlay('modal-note');
      this.toast(note ? '笔记已保存' : '已清除笔记');
      this.sync.scheduleAutoPush(2000);
    });

    document.getElementById('btn-delete-note')?.addEventListener('click', () => {
      if (this.selectedParaIdx === null || !this.reader.currentChapter) return;
      this.store.upsertHighlight(this.reader.currentChapter.index, this.selectedParaIdx, { note: '' });
      this.reader.refreshHighlightsInDOM();
      this.closeOverlay('modal-note');
      this.toast('已删除笔记');
      this.sync.scheduleAutoPush(2000);
    });
  }

  handleParagraphClick(pIdx, pEl, { openNote = false, clientX = 0, clientY = 0 } = {}) {
    if (openNote) {
      this.selectedParaIdx = pIdx;
      this.openNoteModal(pIdx);
      return;
    }

    // Clicking the already selected paragraph toggles chrome & dismisses popover
    if (this.selectedParaEl === pEl && !document.getElementById('para-popover').hidden) {
      this.hideParaPopover();
      this.toggleChrome();
      return;
    }

    this.hideParaPopover();
    this.selectedParaIdx = pIdx;
    this.selectedParaEl = pEl;
    pEl.classList.add('selected');

    const pop = document.getElementById('para-popover');
    pop.hidden = false;

    const rect = pEl.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const x = Math.max(12, Math.min(window.innerWidth - popRect.width - 12, (clientX || rect.left + rect.width / 2) - popRect.width / 2));
    let y = (clientY || rect.top) - popRect.height - 14;
    if (y < 64) y = Math.min(window.innerHeight - popRect.height - 20, (clientY || rect.bottom) + 14);
    pop.style.left = `${x}px`;
    pop.style.top = `${y}px`;
  }

  hideParaPopover() {
    const pop = document.getElementById('para-popover');
    if (pop) pop.hidden = true;
    if (this.selectedParaEl) {
      this.selectedParaEl.classList.remove('selected');
      this.selectedParaEl = null;
    }
  }

  openNoteModal(pIdx) {
    const ch = this.reader.currentChapter;
    if (!ch) return;
    this.selectedParaIdx = pIdx;
    const text = ch.paragraphs[pIdx] || '';
    const existing = this.store.getChapterHighlights(ch.index).get(pIdx);
    document.getElementById('note-quote').textContent = text;
    document.getElementById('note-textarea').value = existing?.note || '';
    this.openOverlay('modal-note');
    setTimeout(() => document.getElementById('note-textarea')?.focus(), 40);
  }

  // --- Settings Drawer ---
  bindSettingsUI() {
    document.querySelectorAll('[data-theme-val]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = btn.dataset.themeVal;
        const isDark = val === 'dark' || val === 'oled';
        this.store.updateSettings({
          theme: val,
          followSystem: false,
          ...(isDark ? { lastDarkTheme: val } : { lastLightTheme: val }),
        });
        this.applySettings();
      });
    });

    document.getElementById('opt-follow-system')?.addEventListener('change', (e) => {
      this.store.updateSettings({ followSystem: e.target.checked });
      this.applySettings();
    });

    document.querySelectorAll('[data-mode-val]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.modeVal;
        if (mode !== this.reader.mode) {
          this.reader.switchMode(mode);
          this.applySettings();
        }
      });
    });

    document.querySelectorAll('[data-cols-val]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.store.updateSettings({ paginatedCols: Number(btn.dataset.colsVal) });
        this.applySettings();
      });
    });

    document.querySelectorAll('[data-font-val]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.store.updateSettings({ fontFamily: btn.dataset.fontVal });
        this.applySettings();
      });
    });

    const sizeSlider = document.getElementById('opt-font-size');
    sizeSlider?.addEventListener('input', () => {
      this.store.updateSettings({ fontSize: Number(sizeSlider.value) });
      this.applySettings();
    });

    document.getElementById('btn-font-dec')?.addEventListener('click', () => {
      const next = Math.max(14, (this.store.state.settings.fontSize || 19) - 1);
      this.store.updateSettings({ fontSize: next });
      this.applySettings();
    });
    document.getElementById('btn-font-inc')?.addEventListener('click', () => {
      const next = Math.min(32, (this.store.state.settings.fontSize || 19) + 1);
      this.store.updateSettings({ fontSize: next });
      this.applySettings();
    });

    const lhSlider = document.getElementById('opt-line-height');
    lhSlider?.addEventListener('input', () => {
      this.store.updateSettings({ lineHeight: Number(lhSlider.value) });
      this.applySettings();
    });

    const psSlider = document.getElementById('opt-para-spacing');
    psSlider?.addEventListener('input', () => {
      this.store.updateSettings({ paraSpacing: Number(psSlider.value) });
      this.applySettings();
    });

    const mwSlider = document.getElementById('opt-max-width');
    mwSlider?.addEventListener('input', () => {
      this.store.updateSettings({ maxWidth: Number(mwSlider.value) });
      this.applySettings();
    });

    document.getElementById('opt-indent')?.addEventListener('change', (e) => {
      this.store.updateSettings({ indent: e.target.checked });
      this.applySettings();
    });
    document.getElementById('opt-justify')?.addEventListener('change', (e) => {
      this.store.updateSettings({ justify: e.target.checked });
      this.applySettings();
    });
    document.getElementById('opt-show-footer')?.addEventListener('change', (e) => {
      this.store.updateSettings({ showFooter: e.target.checked });
      this.applySettings();
    });

    document.getElementById('btn-open-offline')?.addEventListener('click', () => {
      this.openOverlay('modal-info');
    });

    document.getElementById('btn-reset-settings')?.addEventListener('click', () => {
      const prevMode = this.reader.mode;
      this.store.resetSettings();
      if (this.store.state.settings.mode !== prevMode) {
        this.reader.switchMode(this.store.state.settings.mode);
      }
      this.applySettings();
      this.toast('已恢复默认排版设置');
    });
  }

  syncSettingsControls() {
    const s = this.store.state.settings;
    document.getElementById('opt-follow-system').checked = Boolean(s.followSystem);
    document.querySelectorAll('[data-theme-val]').forEach((b) =>
      b.classList.toggle('active', b.dataset.themeVal === s.theme)
    );
    document.querySelectorAll('[data-mode-val]').forEach((b) =>
      b.classList.toggle('active', b.dataset.modeVal === s.mode)
    );
    document.querySelectorAll('[data-cols-val]').forEach((b) =>
      b.classList.toggle('active', Number(b.dataset.colsVal) === (s.paginatedCols || 1))
    );
    document.getElementById('paginated-cols-row').hidden = s.mode !== 'paginated';
    document.querySelectorAll('[data-font-val]').forEach((b) =>
      b.classList.toggle('active', b.dataset.fontVal === s.fontFamily)
    );

    document.getElementById('opt-font-size').value = String(s.fontSize);
    document.getElementById('val-font-size').textContent = `${s.fontSize}px`;
    document.getElementById('opt-line-height').value = String(s.lineHeight);
    document.getElementById('val-line-height').textContent = String(s.lineHeight);
    document.getElementById('opt-para-spacing').value = String(s.paraSpacing);
    document.getElementById('val-para-spacing').textContent = `${s.paraSpacing}em`;
    document.getElementById('opt-max-width').value = String(s.maxWidth);
    document.getElementById('val-max-width').textContent = `${s.maxWidth}px`;
    document.getElementById('opt-indent').checked = Boolean(s.indent);
    document.getElementById('opt-justify').checked = Boolean(s.justify);
    document.getElementById('opt-show-footer').checked = Boolean(s.showFooter);
  }

  // --- Full-Text & TOC Search Modal ---
  bindSearchUI() {
    const input = document.getElementById('search-query-input');
    const runBtn = document.getElementById('btn-run-search');
    const cancelBtn = document.getElementById('btn-cancel-search');
    const resultsEl = document.getElementById('search-results');
    const progWrap = document.getElementById('search-progress-wrap');
    const progFill = document.getElementById('search-progress-fill');
    const progText = document.getElementById('search-progress-text');

    const runSearch = async () => {
      const q = input.value.trim();
      if (!q) return;

      if (this.searchAbort) this.searchAbort.abort();
      this.searchAbort = new AbortController();

      const scope = document.querySelector('input[name="search-scope"]:checked')?.value || 'toc';
      resultsEl.innerHTML = '';

      if (scope === 'toc') {
        progWrap.hidden = true;
        const matches = this.book.searchToc(q);
        if (!matches.length) {
          resultsEl.innerHTML = '<div class="empty-state">未找到匹配的章节标题，试试切换到「当前卷全文」或「全书全文」搜索。</div>';
          return;
        }
        for (const m of matches) {
          resultsEl.appendChild(this.createSearchResultNode(m, q));
        }
        return;
      }

      progWrap.hidden = false;
      progFill.style.width = '0%';
      progText.textContent = '正在扫描章节分片…';

      const curVol = this.reader.currentChapter?.volumeIndex ?? 0;
      const matches = await this.book.searchFullText(q, {
        scope,
        currentVolumeIndex: curVol,
        signal: this.searchAbort.signal,
        onProgress: (done, total, found) => {
          const pct = Math.round((done / Math.max(1, total)) * 100);
          progFill.style.width = `${pct}%`;
          progText.textContent = `已扫描 ${done}/${total} 分片 · 找到 ${found} 处匹配`;
        },
        onMatch: (match) => {
          resultsEl.appendChild(this.createSearchResultNode(match, q));
        },
      });

      if (!matches.length && !this.searchAbort.signal.aborted) {
        resultsEl.innerHTML = '<div class="empty-state">未找到包含该关键词的段落</div>';
      }
      progText.textContent = `搜索完成，共显示 ${matches.length} 条结果${matches.length >= 200 ? '（已达上限）' : ''}`;
    };

    runBtn?.addEventListener('click', runSearch);
    input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runSearch();
    });
    cancelBtn?.addEventListener('click', () => {
      this.searchAbort?.abort();
      progText.textContent = '已停止搜索';
    });
  }

  createSearchResultNode(match, query) {
    const btn = document.createElement('button');
    btn.className = 'search-result-item';
    btn.innerHTML = `
      <div class="search-result-title">${escapeHtml(match.volumeTitle)} · ${escapeHtml(match.title)}</div>
      <div class="search-result-snippet">${highlightQuery(match.snippet, query)}</div>
    `;
    btn.addEventListener('click', () => {
      this.closeOverlay('modal-search');
      this.onOpenChapter(match.chapterIndex, {
        paragraphIndex: match.paragraphIndex || 0,
        flashParagraph: true,
      });
    });
    return btn;
  }

  // --- GitHub Cloud Sync Modal ---
  bindSyncUI() {
    document.querySelectorAll('[data-sync-tab]').forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.syncTab;
        document.querySelectorAll('[data-sync-tab]').forEach((t) => t.classList.toggle('active', t === tab));
        ['config', 'pair', 'backup'].forEach((name) => {
          const p = document.getElementById(`sync-panel-${name}`);
          if (p) p.hidden = name !== target;
        });
        if (target === 'pair') this.renderPairingPanel();
      });
    });

    document.querySelectorAll('[data-provider]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const provider = btn.dataset.provider;
        this.setProviderFieldsVisible(provider);
      });
    });

    document.getElementById('btn-toggle-token')?.addEventListener('click', (e) => {
      const inp = document.getElementById('sync-token');
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      e.target.textContent = show ? '隐藏' : '显示';
    });

    const readFormToConfig = () => {
      const provider = document.querySelector('#sync-provider-group .seg-option.active')?.dataset.provider || 'gist';
      this.store.saveSyncConfig({
        provider,
        token: document.getElementById('sync-token').value.trim(),
        gistId: document.getElementById('sync-gist-id').value.trim(),
        repoOwner: document.getElementById('sync-repo-owner').value.trim(),
        repoName: document.getElementById('sync-repo-name').value.trim(),
        repoBranch: document.getElementById('sync-repo-branch').value.trim() || 'main',
        repoPath: document.getElementById('sync-repo-path').value.trim() || 'gu-zhen-ren-sync.json',
        deviceName: document.getElementById('sync-device-name').value.trim() || this.store.syncConfig.deviceName,
        autoSync: document.getElementById('sync-auto-enabled').checked,
        syncSettings: document.getElementById('sync-include-settings').checked,
      });
    };

    document.getElementById('btn-sync-save-test')?.addEventListener('click', async () => {
      readFormToConfig();
      try {
        const res = await this.sync.syncNow({ direction: 'both' });
        this.populateSyncForm();
        if (res?.ok) this.toast('GitHub 云同步成功！');
      } catch (err) {
        this.populateSyncForm();
        this.toast(err.message, 3800);
      }
    });

    document.getElementById('btn-sync-pull')?.addEventListener('click', async () => {
      readFormToConfig();
      try {
        const res = await this.sync.syncNow({ direction: 'pull', applyProgressImmediately: false });
        this.populateSyncForm();
        if (res?.ok) this.toast(res.statusText);
      } catch (err) {
        this.toast(err.message, 3600);
      }
    });

    document.getElementById('btn-sync-push')?.addEventListener('click', async () => {
      readFormToConfig();
      try {
        const res = await this.sync.syncNow({ direction: 'push' });
        this.populateSyncForm();
        if (res?.ok) this.toast('已推送至 GitHub 云端');
      } catch (err) {
        this.toast(err.message, 3600);
      }
    });

    document.getElementById('btn-sync-disconnect')?.addEventListener('click', () => {
      this.store.clearSyncConfig();
      this.updateSyncStatusIndicator('idle', '已断开 GitHub 同步');
      this.populateSyncForm();
      this.toast('已清除本地 GitHub 同步配置');
    });

    // Pairing buttons
    document.getElementById('btn-copy-pair-code')?.addEventListener('click', async () => {
      const code = this.sync.buildPairingCode();
      if (!code) return;
      await navigator.clipboard.writeText(code);
      this.toast('已复制配对码，可在手机端粘贴导入');
    });

    document.getElementById('btn-copy-pair-url')?.addEventListener('click', async () => {
      const url = this.sync.buildPairingUrl();
      if (!url) return;
      await navigator.clipboard.writeText(url);
      this.toast('已复制配对链接（含私有 Token，请勿分享给他人）');
    });

    document.getElementById('btn-import-pair')?.addEventListener('click', async () => {
      const raw = document.getElementById('pair-import-input').value.trim();
      try {
        this.sync.importPairingInput(raw);
        document.getElementById('pair-import-input').value = '';
        this.populateSyncForm();
        this.toast('配对配置导入成功，正在同步…');
        await this.sync.syncNow({ direction: 'both', applyProgressImmediately: true });
        this.onOpenChapter(this.store.state.progress.chapterIndex, {
          paragraphIndex: this.store.state.progress.paragraphIndex,
          offsetRatio: this.store.state.progress.paragraphOffsetRatio,
        });
        this.populateSyncForm();
      } catch (err) {
        this.toast(err.message, 3600);
      }
    });

    // Local JSON Backup Export / Import
    document.getElementById('btn-export-json')?.addEventListener('click', () => {
      const payload = this.store.exportSyncPayload(this.book.meta?.bookId);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `gu-zhen-ren-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      this.toast('已导出本地备份文件');
    });

    document.getElementById('input-import-json')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        this.store.mergeRemotePayload(data, { applyProgressImmediately: true });
        this.applySettings();
        this.onOpenChapter(this.store.state.progress.chapterIndex, {
          paragraphIndex: this.store.state.progress.paragraphIndex,
          offsetRatio: this.store.state.progress.paragraphOffsetRatio,
        });
        this.toast('本地备份已导入并合并');
      } catch {
        this.toast('备份文件解析失败，请确认是有效的 JSON 文件');
      }
      e.target.value = '';
    });
  }

  setProviderFieldsVisible(provider) {
    document.querySelectorAll('#sync-provider-group .seg-option').forEach((b) =>
      b.classList.toggle('active', b.dataset.provider === provider)
    );
    document.getElementById('sync-gist-fields').hidden = provider !== 'gist';
    document.getElementById('sync-repo-fields').hidden = provider !== 'repo';
    const hint = document.getElementById('sync-token-hint');
    if (hint) {
      hint.innerHTML =
        provider === 'gist'
          ? '前往 <a href="https://github.com/settings/tokens/new?scopes=gist&description=GuZhenRen-Reader-Sync" target="_blank" rel="noopener">GitHub 生成 Classic Token</a>，仅勾选 <code>gist</code> 权限即可。'
          : '前往 <a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">GitHub 生成 Fine-grained Token</a>，仅授权目标私有仓库的 <code>Contents: Read and write</code> 权限。';
    }
  }

  populateSyncForm() {
    const c = this.store.syncConfig;
    this.setProviderFieldsVisible(c.provider || 'gist');
    document.getElementById('sync-token').value = c.token || '';
    document.getElementById('sync-gist-id').value = c.gistId || '';
    document.getElementById('sync-repo-owner').value = c.repoOwner || '';
    document.getElementById('sync-repo-name').value = c.repoName || '';
    document.getElementById('sync-repo-branch').value = c.repoBranch || 'main';
    document.getElementById('sync-repo-path').value = c.repoPath || 'gu-zhen-ren-sync.json';
    document.getElementById('sync-device-name').value = c.deviceName || '';
    document.getElementById('sync-auto-enabled').checked = Boolean(c.autoSync);
    document.getElementById('sync-include-settings').checked = Boolean(c.syncSettings);

    const badge = document.getElementById('sync-badge');
    const configured = this.sync.isConfigured();
    badge.textContent = configured ? (c.provider === 'repo' ? '仓库同步' : 'Gist 已连接') : '未配置';
    badge.className = `status-badge ${configured ? 'ok' : ''}`;

    document.getElementById('sync-detail-msg').textContent =
      c.lastSyncStatus || (configured ? '已配置，点击立即同步' : '尚未配置 GitHub Token');
    document.getElementById('sync-last-time').textContent = c.lastSyncAt ? formatTime(c.lastSyncAt) : '—';

    const linkWrap = document.getElementById('sync-remote-link-wrap');
    const linkEl = document.getElementById('sync-remote-link');
    if (c.lastRemoteUrl) {
      linkWrap.hidden = false;
      linkEl.href = c.lastRemoteUrl;
    } else {
      linkWrap.hidden = true;
    }
  }

  renderPairingPanel() {
    const ready = this.sync.isConfigured();
    document.getElementById('pair-export-empty').hidden = ready;
    document.getElementById('pair-export-ready').hidden = !ready;
    if (!ready) return;

    const qrBox = document.getElementById('pair-qr-svg');
    const pairUrl = this.sync.buildPairingUrl();
    const svg = renderQrSvg(pairUrl);
    if (svg) {
      qrBox.innerHTML = svg;
    } else {
      qrBox.innerHTML = '<div class="muted-text small" style="padding:12px;text-align:center">当前配置较长，请使用下方「复制配对码」传输</div>';
    }
  }

  updateSyncStatusIndicator(state, message) {
    const dot = document.getElementById('sync-status-dot');
    if (dot) dot.dataset.state = state;
    const msgEl = document.getElementById('sync-detail-msg');
    if (msgEl && message) msgEl.textContent = message;
  }

  // --- Book Info, Reading Stats & Offline Cache ---
  bindInfoAndOfflineUI() {
    const progWrap = document.getElementById('offline-progress-wrap');
    const progFill = document.getElementById('offline-progress-fill');
    const progText = document.getElementById('offline-progress-text');

    const startCaching = async (startChunk, endChunk, label) => {
      if (this.cacheAbort) this.cacheAbort.abort();
      this.cacheAbort = new AbortController();
      progWrap.hidden = false;
      progFill.style.width = '0%';
      progText.textContent = `正在缓存${label}…`;

      try {
        await this.book.cacheChunksRange(startChunk, endChunk, {
          signal: this.cacheAbort.signal,
          onProgress: (done, total) => {
            const pct = Math.round((done / Math.max(1, total)) * 100);
            progFill.style.width = `${pct}%`;
            progText.textContent = `正在缓存${label}：${done}/${total} 分片 (${pct}%)`;
          },
        });
        progText.textContent = `${label}缓存完成！断网也可随时阅读。`;
        this.updateOfflineStatusText();
        this.toast(`${label}离线缓存完成`);
      } catch (err) {
        this.toast(err.message);
      }
    };

    document.getElementById('btn-cache-volume')?.addEventListener('click', () => {
      const volIdx = this.reader.currentChapter?.volumeIndex ?? 0;
      const vol = this.book.meta?.volumes?.[volIdx];
      if (!vol) return;
      const s = this.book.getChunkIndexForChapter(vol.startChapter);
      const e = this.book.getChunkIndexForChapter(vol.startChapter + vol.chapterCount - 1);
      startCaching(s, e, `「${vol.title}」`);
    });

    document.getElementById('btn-cache-all')?.addEventListener('click', () => {
      if (!this.book.meta) return;
      startCaching(0, this.book.meta.chunkCount - 1, '全书');
    });

    document.getElementById('btn-cache-clear')?.addEventListener('click', async () => {
      await this.book.clearOfflineCache();
      this.updateOfflineStatusText();
      progWrap.hidden = true;
      this.toast('已清空离线章节缓存');
    });

    document.getElementById('btn-cancel-cache')?.addEventListener('click', () => {
      this.cacheAbort?.abort();
      progText.textContent = '已取消缓存';
      this.updateOfflineStatusText();
    });
  }

  async updateOfflineStatusText() {
    const el = document.getElementById('offline-status-text');
    if (!el) return;
    const { cached, total } = await this.book.getCachedChunkCount();
    el.textContent = `已离线缓存 ${cached} / ${total} 个章节分片（${total ? Math.round((cached / total) * 100) : 0}%）。缓存后断网也可完整畅读。`;
  }

  renderBookInfoModal() {
    const meta = this.book.meta;
    if (!meta) return;

    document.getElementById('info-title').textContent = meta.title;
    document.getElementById('info-meta-line').textContent =
      `作者：${meta.author} · 共 ${meta.volumes.length} 卷 ${meta.totalChapters} 节 · ${(meta.totalWords / 10000).toFixed(1)} 万字`;

    const synEl = document.getElementById('info-synopsis');
    synEl.innerHTML = (meta.synopsis || []).map((line) => `<p>${escapeHtml(line)}</p>`).join('');

    const notesEl = document.getElementById('info-notes');
    notesEl.textContent = (meta.notes || []).join(' ');

    const curIdx = this.reader.currentChapter?.index ?? this.store.state.progress.chapterIndex ?? 0;
    const pct = (((curIdx + 1) / meta.totalChapters) * 100).toFixed(1);
    document.getElementById('stat-progress').textContent = `${pct}%`;
    document.getElementById('stat-read-chapters').textContent = `${this.store.state.stats.readChapters.length} / ${meta.totalChapters}`;

    const totalSecs = this.store.getTotalReadingSeconds();
    document.getElementById('stat-total-time').textContent =
      totalSecs >= 3600
        ? `${(totalSecs / 3600).toFixed(1)} 小时`
        : `${Math.max(0, Math.round(totalSecs / 60))} 分钟`;

    const bmCount = this.store.getActiveBookmarks().length + this.store.getActiveHighlights().length;
    document.getElementById('stat-bookmarks').textContent = String(bmCount);

    this.updateOfflineStatusText();
  }
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function highlightQuery(snippet, query) {
  const safe = escapeHtml(snippet);
  const safeQ = escapeHtml(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return safe.replace(new RegExp(safeQ, 'gi'), (m) => `<mark>${m}</mark>`);
}

function formatTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${mo}-${da} ${h}:${mi}`;
}
