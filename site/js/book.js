// Chunked Book Loader, Prefetcher, Progressive Full-Text Search & Offline Cache Manager

const OFFLINE_CACHE_NAME = 'gzr-book-chunks-v1';

export class BookService {
  constructor() {
    this.meta = null;
    this.chunkCache = new Map(); // chunkIdx -> chunk JSON (LRU capped)
    this.inFlight = new Map(); // chunkIdx -> Promise
    this.maxMemChunks = 14;
  }

  async loadMeta() {
    if (this.meta) return this.meta;
    const res = await fetch('./book/meta.json');
    if (!res.ok) throw new Error(`加载书籍目录失败 (${res.status})`);
    this.meta = await res.json();
    return this.meta;
  }

  getChunkIndexForChapter(chapterIndex) {
    const size = this.meta?.chunkSize || 20;
    return Math.floor(chapterIndex / size);
  }

  getChunkUrl(chunkIndex) {
    return `./book/chunks/c-${String(chunkIndex).padStart(3, '0')}.json`;
  }

  getChapterInfo(chapterIndex) {
    const entry = this.meta?.toc?.[chapterIndex];
    if (!entry) return null;
    const [title, volumeIndex, wordCount] = entry;
    const volume = this.meta.volumes[volumeIndex];
    return {
      index: chapterIndex,
      title,
      volumeIndex,
      volumeTitle: volume ? volume.title : '',
      wordCount,
    };
  }

  async loadChunk(chunkIndex, { storeInMemory = true } = {}) {
    if (this.chunkCache.has(chunkIndex)) {
      const val = this.chunkCache.get(chunkIndex);
      // refresh LRU order
      this.chunkCache.delete(chunkIndex);
      this.chunkCache.set(chunkIndex, val);
      return val;
    }

    if (this.inFlight.has(chunkIndex)) {
      return this.inFlight.get(chunkIndex);
    }

    const url = this.getChunkUrl(chunkIndex);
    const promise = (async () => {
      // Check Cache API first if available for instant offline reading
      let data = null;
      if ('caches' in window) {
        try {
          const cache = await caches.open(OFFLINE_CACHE_NAME);
          const cached = await cache.match(url);
          if (cached) {
            data = await cached.json();
          }
        } catch {
          // ignore cache read errors
        }
      }

      if (!data) {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`加载章节分片失败 (${res.status})`);
        const clone = res.clone();
        data = await res.json();
        // Opportunistically cache visited chunks for offline fallback
        if ('caches' in window) {
          caches.open(OFFLINE_CACHE_NAME).then((c) => c.put(url, clone)).catch(() => {});
        }
      }

      if (storeInMemory) {
        this.chunkCache.set(chunkIndex, data);
        if (this.chunkCache.size > this.maxMemChunks) {
          const oldestKey = this.chunkCache.keys().next().value;
          this.chunkCache.delete(oldestKey);
        }
      }
      return data;
    })().finally(() => {
      this.inFlight.delete(chunkIndex);
    });

