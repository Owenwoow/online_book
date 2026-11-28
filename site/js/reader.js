// Dual-mode Reading Engine: Continuous Scroll Mode + Multi-column Paginated Flip Mode

export class ReaderEngine {
  constructor({ book, store, onPositionChange, onChapterLoaded, onParagraphClick, onToggleChrome }) {
    this.book = book;
    this.store = store;
    this.onPositionChange = onPositionChange;
    this.onChapterLoaded = onChapterLoaded;
    this.onParagraphClick = onParagraphClick;
    this.onToggleChrome = onToggleChrome;

    // DOM elements
    this.stage = document.getElementById('reader-stage');
    this.scrollViewport = document.getElementById('scroll-viewport');
    this.scrollArticle = document.getElementById('scroll-article');
    this.paginatedViewport = document.getElementById('paginated-viewport');
    this.paginatedTrack = document.getElementById('paginated-track');
    this.paginatedArticle = document.getElementById('paginated-article');
    this.loadingOverlay = document.getElementById('loading-overlay');

    this.currentChapter = null;
    this.currentPage = 0;
    this.totalPages = 1;
    this.pageStepPx = 0;
    this.isRendering = false;
    this.scrollTimer = null;

    this.bindEvents();
  }

  get mode() {
    return this.store.state.settings.mode || 'scroll';
  }

  bindEvents() {
    // Scroll position tracking (throttled)
    this.scrollViewport.addEventListener(
      'scroll',
      () => {
        if (this.mode !== 'scroll' || this.isRendering || !this.currentChapter) return;
        this.updateScrollFooter();
        clearTimeout(this.scrollTimer);
        this.scrollTimer = setTimeout(() => {
          const pos = this.measureScrollParagraph();
          this.onPositionChange?.(this.currentChapter.index, pos.paragraphIndex, pos.offsetRatio);
        }, 180);
      },
      { passive: true }
    );

    // Click handling on Scroll Mode (paragraph action vs toggle UI)
    this.scrollArticle.addEventListener('click', (e) => {
      const noteBadge = e.target.closest('.para-note-badge');
      if (noteBadge) {
        e.stopPropagation();
        const pEl = noteBadge.closest('.reader-para');
        if (pEl) this.onParagraphClick?.(Number(pEl.dataset.pidx), pEl, { openNote: true });
        return;
      }

      const sel = window.getSelection()?.toString();
      if (sel && sel.length > 0) return;

      const pEl = e.target.closest('.reader-para');
      if (pEl) {
        this.onParagraphClick?.(Number(pEl.dataset.pidx), pEl, { openNote: false, clientX: e.clientX, clientY: e.clientY });
      } else {
        this.onToggleChrome?.();
      }
    });

    // Click empty margins in scroll viewport toggles chrome
    this.scrollViewport.addEventListener('click', (e) => {
      if (e.target === this.scrollViewport) {
        this.onToggleChrome?.();
      }
    });

    // Paginated Mode tap zones
    this.paginatedViewport.querySelectorAll('.tap-zone').forEach((zone) => {
      zone.addEventListener('click', (e) => {
        e.stopPropagation();
        const action = zone.dataset.tap;
        if (action === 'prev') this.prevPage();
        else if (action === 'next') this.nextPage();
        else if (action === 'toggle-ui') this.onToggleChrome?.();
      });
    });

    // Touch swipe for Paginated Mode
    let touchStartX = 0;
    let touchStartY = 0;
    this.paginatedViewport.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length !== 1) return;
        touchStartX = e.touches[0].clientX;
        touchStartY = e.touches[0].clientY;
      },
      { passive: true }
    );

    this.paginatedViewport.addEventListener(
      'touchend',
      (e) => {
        if (!touchStartX || e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - touchStartX;
        const dy = e.changedTouches[0].clientY - touchStartY;
        touchStartX = 0;
        if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          if (dx < 0) this.nextPage();
          else this.prevPage();
        }
      },
      { passive: true }
    );

    // Recalculate pagination on resize / orientation change
    let resizeTimer = null;
    window.addEventListener('resize', () => {
      if (this.mode !== 'paginated' || !this.currentChapter) return;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const pIdx = this.measurePaginatedParagraph();
        this.layoutPagination();
        this.goToParagraphPaginated(pIdx, { animate: false });
      }, 160);
    });
  }

  async openChapter(chapterIndex, { paragraphIndex = 0, offsetRatio = 0, goToEnd = false, flashParagraph = false } = {}) {
    this.isRendering = true;
    this.loadingOverlay.hidden = false;

    try {
      const chapter = await this.book.getChapter(chapterIndex);
      this.currentChapter = chapter;
      this.renderChapterDOM(chapter);

      if (this.mode === 'paginated') {
        this.scrollViewport.hidden = true;
        this.paginatedViewport.hidden = false;
        this.layoutPagination();
        if (goToEnd) {
          this.goToPage(this.totalPages - 1, { animate: false });
        } else {
          this.goToParagraphPaginated(paragraphIndex, { animate: false });
        }
      } else {
        this.paginatedViewport.hidden = true;
        this.scrollViewport.hidden = false;
        if (goToEnd) {
          this.scrollViewport.scrollTop = this.scrollViewport.scrollHeight;
        } else {
          this.scrollToParagraph(paragraphIndex, offsetRatio, { flash: flashParagraph });
        }
        this.updateScrollFooter();
      }

      this.store.recordHistory(chapter.index, chapter.title);
      this.onChapterLoaded?.(chapter);
      this.onPositionChange?.(chapter.index, paragraphIndex, offsetRatio);
    } finally {
      this.loadingOverlay.hidden = true;
      // Slight delay so initial programmatic scroll doesn't trigger false scroll event
      requestAnimationFrame(() => {
        this.isRendering = false;
      });
    }
  }

  switchMode(newMode) {
    if (!this.currentChapter) return;
    const pos = this.mode === 'paginated'
      ? { paragraphIndex: this.measurePaginatedParagraph(), offsetRatio: 0 }
      : this.measureScrollParagraph();

    this.store.updateSettings({ mode: newMode });
    this.renderChapterDOM(this.currentChapter);

    if (newMode === 'paginated') {
      this.scrollViewport.hidden = true;
      this.paginatedViewport.hidden = false;
      this.onToggleChrome?.(true);
      this.layoutPagination();
      this.goToParagraphPaginated(pos.paragraphIndex, { animate: false });
    } else {
      this.paginatedViewport.hidden = true;
      this.scrollViewport.hidden = false;
      this.scrollToParagraph(pos.paragraphIndex, pos.offsetRatio);
      this.updateScrollFooter();
    }
  }

  refreshTypography() {
    if (!this.currentChapter) return;
    if (this.mode === 'paginated') {
      const pIdx = this.measurePaginatedParagraph();
      requestAnimationFrame(() => {
        this.layoutPagination();
        this.goToParagraphPaginated(pIdx, { animate: false });
      });
    } else {
      this.updateScrollFooter();
    }
  }

  renderChapterDOM(chapter) {
    const target = this.mode === 'paginated' ? this.paginatedArticle : this.scrollArticle;
    const hlMap = this.store.getChapterHighlights(chapter.index);
    const readMinutes = Math.max(1, Math.round(chapter.wordCount / 450));

    const frag = document.createDocumentFragment();

    const header = document.createElement('header');
    header.className = 'chapter-header';
    header.innerHTML = `
      <div class="chapter-volume-tag">${escapeHtml(chapter.volumeTitle)}</div>
      <h1 class="chapter-heading">${escapeHtml(chapter.title)}</h1>
      <div class="chapter-meta-row">
        <span>约 ${chapter.wordCount.toLocaleString()} 字</span>
        <span>预计阅读 ${readMinutes} 分钟</span>
        <span>第 ${chapter.index + 1} / ${this.book.meta.totalChapters} 节</span>
      </div>
    `;
    frag.appendChild(header);

    chapter.paragraphs.forEach((text, idx) => {
      const p = document.createElement('p');
      p.className = 'reader-para';
      p.dataset.pidx = String(idx);
      p.textContent = text;

      const hl = hlMap.get(idx);
      if (hl) {
        if (hl.color) p.dataset.hl = hl.color;
        if (hl.note) {
          const badge = document.createElement('span');
          badge.className = 'para-note-badge';
          badge.title = hl.note;
          badge.textContent = '注';
          p.appendChild(badge);
        }
      }
      frag.appendChild(p);
    });

    target.innerHTML = '';
    target.appendChild(frag);
  }

  refreshHighlightsInDOM() {
    if (!this.currentChapter) return;
    const container = this.mode === 'paginated' ? this.paginatedArticle : this.scrollArticle;
    const hlMap = this.store.getChapterHighlights(this.currentChapter.index);

    container.querySelectorAll('.reader-para').forEach((p) => {
      const idx = Number(p.dataset.pidx);
      const hl = hlMap.get(idx);
      if (hl?.color) p.dataset.hl = hl.color;
      else delete p.dataset.hl;

      const oldBadge = p.querySelector('.para-note-badge');
      if (oldBadge) oldBadge.remove();

      if (hl?.note) {
        const badge = document.createElement('span');
        badge.className = 'para-note-badge';
        badge.title = hl.note;
        badge.textContent = '注';
        p.appendChild(badge);
      }
    });
  }

  // --- Scroll Mode Helpers ---
  scrollToParagraph(paragraphIndex, offsetRatio = 0, { flash = false } = {}) {
    if (paragraphIndex <= 0 && offsetRatio <= 0.01) {
      this.scrollViewport.scrollTop = 0;
      return;
    }
    const pEl = this.scrollArticle.querySelector(`.reader-para[data-pidx="${paragraphIndex}"]`);
    if (!pEl) {
      this.scrollViewport.scrollTop = 0;
      return;
    }
    const topOffset = pEl.offsetTop - 76 + pEl.offsetHeight * (offsetRatio || 0);
    this.scrollViewport.scrollTop = Math.max(0, topOffset);

    if (flash) {
      pEl.classList.remove('search-flash');
      void pEl.offsetWidth;
      pEl.classList.add('search-flash');
    }
  }

  measureScrollParagraph() {
    const scrollTop = this.scrollViewport.scrollTop;
    if (scrollTop < 40) return { paragraphIndex: 0, offsetRatio: 0 };

    const anchorY = scrollTop + 90;
    const paras = this.scrollArticle.querySelectorAll('.reader-para');
    for (let i = 0; i < paras.length; i++) {
      const p = paras[i];
      const bottom = p.offsetTop + p.offsetHeight;
      if (bottom >= anchorY) {
        const ratio = Math.max(0, Math.min(1, (anchorY - p.offsetTop) / Math.max(1, p.offsetHeight)));
        return { paragraphIndex: i, offsetRatio: ratio };
      }
    }
    return { paragraphIndex: Math.max(0, paras.length - 1), offsetRatio: 0 };
  }

  updateScrollFooter() {
    if (!this.currentChapter) return;
    const el = this.scrollViewport;
    const maxScroll = Math.max(1, el.scrollHeight - el.clientHeight);
    const chRatio = Math.min(1, Math.max(0, el.scrollTop / maxScroll));
    this.renderFooterMetrics(chRatio);
  }

  // --- Paginated Multi-column Helpers ---
  layoutPagination() {
    const trackWidth = this.paginatedTrack.clientWidth;
    const trackHeight = this.paginatedTrack.clientHeight;
    if (!trackWidth || !trackHeight) return;

    const wantTwoCols = this.store.state.settings.paginatedCols === 2 && window.innerWidth >= 900;
    const colGap = wantTwoCols ? 44 : 32;
    const colWidth = wantTwoCols ? Math.floor((trackWidth - colGap) / 2) : trackWidth;

    const art = this.paginatedArticle;
    art.style.transition = 'none';
    art.style.transform = 'translateX(0px)';
    art.style.columnGap = `${colGap}px`;
    art.style.columnWidth = `${colWidth}px`;
    art.style.height = `${trackHeight}px`;

    this.pageStepPx = wantTwoCols ? trackWidth + colGap : trackWidth + colGap;

    // Force layout read
    const totalScrollW = art.scrollWidth;
    this.totalPages = Math.max(1, Math.round((totalScrollW + colGap) / this.pageStepPx));
    if (this.currentPage >= this.totalPages) {
      this.currentPage = this.totalPages - 1;
    }

    requestAnimationFrame(() => {
      art.style.transition = '';
    });
  }

  goToPage(pageIdx, { animate = true } = {}) {
    if (pageIdx < 0) {
      // Flip to previous chapter's last page
      if (this.currentChapter && this.currentChapter.index > 0) {
        this.openChapter(this.currentChapter.index - 1, { goToEnd: true });
      }
      return;
    }
    if (pageIdx >= this.totalPages) {
      // Flip to next chapter's first page
      if (this.currentChapter && this.currentChapter.index < this.book.meta.totalChapters - 1) {
        this.openChapter(this.currentChapter.index + 1, { paragraphIndex: 0 });
      }
      return;
    }

    this.currentPage = pageIdx;
    const art = this.paginatedArticle;
    if (!animate) art.style.transition = 'none';
    art.style.transform = `translateX(-${this.currentPage * this.pageStepPx}px)`;
    if (!animate) {
      void art.offsetWidth;
      art.style.transition = '';
    }

    const chRatio = this.totalPages <= 1 ? 1 : this.currentPage / (this.totalPages - 1);
    this.renderFooterMetrics(chRatio);

    const pIdx = this.measurePaginatedParagraph();
    this.onPositionChange?.(this.currentChapter.index, pIdx, 0);
  }

  prevPage() {
    this.onToggleChrome?.(true);
    this.goToPage(this.currentPage - 1);
  }

  nextPage() {
    this.onToggleChrome?.(true);
    this.goToPage(this.currentPage + 1);
  }

  measurePaginatedParagraph() {
    if (this.currentPage === 0) return 0;
    const trackRect = this.paginatedTrack.getBoundingClientRect();
    const paras = this.paginatedArticle.querySelectorAll('.reader-para');
    for (let i = 0; i < paras.length; i++) {
      const rect = paras[i].getBoundingClientRect();
      if (rect.right > trackRect.left + 12 && rect.left < trackRect.right - 8) {
        return i;
      }
    }
    return 0;
  }

  goToParagraphPaginated(paragraphIndex, { animate = false } = {}) {
    if (paragraphIndex <= 0) {
      this.goToPage(0, { animate });
      return;
    }
    const pEl = this.paginatedArticle.querySelector(`.reader-para[data-pidx="${paragraphIndex}"]`);
    if (!pEl || !this.pageStepPx) {
      this.goToPage(0, { animate });
      return;
    }
    // Temporarily reset transform to measure offsetLeft accurately
    const art = this.paginatedArticle;
    const prevTrans = art.style.transition;
    art.style.transition = 'none';
    art.style.transform = 'translateX(0px)';
    const artRect = art.getBoundingClientRect();
    const pRect = pEl.getBoundingClientRect();
    const relLeft = pRect.left - artRect.left;
    const targetPage = Math.max(0, Math.min(this.totalPages - 1, Math.floor((relLeft + 8) / this.pageStepPx)));
    art.style.transition = prevTrans;
    this.goToPage(targetPage, { animate });
  }

  // --- Shared Footer & Progress ---
  renderFooterMetrics(chapterRatio) {
    if (!this.currentChapter || !this.book.meta) return;
    const total = this.book.meta.totalChapters;
    const overallPct = (((this.currentChapter.index + chapterRatio) / total) * 100).toFixed(2);

    const fill = document.getElementById('top-progress-fill');
    if (fill) fill.style.width = `${overallPct}%`;

    const left = document.getElementById('footer-left');
    const center = document.getElementById('footer-center');
    const right = document.getElementById('footer-right');

    if (left) left.textContent = this.currentChapter.title;
    if (center) {
      center.textContent = this.mode === 'paginated'
        ? `第 ${this.currentPage + 1} / ${this.totalPages} 页`
        : `${Math.round(chapterRatio * 100)}%`;
    }
    if (right) {
      const now = new Date();
      const clock = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      right.textContent = `全书 ${overallPct}% · ${clock}`;
    }
  }

  getParagraphElement(pIdx) {
    const container = this.mode === 'paginated' ? this.paginatedArticle : this.scrollArticle;
    return container.querySelector(`.reader-para[data-pidx="${pIdx}"]`);
  }

  highlightTtsParagraph(pIdx) {
    const container = this.mode === 'paginated' ? this.paginatedArticle : this.scrollArticle;
    container.querySelectorAll('.tts-active').forEach((el) => el.classList.remove('tts-active'));
    if (pIdx === null || pIdx === undefined) return;
    const el = container.querySelector(`.reader-para[data-pidx="${pIdx}"]`);
    if (el) {
      el.classList.add('tts-active');
      if (this.mode === 'scroll') {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        this.goToParagraphPaginated(pIdx, { animate: true });
      }
    }
  }
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