    this.inFlight.set(chunkIndex, promise);
    return promise;
  }

  async getChapter(chapterIndex) {
    await this.loadMeta();
    const clamped = Math.max(0, Math.min(chapterIndex, this.meta.totalChapters - 1));
    const chunkIndex = this.getChunkIndexForChapter(clamped);
    const chunk = await this.loadChunk(chunkIndex);
    const chapter = chunk.chapters.find((c) => c.i === clamped);
    if (!chapter) throw new Error(`未找到第 ${clamped + 1} 章内容`);

    // Prefetch adjacent chunk silently when close to chunk boundary
    this.prefetchNeighbors(clamped, chunkIndex);

    const vol = this.meta.volumes[chapter.v];
    return {
      index: chapter.i,
      volumeIndex: chapter.v,
      volumeTitle: vol ? vol.title : '',
      title: chapter.t,
      wordCount: chapter.w,
      paragraphs: chapter.p,
    };
  }

  prefetchNeighbors(chapterIndex, chunkIndex) {
    const size = this.meta.chunkSize;
    const offsetInChunk = chapterIndex % size;
    const totalChunks = this.meta.chunkCount;

    if (offsetInChunk >= size - 4 && chunkIndex + 1 < totalChunks) {
      this.loadChunk(chunkIndex + 1).catch(() => {});
    }
    if (offsetInChunk <= 2 && chunkIndex - 1 >= 0) {
      this.loadChunk(chunkIndex - 1).catch(() => {});
    }
  }

  searchToc(query, limit = 150) {
    if (!this.meta || !query) return [];
    const q = query.trim().toLowerCase();
    const results = [];
    const toc = this.meta.toc;
    for (let i = 0; i < toc.length; i++) {
      const [title, volIdx] = toc[i];
      if (title.toLowerCase().includes(q) || String(i + 1) === q) {
        results.push({
          chapterIndex: i,
          paragraphIndex: 0,
          title,
          volumeTitle: this.meta.volumes[volIdx]?.title || '',
          snippet: title,
        });
        if (results.length >= limit) break;
      }
    }
    return results;
  }

  async searchFullText(query, { scope = 'all', currentVolumeIndex = 0, signal, onProgress, onMatch, maxMatches = 200 } = {}) {
    await this.loadMeta();
    const q = query.trim();
    if (!q) return [];
    const qLower = q.toLowerCase();

    let startChunk = 0;
    let endChunk = this.meta.chunkCount - 1;

    if (scope === 'volume') {
      const vol = this.meta.volumes[currentVolumeIndex];
      if (vol) {
        startChunk = this.getChunkIndexForChapter(vol.startChapter);
        endChunk = this.getChunkIndexForChapter(vol.startChapter + vol.chapterCount - 1);
      }
    }

    const total = endChunk - startChunk + 1;
    const matches = [];
    let scanned = 0;

    // Fetch in small parallel batches of 4 for fast streaming search without freezing UI
    const batchSize = 4;
    for (let c = startChunk; c <= endChunk; c += batchSize) {
      if (signal?.aborted || matches.length >= maxMatches) break;

      const batch = [];
      for (let k = c; k < Math.min(c + batchSize, endChunk + 1); k++) {
        batch.push(this.loadChunk(k, { storeInMemory: false }));
      }
      const chunks = await Promise.all(batch);
      if (signal?.aborted) break;

      for (const chunk of chunks) {
        scanned++;
        for (const ch of chunk.chapters) {
          if (scope === 'volume' && ch.v !== currentVolumeIndex) continue;
          for (let pIdx = 0; pIdx < ch.p.length; pIdx++) {
            const para = ch.p[pIdx];
            const pos = para.toLowerCase().indexOf(qLower);
            if (pos !== -1) {
              const snippetStart = Math.max(0, pos - 24);
              const snippetEnd = Math.min(para.length, pos + q.length + 52);
              const snippet =
                (snippetStart > 0 ? '…' : '') +
                para.slice(snippetStart, snippetEnd) +
                (snippetEnd < para.length ? '…' : '');
              const match = {
                chapterIndex: ch.i,
                paragraphIndex: pIdx,
                title: ch.t,
                volumeTitle: this.meta.volumes[ch.v]?.title || '',
                snippet,
              };
              matches.push(match);
              onMatch?.(match, matches.length);
              if (matches.length >= maxMatches) break;
            }
          }
          if (matches.length >= maxMatches) break;
        }
      }

      onProgress?.(scanned, total, matches.length);
      // Yield to browser paint loop
      await new Promise((r) => setTimeout(r, 0));
    }

    return matches;
  }

  // Offline Cache Management
  async getCachedChunkCount() {
    if (!('caches' in window)) return { cached: 0, total: this.meta?.chunkCount || 0 };
    try {
      const cache = await caches.open(OFFLINE_CACHE_NAME);
      const keys = await cache.keys();
      return { cached: keys.length, total: this.meta?.chunkCount || 0 };
    } catch {
      return { cached: 0, total: this.meta?.chunkCount || 0 };
    }
  }

  async cacheChunksRange(startChunk, endChunk, { signal, onProgress } = {}) {
    if (!('caches' in window)) {
      throw new Error('当前浏览器环境不支持 Cache API 离线缓存');
    }
    const cache = await caches.open(OFFLINE_CACHE_NAME);
    const total = endChunk - startChunk + 1;
    let done = 0;
    const concurrency = 4;

    for (let c = startChunk; c <= endChunk; c += concurrency) {
      if (signal?.aborted) break;
      const batch = [];
      for (let k = c; k < Math.min(c + concurrency, endChunk + 1); k++) {
        const url = this.getChunkUrl(k);
        batch.push(
          cache.match(url).then(async (existing) => {
            if (!existing) {
              const res = await fetch(url);
              if (res.ok) await cache.put(url, res);
            }
            done++;
            onProgress?.(done, total);
          })
        );
      }
      await Promise.all(batch);
    }
    return done;
  }

  async clearOfflineCache() {
    if ('caches' in window) {
      await caches.delete(OFFLINE_CACHE_NAME);
    }
  }
}
